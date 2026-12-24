import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import chokidar from 'chokidar';
import { all, one, read, run, transaction, vault, write } from './db.ts';
import type { Concept, Note } from './db.ts';

const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const excluded = new Set(['node_modules', 'dist']);
export const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
export const titleOf = (path: string) => basename(path, '.md');
export const overviewId = (noteId: string) => noteId + ':overview';

export function cleanBody(body: string) {
  return body.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').trim();
}

function blocks(body: string) {
  const result: string[] = [];
  let region = '';
  let fence = '';
  for (const line of body.split('\n')) {
    if (!line.trim() && !fence) {
      if (region.trim()) result.push(region.trim());
      region = '';
      continue;
    }
    const marker = line.trim().match(/^(?:\x60{3}|\$\$)/)?.[0];
    if (marker && (marker !== '$$' || !line.trim().slice(2).includes('$$'))) {
      if (fence === marker) fence = '';
      else if (!fence) fence = marker;
    }
    region += line + '\n';
  }
  if (region.trim()) result.push(region.trim());
  return result.filter(piece => piece.replace(/!\[\[[^\]]+\]\]/g, '').trim());
}

export function recall(title: string, body: string) {
  const section = blocks(body).find(piece => piece.length > 10 && !/^(?:#+\s[^\n]+|\x60{3}[\s\S]*)$/.test(piece));
  const evidence = section || body;
  const formula = evidence.match(/(?<!\$)\$(?!\$)([^\n$]{4,150}=[^\n$]{1,150})\$(?!\$)/);
  if (formula && evidence.length <= 1300 && !/\x60{3}/.test(evidence)) {
    const prompt = evidence.replace(formula[0], '**[recall the formula]**');
    if (!prompt.includes(formula[1])) return { evidence, prompt: 'Complete the formula from **' + title + '**.\n\n' + prompt, answer: formula[0] };
  }
  return { evidence, prompt: 'Explain **' + title + '** from memory.', answer: evidence };
}

let assets = new Set<string>();
let directories: string[] = [];
export function folders() { return directories; }

export function scan() {
  const current: {path: string; body: string; digest: string}[] = [];
  const foundAssets = new Set<string>();
  const foundFolders: string[] = [];
  function walk(folder: string) {
    for (const entry of readdirSync(join(vault, folder), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || excluded.has(entry.name)) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        foundFolders.push(path);
        walk(path);
      } else if (entry.isFile() && extname(path).toLowerCase() === '.md') {
        const body = cleanBody(readFileSync(join(vault, path), 'utf8'));
        current.push({ path, body, digest: hash(body) });
      } else if (entry.isFile() && imageExtensions.has(extname(path).toLowerCase())) {
        foundAssets.add(path);
      }
    }
  }
  walk('');
  transaction(() => {
    const previous = all<Note>('SELECT * FROM notes');
    const active = new Map(previous.filter(note => note.active).map(note => [note.path, note]));
    const paths = new Set(current.map(note => note.path));
    const missing = previous.filter(note => note.active && !paths.has(note.path));
    const incoming = current.filter(note => !active.has(note.path));
    for (const note of missing) run('UPDATE notes SET active=0 WHERE id=?', note.id);
    for (const item of current) {
      let existing = active.get(item.path);
      if (!existing) {
        const matching = missing.filter(note => note.digest === item.digest);
        if (matching.length === 1 && incoming.filter(note => note.digest === item.digest).length === 1) existing = matching[0];
        else if (!matching.length) {
          const archived = previous.filter(note => !note.active && note.path === item.path && note.digest === item.digest);
          if (archived.length === 1) existing = archived[0];
        }
      }
      if (existing && existing.active && existing.path === item.path && existing.digest === item.digest) continue;
      const id = existing?.id ?? randomUUID();
      const sameText = existing?.digest === item.digest;
      run('INSERT INTO notes VALUES (?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path,body=excluded.body,digest=excluded.digest,active=1,analyzed=excluded.analyzed',
        id, item.path, item.body, item.digest, sameText ? existing?.analyzed ?? null : null);
      const overview = overviewId(id);
      if (one('SELECT source FROM concept_merges WHERE source=?', overview)) continue;
      const prior = one<Concept>('SELECT * FROM concepts WHERE id=?', overview);
      for (const concept of all<Concept>('SELECT * FROM concepts WHERE note_id=? AND id<>?', id, overview)) {
        if (!item.body.includes(concept.evidence)) run('UPDATE concepts SET active=0,needs_check=1 WHERE id=?', concept.id);
      }
      if (!item.body || !item.body.replace(/!\[\[[^\]]+\]\]/g, '').trim()) {
        if (prior) run('UPDATE concepts SET active=0 WHERE id=?', overview);
        continue;
      }
      const label = titleOf(item.path);
      if (prior && item.body.includes(prior.evidence) && existing && titleOf(existing.path) === label) {
        run('UPDATE concepts SET active=1 WHERE id=?', overview);
        continue;
      }
      const question = recall(label, item.body);
      run('INSERT INTO concepts (id,note_id,label,evidence,prompt,answer,needs_check) VALUES (?,?,?,?,?,?,?) ' +
        'ON CONFLICT(id) DO UPDATE SET label=excluded.label,evidence=excluded.evidence,prompt=excluded.prompt,' +
        'answer=excluded.answer,active=1,needs_check=MAX(concepts.needs_check,excluded.needs_check)',
        overview, id, label, question.evidence, question.prompt, question.answer,
        prior && !item.body.includes(prior.evidence) ? 1 : 0);
    }
  });
  directories = foundFolders.sort((a, b) => a.localeCompare(b));
  assets = foundAssets;
  transaction(() => {
    const previous = read<Record<string, string>>('attachmentVersions', {});
    const currentVersions: Record<string, string> = {};
    for (const note of all<Note>("SELECT * FROM notes WHERE active=1 AND instr(body,'![[')>0")) {
      for (const match of note.body.matchAll(/!\[\[([^\]\n]+)\]\]/g)) {
        const key = note.id + ':' + match[1];
        let digest = '';
        try {
          const path = assetPath(note.path, match[1]);
          if (path) digest = hash(readFileSync(path));
        } catch { /* An attachment may be replaced during the scan. */ }
        currentVersions[key] = digest;
        if (previous[key] !== undefined && previous[key] !== digest) {
          run('UPDATE notes SET analyzed=NULL WHERE id=?', note.id);
          run('UPDATE concepts SET needs_check=1 WHERE note_id=? AND instr(evidence,?)>0', note.id, match[0]);
        }
      }
    }
    write('attachmentVersions', currentVersions);
  });
  return current.length;
}

