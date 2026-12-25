import { randomUUID } from 'node:crypto';
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import type { Card, Grade } from 'ts-fsrs';
import { all, inScope, localClock, one, read, run, selection, settings, transaction, write } from './db.ts';
import type { Concept, Note, Question, Reference, Session, Settings } from './db.ts';
import { bonusQuestion, graph, liveNotes, reference, sourceDigest } from './graph.ts';
import { links, linkTarget } from './vault.ts';
import { markdownRegions } from '../shared/markdown-math.ts';

const schedule = fsrs({ request_retention: 0.9, learning_steps: [], relearning_steps: [], enable_fuzz: false });
export function nextCard(prior: Card | null, grade: Grade, now: Date) {
  return schedule.next(prior || createEmptyCard(now), now, grade).card;
}

type Candidate = Concept & { path: string; priority: number };

function textKey(text: string) {
  const prose = (value: string) => value.normalize('NFC').toLowerCase()
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, '$1$2').replace(/\s+/g, ' ').trim();
  const parts: string[] = [];
  let offset = 0;
  // Formatting in prose is incidental, but case and whitespace can matter inside math or code.
  for (const {start, end} of markdownRegions(text)) {
    parts.push(prose(text.slice(offset, start)), text.slice(start, end));
    offset = end;
  }
  parts.push(prose(text.slice(offset)).replace(/[.!?。！？]+$/, '').trimEnd());
  return JSON.stringify(parts);
}

function contentKeys(prompt: string, answer: string, sources: readonly Pick<Reference, 'noteId' | 'evidence'>[]) {
  const keys = ['prompt:' + textKey(prompt)];
  // Catch rewordings of the same fact without grouping short answers such as "yes" or "42".
  if ((answer.match(/\p{L}{2,}/gu)?.length ?? 0) >= 3) {
    const answerKey = textKey(answer);
    for (const {noteId, evidence} of sources) keys.push('fact:' + JSON.stringify([noteId, evidence, answerKey]));
  }
  return keys;
}

function savedKeys(question: Question) {
  const keys = contentKeys(question.prompt, question.answer, question.sources);
  if (question.kind === 'recall') keys.push('concept:' + question.conceptId);
  return keys;
}

