import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { z } from 'zod';
import { all, inScope, one, run, selection, settings, transaction } from './db.ts';
import type { BonusType, Concept, Edge, Note, Reference } from './db.ts';
import { assetPath, folders, hash, links, linkTarget, overviewId, titleOf } from './vault.ts';
import { piJson, piModels } from './pi.ts';
import type { Image } from './pi.ts';

export const liveNotes = () => all<Note>('SELECT * FROM notes WHERE active=1');
export const liveConcepts = () => all<Concept>('SELECT c.* FROM concepts c JOIN notes n ON n.id=c.note_id WHERE c.active=1 AND n.active=1');
const activeEdges = () => all<Edge>('SELECT * FROM edges WHERE manual>=0');

export function makesCycle(edges: Edge[], source: string, target: string) {
  const pending = [target];
  const seen = new Set<string>();
  while (pending.length) {
    const node = pending.pop()!;
    if (node === source) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const edge of edges) if (edge.kind === 'prerequisite' && edge.source === node) pending.push(edge.target);
  }
  return false;
}

function addEdge(source: string, target: string, kind: Edge['kind'], manual: number) {
  if (source === target || kind === 'prerequisite' && makesCycle(activeEdges(), source, target)) return false;
  run('INSERT INTO edges VALUES (?,?,?,?) ON CONFLICT(source,target,kind) DO UPDATE SET manual=excluded.manual ' +
      'WHERE excluded.manual=1 OR edges.manual=0', source, target, kind, manual);
  return true;
}
export function editEdge(source: string, target: string, kind: Edge['kind'], remove: boolean) {
  const valid = new Set(liveConcepts().map(concept => concept.id));
  if (!valid.has(source) || !valid.has(target) || source === target) return false;
  if (remove) {
    run('INSERT INTO edges VALUES (?,?,?,-1) ON CONFLICT(source,target,kind) DO UPDATE SET manual=-1', source, target, kind);
    return true;
  }
  return addEdge(source, target, kind, 1);
}

export function mergeConcept(source: string, target: string) {
  const live = new Map(liveConcepts().map(concept => [concept.id, concept]));
  const from = live.get(source);
  const into = live.get(target);
  if (!from || !into || source === target) return false;
  transaction(() => {
    const edges = activeEdges().filter(edge => edge.source === source || edge.target === source);
    run('DELETE FROM edges WHERE source=? OR target=?', source, source);
    for (const edge of edges) addEdge(edge.source === source ? target : edge.source,
      edge.target === source ? target : edge.target, edge.kind, 1);
    run('UPDATE concept_merges SET target=? WHERE target=?', target, source);
    run('INSERT INTO concept_merges VALUES (?,?)', source, target);
    run('UPDATE reviews SET concept=? WHERE concept=?', target, source);
    if (from.card && (!into.card || from.due !== null && into.due !== null && from.due < into.due)) {
      run('UPDATE concepts SET card=?,passed=?,due=?,needs_check=? WHERE id=?',
        from.card, from.passed, from.due, Math.max(into.needs_check, from.needs_check), target);
    }
    run('UPDATE concepts SET active=0 WHERE id=?', source);
  });
  return true;
}

export function graph() {
  const notes = liveNotes();
  const byId = new Map(notes.map(note => [note.id, note]));
  const byPath = new Map(notes.map(note => [note.path, note.id]));
  const concepts = liveConcepts();
  const ids = new Set(concepts.map(concept => concept.id));
  const roots = selection();
  const edges = activeEdges().filter(edge => ids.has(edge.source) && ids.has(edge.target));
  const hidden = new Set(all<Edge>('SELECT * FROM edges WHERE manual=-1').map(edge => edge.source + '\n' + edge.target + '\n' + edge.kind));
  const seen = new Set(edges.map(edge => edge.kind === 'related' ? [edge.source, edge.target].sort().join('\n') : ''));
  for (const note of notes) {
    for (const link of links(note.body)) {
      const match = linkTarget(note.path, link, byPath.keys());
      if (!match) continue;
      const source = overviewId(note.id);
      const target = overviewId(byPath.get(match)!);
      const key = [source, target].sort().join('\n');
      if (source === target || seen.has(key) || !ids.has(source) || !ids.has(target) ||
        hidden.has(source + '\n' + target + '\nrelated') || hidden.has(target + '\n' + source + '\nrelated')) continue;
      seen.add(key);
      edges.push({ source, target, kind: 'related', manual: 0 });
    }
  }
  const now = Date.now();
  const passed = new Set(concepts.filter(concept => concept.passed).map(concept => concept.id));
  const selectedIds = new Set(concepts.filter(concept => inScope(byId.get(concept.note_id)!.path, roots)).map(concept => concept.id));
  const nodes = concepts.map(concept => {
    const note = byId.get(concept.note_id)!;
    const locked = !concept.passed && !concept.card && edges.some(edge =>
      edge.kind === 'prerequisite' && edge.target === concept.id && !passed.has(edge.source) &&
      (!selectedIds.has(concept.id) || selectedIds.has(edge.source)));
    const status = locked ? 'Locked' : concept.needs_check ? 'Due' : !concept.card ? 'Unexplored'
      : !concept.passed ? 'Weak' : concept.due !== null && concept.due <= now ? 'Due' : 'Retained';
    return {
      id: concept.id, label: concept.label, path: note.path, noteId: note.id, due: concept.due,
      selected: inScope(note.path, roots), status, passed: Boolean(concept.passed), locked,
      reviewed: Boolean(concept.card),
    };
  });
  return { nodes, edges, folders: folders(), noteCount: notes.length, analyzed: notes.filter(note => note.analyzed === note.digest).length };
}