export function linkTarget(origin: string, link: string, paths: Iterable<string>) {
  const raw = link.split('|')[0].split('#')[0].trim();
  if (!raw) return undefined;
  const target = raw.replace(/\.md$/i, '');
  const options = [...paths];
  const localPath = relative(vault, resolve(vault, dirname(origin), target));
  const strip = (path: string) => path.replace(/\.md$/i, '');
  const neighbor = options.find(path => strip(path) === localPath);
  if (neighbor) return neighbor;
  const exact = options.find(path => strip(path) === target);
  if (exact) return exact;
  const matches = options.filter(path => strip(path).endsWith('/' + target));
  return matches.length === 1 ? matches[0] : undefined;
}

export const links = (body: string) => [...body.matchAll(/(?<!!)\[\[([^\]\n]+)\]\]/g)].map(match => match[1]);

export function assetPath(origin: string, name: string) {
  const rel = linkTarget(origin, name, assets);
  if (!rel) return undefined;
  const full = resolve(vault, rel);
  if (!full.startsWith(vault + sep)) return undefined;
  let current = vault;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) return undefined;
  }
  return full;
}

export function watchVault(onChange: () => void, onError: (error: unknown) => void) {
  let timer: ReturnType<typeof setTimeout>;
  const watcher = chokidar.watch(vault, {
    ignoreInitial: true, followSymlinks: false,
    ignored: path => relative(vault, path).split(sep).some(part => part.startsWith('.') && part !== '' || excluded.has(part)),
    awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 },
  });
  watcher.on('all', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { scan(); onChange(); } catch (error) { onError(error); }
    }, 350);
  });
  watcher.on('error', onError);
  return watcher;
}