function selectRecall(items: Candidate[], limit: number, bonusSlots: number, prior: Question[] = []) {
  const seen = new Set(prior.flatMap(savedKeys));
  const selected: Candidate[] = [];
  for (const item of items) {
    if (prior.length + selected.length >= limit - (item.priority === 2 ? bonusSlots : 0)) break;
    const keys = ['concept:' + item.id, ...contentKeys(item.prompt, item.answer, [{noteId:item.note_id, evidence:item.evidence}])];
    if (keys.some(key => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    selected.push(item);
  }
  return selected;
}

const bonusSlots = (config: Settings, limit = config.limit) => Number(config.bonus.length > 0 && limit > 1);

export function chooseOrder<T extends {path: string; priority: number}>(items: T[], roots: string[]) {
  const groups = new Map<number, Map<string, T[]>>();
  for (const item of items) {
    const group = roots.filter(root => item.path.startsWith(root + '/')).sort((a, b) => b.length - a.length)[0] || '';
    const tiers = groups.get(item.priority) || new Map<string, T[]>();
    const bucket = tiers.get(group) || [];
    bucket.push(item);
    tiers.set(group, bucket);
    groups.set(item.priority, tiers);
  }
  const output: T[] = [];
  for (const [, tier] of [...groups.entries()].sort(([a], [b]) => a - b)) {
    const buckets = [...tier.values()];
    for (let count = 0; buckets.some(bucket => bucket.length > count); count++) {
      for (const bucket of buckets) if (bucket[count]) output.push(bucket[count]);
    }
  }
  return output;
}
function candidates() {
  const roots = selection();
  const map = graph();
  const nodes = new Map(map.nodes.map(node => [node.id, node]));
  const now = Date.now();
  const today = localClock(new Date(now)).day;
  const since = Date.parse(today) - 24 * 60 * 60_000;
  const done = new Set(all<{concept: string; created: number}>(
    'SELECT concept,created FROM reviews WHERE kind=? AND created>=?', 'recall', since)
    .filter(row => localClock(new Date(row.created)).day === today)
    .map(row => row.concept));
  const rows = all<Concept & {path: string}>(
    'SELECT c.*,n.path FROM concepts c JOIN notes n ON n.id=c.note_id WHERE c.active=1 AND n.active=1 ORDER BY COALESCE(c.due,0),n.path,c.label');
  const eligible: Candidate[] = rows.flatMap(row => {
    if (!inScope(row.path, roots) || done.has(row.id)) return [];
    if (!row.passed && !row.card && map.edges.some(edge => {
      const parent = nodes.get(edge.source);
      return edge.kind === 'prerequisite' && edge.target === row.id && parent?.selected && !parent.passed;
    })) return [];
    if (!row.needs_check && row.due !== null && row.due > now) return [];
    return [{ ...row, priority: row.needs_check || row.card && !row.passed ? 0 : row.due !== null ? 1 : 2 }];
  });
  return chooseOrder(eligible, roots.include);
}
function lookup(id: string) {
  const row = one<{data: string}>('SELECT data FROM sessions WHERE id=?', id);
  return row ? JSON.parse(row.data) as Session : undefined;
}
function save(session: Session) {
  run('INSERT INTO sessions VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', session.id, JSON.stringify(session));
}
const activeSession = () => read<string>('sessionId', '');
const activeNote = (id: string) => one<Note>('SELECT * FROM notes WHERE id=? AND active=1', id);
export function refreshQuestion(question: Question) {
  const roots = selection();
  const c = one<Concept>('SELECT * FROM concepts WHERE id=? AND active=1', question.conceptId);
  if (!c) return undefined;
  const sources = question.sources.map(source => {
    const note = activeNote(source.noteId);
    if (!note || !inScope(note.path, roots) || !note.body.includes(source.evidence) ||
      sourceDigest(note, source.evidence) !== source.digest) return undefined;
    return { ...source, path: note.path };
  });
  if (sources.some(source => !source)) return undefined;
  return { ...question, sources: sources as Question['sources'] };
}
function current(session: Session) {
  if (session.day !== localClock().day) return undefined;
  const seen = new Set(session.questions.slice(0, session.cursor).flatMap(savedKeys));
  let changed = false;
  let question: Question | undefined;
  while (session.cursor < session.questions.length) {
    const queued = session.questions[session.cursor];
    const keys = savedKeys(queued);
    // Sessions saved before deduplication may still have repeats queued.
    if (keys.some(key => seen.has(key))) {
      session.questions.splice(session.cursor, 1);
    } else {
      question = refreshQuestion(queued);
      if (question) break;
      for (const key of keys) seen.add(key);
      session.cursor++;
    }
    changed = true;
  }
  if (changed) save(session);
  return question;
}
function view(session: Session, reveal = false) {
  const question = current(session);
  const reviews = all<{question:string; rating:number; next_due:number | null; kind:string}>(
    'SELECT question,rating,next_due,kind FROM reviews WHERE session=? ORDER BY created', session.id);
  const publicQuestion = question && {
    id: question.id, prompt: question.prompt, title: question.title, kind: question.kind,
    ...(reveal ? { answer: question.answer, sources: question.sources } : {}),
  };
  return {
    id: session.id, day: session.day, position: session.cursor + 1, size: session.questions.length,
    question: publicQuestion, reviews,
    canBonus: !question && !session.bonusTried && session.day === localClock().day &&
      !!settings().bonus.length && session.questions.length < session.limit && reviews.some(review => review.kind === 'recall' && review.rating >= Rating.Good),
  };
}
export function readyCount() {
  const session = lookup(activeSession());
  if (session?.day === localClock().day) {
    if (current(session)) return session.questions.length - session.cursor;
    if (session.questions.length) return 0;
  }
  const config = settings();
  return selectRecall(candidates(), config.limit, bonusSlots(config)).length;
}
export function previewPrompt() {
  const session = lookup(activeSession());
  if (session?.day === localClock().day) {
    const question = current(session);
    if (question) return question.prompt;
  }
  return candidates()[0]?.prompt;
}

export function startReview() {
  const existing = lookup(activeSession());
  const day = localClock().day;
  if (existing?.day === day && (existing.questions.length || !candidates().length)) return view(existing);
  const config = settings();
  const questions = buildQuestions(selectRecall(candidates(), config.limit, bonusSlots(config)));
  const session: Session = { id: randomUUID(), day, questions, cursor: 0, limit: config.limit, bonusTried: false };
  transaction(() => { save(session); write('sessionId', session.id); });
  return view(session);
}

function buildQuestions(items: Candidate[]) {
  return items.flatMap<Question>(candidate => {
    const note = activeNote(candidate.note_id);
    if (!note) return [];
    return [{
      id: randomUUID(), conceptId: candidate.id, title: candidate.label,
      prompt: candidate.prompt, answer: candidate.answer, kind: 'recall', sources: [reference(note, candidate.evidence)],
    }];
  });
}

export function revealAnswer(id: string, questionId: string) {
  if (id !== activeSession()) return undefined;
  const session = lookup(id);
  if (!session || session.day !== localClock().day) return undefined;
  return view(session, current(session)?.id === questionId);
}

export function rate(id: string, questionId: string, grade: Grade) {
  if (id !== activeSession()) return undefined;
  const session = lookup(id);
  if (!session || session.day !== localClock().day) return undefined;
  const question = current(session);
  if (!question || question.id !== questionId) return view(session);
  return transaction(() => {
    if (one('SELECT question FROM reviews WHERE question=?', questionId)) return view(session);
    const concept = one<Concept>('SELECT * FROM concepts WHERE id=?', question.conceptId)!;
    let due: number | null = null;
    const now = new Date();
    if (question.kind === 'recall') {
      const card = nextCard(concept.card ? JSON.parse(concept.card) as Card : null, grade, now);
      due = card.due.getTime();
      const passed = grade >= Rating.Good || grade === Rating.Hard && concept.passed ? 1 : 0;
      run('UPDATE concepts SET card=?,passed=?,due=?,needs_check=0 WHERE id=?',
        JSON.stringify(card), passed, due, concept.id);
    }
    run('INSERT INTO reviews VALUES (?,?,?,?,?,?,?)', questionId, question.conceptId, id, question.kind, grade, now.getTime(), due);
    session.cursor++;
    if (question.kind === 'recall' && !current(session) && session.questions.length < session.limit) {
      const fresh = selectRecall(candidates(), session.limit, bonusSlots(settings(), session.limit), session.questions);
      session.questions.push(...buildQuestions(fresh));
    }
    save(session);
    return view(session);
  });
}

const bonusJobs = new Map<string, Promise<string>>();
export async function addBonus(id: string) {
  if (id !== activeSession()) return undefined;
  let session = lookup(id);
  if (!session) return undefined;
  let job = bonusJobs.get(id);
  if (!job && view(session).canBonus) {
    const captured = session;
    job = (async () => {
      const config = settings();
      const last = one<{concept: string}>('SELECT concept FROM reviews WHERE session=? AND kind=? AND rating>=? ORDER BY created DESC LIMIT 1', id, 'recall', Rating.Good);
      const concept = last && one<Concept>('SELECT * FROM concepts WHERE id=? AND active=1', last.concept);
      const anchor = concept && activeNote(concept.note_id);
      let status = 'No bonus question available.';
      try {
        const scope = selection();
        if (!anchor || !concept || !inScope(anchor.path, scope)) return status;
        const notes = liveNotes().filter(note => note.id !== anchor.id && note.body && inScope(note.path, scope));
        const linked = new Set(links(anchor.body).map(link => linkTarget(anchor.path, link, notes.map(note => note.path))));
        notes.sort((a, b) => Number(linked.has(b.path)) - Number(linked.has(a.path)));
        const kind = config.bonus[all('SELECT 1 FROM reviews WHERE kind<>?', 'recall').length % config.bonus.length];
        const previousQuestions = captured.questions.slice(0, captured.cursor)
          .filter(question => refreshQuestion(question)).map(question => question.prompt);
        const bonus = await bonusQuestion(kind, anchor, notes, previousQuestions);
        if (!bonus || !settings().bonus.includes(kind) || captured.day !== localClock().day || id !== activeSession()) return status;
        const question = { ...bonus, id: randomUUID(), conceptId: concept.id, title: concept.label, kind };
        const seen = new Set(captured.questions.flatMap(savedKeys));
        if (savedKeys(question).some(key => seen.has(key))) return 'The bonus repeated a question from this session and was skipped.';
        if (refreshQuestion(question)) { captured.questions.push(question); status = ''; }
      } catch {
        status = 'Pi could not generate a bonus question. Your recall review is saved.';
      } finally {
        captured.bonusTried = true;
        save(captured);
      }
      return status;
    })();
    bonusJobs.set(id, job);
    void job.finally(() => bonusJobs.delete(id));
  }
  const message = job && await job;
  session = lookup(id)!;
  return { ...view(session), message };
}