export function sourceDigest(note: Note, evidence: string) {
  const hashes = [...evidence.matchAll(/!\[\[([^\]\n]+)\]\]/g)].map(match => {
    try {
      const file = assetPath(note.path, match[1]);
      return file ? hash(readFileSync(file)) : '';
    } catch { return ''; }
  });
  return hash(evidence + '\n' + hashes.join('\n'));
}
export function reference(note: Note, evidence: string): Reference {
  return { noteId: note.id, path: note.path, evidence, digest: sourceDigest(note, evidence) };
}

const promptSchema = z.object({ prompt: z.string().trim().min(5).max(2500), answer: z.string().trim().min(3).max(5000) });
const extraction = z.object({
  concepts: z.array(promptSchema.extend({
    title: z.string().trim().min(1).max(120), evidence: z.string().min(5).max(4500),
    prerequisites: z.array(z.number().int().min(0)).max(8).optional().default([]),
  })).min(1).max(8),
  links: z.array(z.object({ candidate: z.number().int().min(0), relation: z.enum(['prerequisite', 'dependent', 'related']) })).max(14).optional().default([]),
});
let working = false;
let pausedUntil = 0;
const attempts = new Map<string, number>();
let message = '';
export const analysisStatus = () => ({ working, message });
export function retryAnalysis() { attempts.clear(); pausedUntil = 0; message = ''; void analyzeNext(); }

function key(title: string) {
  return title.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}]+/gu, ' ').trim();
}

async function smallImages(note: Note, supportsVision: boolean) {
  const results: Image[] = [];
  if (!supportsVision) return results;
  for (const match of note.body.matchAll(/!\[\[([^\]\n]+)\]\]/g)) {
    if (results.length >= 2) break;
    try {
      const path = assetPath(note.path, match[1]);
      if (!path || statSync(path).size > 600_000) continue;
      const ext = extname(path).toLowerCase().slice(1);
      results.push({ type: 'image', data: readFileSync(path).toString('base64'), mimeType: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) });
    } catch { continue; }
  }
  return results;
}

export async function analyzeNext() {
  if (working || pausedUntil > Date.now()) return;
  const roots = selection();
  const selected = liveNotes().filter(note => note.body && inScope(note.path, roots));
  const note = selected.find(note => note.analyzed !== note.digest && (attempts.get(note.id) ?? 0) <= Date.now());
  if (!note) return;
  working = true;
  message = 'Building the path for ' + titleOf(note.path);
  const model = settings().model;
  try {
    const inventory = await piModels();
    const effective = model || inventory.defaultModel;
    const available = inventory.models.find(candidate => candidate.id === effective?.id && candidate.provider === effective?.provider);
    if (!available) throw new Error('No accessible Pi model. Connect one in Pi, then retry.');
    const paths = selected.map(candidate => candidate.path);
    const outgoing = new Set(links(note.body).map(link => linkTarget(note.path, link, paths)));
    const candidates = selected.filter(candidate => candidate.id !== note.id && (outgoing.has(candidate.path) ||
      links(candidate.body).some(link => linkTarget(candidate.path, link, paths) === note.path))).slice(0, 10);
    if (!inScope(note.path, selection())) return;
    const images = await smallImages(note, Boolean(available.input?.includes('image')));
    const context = JSON.stringify({
      title: titleOf(note.path), body: note.body.slice(0, 10_000),
      linkedNotes: candidates.map((candidate, i) => ({ index: i, title: titleOf(candidate.path), excerpt: candidate.body.slice(0, 400) })),
    });
    const request = 'Extract one overview question for the note (first), followed by up to four distinct concepts only when there is enough material. ' +
      'Use definition, formula or procedure recall and derive each answer from its exact evidence. Copy one short verbatim evidence excerpt per concept. Use Markdown math. ' +
      'Return {"concepts":[{"title":"","prompt":"","answer":"","evidence":"","prerequisites":[]}],"links":[{"candidate":0,"relation":"prerequisite"}]}. ' +
      'Prerequisites are zero-based indexes of earlier concepts in this response. For linked notes, use relation prerequisite when it must come before this note, dependent for after, related otherwise. ' +
      'Keep the overview independent of its own details. Test a different fact in each question; do not rephrase an earlier question as another concept. ' +
      'Preserve formulas in the answer, and skip material the excerpts and images cannot support.\nNotebook data:\n' + context;
    let result: z.infer<typeof extraction> | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!inScope(note.path, selection()) || candidates.some(candidate => !inScope(candidate.path, selection()))) return;
      const parsed = await piJson(model, request + (attempt ? '\nReturn only JSON and copy evidence verbatim.' : ''), extraction,
        { purpose:'path', subject:note.path }, images)
        .catch(() => undefined);
      if (parsed?.concepts[0] && note.body.includes(parsed.concepts[0].evidence)) { result = parsed; break; }
    }
    if (!result) throw new Error('Pi could not ground this note. Direct review is available.');
    const current = one<Note>('SELECT * FROM notes WHERE id=? AND active=1', note.id);
    if (!current || current.digest !== note.digest || !inScope(current.path, selection()) ||
      candidates.some(candidate => !inScope(candidate.path, selection())) || JSON.stringify(model) !== JSON.stringify(settings().model)) return;
    transaction(() => {
      const retained = new Set<string>();
      const generated: (string | undefined)[] = [];
      const overview = overviewId(note.id);
      run('DELETE FROM edges WHERE target IN (SELECT id FROM concepts WHERE note_id=?) AND manual=0', note.id);
      for (const [index, concept] of result!.concepts.entries()) {
        if (!note.body.includes(concept.evidence)) continue;
        const id = index === 0 ? overview : note.id + ':' + hash(key(concept.title)).slice(0, 16);
        const merged = one<{target:string}>('SELECT target FROM concept_merges WHERE source=?', id);
        if (merged) { generated[index] = merged.target; continue; }
        if (retained.has(id)) continue;
        retained.add(id);
        generated[index] = id;
        const label = index === 0 ? titleOf(current.path) : concept.title;
        run('INSERT INTO concepts (id,note_id,label,evidence,prompt,answer) VALUES (?,?,?,?,?,?) ' +
          'ON CONFLICT(id) DO UPDATE SET label=excluded.label,evidence=excluded.evidence,prompt=excluded.prompt,answer=excluded.answer,active=1',
        id, note.id, label, concept.evidence, concept.prompt, concept.answer);
        for (const parent of concept.prerequisites) {
          const source = generated[parent];
          if (source && parent < index) addEdge(source, id, 'prerequisite', 0);
        }
      }
      for (const prior of all<Concept>('SELECT * FROM concepts WHERE note_id=?', note.id)) {
        const pinned = one('SELECT 1 FROM edges WHERE manual>0 AND (source=? OR target=?)', prior.id, prior.id);
        if (!retained.has(prior.id) && !pinned && !current.body.includes(prior.evidence)) run('UPDATE concepts SET active=0 WHERE id=?', prior.id);
      }
      for (const link of result!.links) {
        const linked = candidates[link.candidate];
        if (!linked?.body) continue;
        const id = overviewId(linked.id);
        if (!one('SELECT id FROM concepts WHERE id=? AND active=1', id)) continue;
        if (link.relation === 'prerequisite') addEdge(id, overview, 'prerequisite', 0);
        else if (link.relation === 'dependent') addEdge(overview, id, 'prerequisite', 0);
        else addEdge(id, overview, 'related', 0);
      }
      run('UPDATE notes SET analyzed=? WHERE id=?', current.digest, current.id);
    });
    message = '';
  } catch (error) {
    message = error instanceof Error ? error.message : 'Pi is temporarily unavailable.';
    attempts.set(note.id, Date.now() + 600_000);
    pausedUntil = Date.now() + 30_000;
  } finally { working = false; }
}

const bonusSchema = promptSchema.extend({ sources: z.array(z.object({ index: z.number().int().min(0), evidence: z.string().min(5).max(3000) })).min(1).max(4) });
const instructions: Record<BonusType, string> = {
  connections: 'Connect an idea from the first note to an idea from a distinct supplied note. Both must be needed to answer.',
  general: 'Ask a surrounding general knowledge question that builds on the first note. Distinguish added knowledge in the answer.',
  reasoning: 'Ask a difficult application or explanation that builds on the first note. Include the reasoning in the answer.',
  challenge: 'Write a novel self-contained problem applying the first note and give a worked solution.',
};
export async function bonusQuestion(kind: BonusType, anchor: Note, others: Note[], previousQuestions: string[]) {
  const notes = [anchor, ...others.filter(note => note.id !== anchor.id).slice(0, 3)];
  if (kind === 'connections' && notes.length < 2) return undefined;
  const context = notes.map((note, index) => ({ index, title: titleOf(note.path), body: note.body.slice(0, 4500) }));
  const result = await piJson(settings().model,
    instructions[kind] + ' Return {"prompt":"","answer":"","sources":[{"index":0,"evidence":"an exact quote"}]}. Cite the first note. ' +
    'Do not repeat or rephrase any of the previous questions. Use Markdown for math and explanations.\nNotebook data:\n' +
    JSON.stringify({ notes: context, previousQuestions }), bonusSchema,
    { purpose:kind, subject:anchor.path });
  const cited = result.sources.filter(cite => notes[cite.index]?.body.includes(cite.evidence));
  if (!cited.some(cite => cite.index === 0) || kind === 'connections' && new Set(cited.map(cite => cite.index)).size < 2) return undefined;
  return { prompt: result.prompt, answer: result.answer, sources: cited.map(cite => reference(notes[cite.index], cite.evidence)) };
}

