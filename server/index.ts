import { createReadStream, existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import Fastify from 'fastify';
import staticFiles from '@fastify/static';
import { z } from 'zod';
import { all, baseUrl, data, defaultReminderTime, localClock, one, port, preferredSubject, read, selection, selectionSchema, settings, settingsSchema, timeZone, transaction, vault, write } from './db.ts';
import type { Note } from './db.ts';
import { project } from './env.ts';
import { analysisStatus, analyzeNext, editEdge, graph, mergeConcept, retryAnalysis } from './graph.ts';
import { assetPath, folders, scan, watchVault } from './vault.ts';
import { addBonus, rate, readyCount, revealAnswer, startReview } from './review.ts';
import { piModels } from './pi.ts';
import { desktopTick } from './desktop.ts';
import { usageDashboard, usageSince } from './usage.ts';
import { completeMathInExcerpt } from '../shared/markdown-math.ts';

const app = Fastify({ logger: { level: 'warn' } });
const trusted = new Set([baseUrl, 'http://localhost:' + port, 'http://127.0.0.1:5173', 'http://localhost:5173']);
app.addHook('onRequest', async (request, reply) => {
  const host = request.headers.host;
  if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port &&
    host !== '127.0.0.1:5173' && host !== 'localhost:5173') {
    return reply.code(403).send({ message: 'RecallTree is only available on the local machine.' });
  }
  const origin = request.headers.origin;
  const browserSite = request.headers['sec-fetch-site'];
  if (origin && !trusted.has(origin) || browserSite === 'cross-site' && request.url.startsWith('/api/')) {
    return reply.code(403).send({ message: 'Invalid application origin.' });
  }
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Frame-Options', 'DENY');
});
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof z.ZodError) return reply.code(400).send({ message: 'Check the supplied values.', issues: error.issues });
  const status = (error as {statusCode?: number}).statusCode;
  if (status && status < 500) return reply.code(status).send({message: (error as Error).message});
  app.log.error(error);
  return reply.code(500).send({ message: 'RecallTree could not complete this action.' });
});
let indexStatus = '';
function reindex() {
  try { const count = scan(); indexStatus = ''; return count; }
  catch { indexStatus = 'The vault could not be read. The previous index remains available.'; }
}
reindex();

app.get('/api/state', async () => {
  const map = graph();
  return {
    ...map, settings: settings(), roots: selection(), pending: read('pendingRoots', null),
    analysis: analysisStatus(), indexStatus, due: readyCount(),
    vault, data, timeZone, preferredSubject, nextMonday: localClock().nextMonday,
  };
});
app.put('/api/settings', async ({body}) => {
  const config = settingsSchema.parse(body);
  const previous = settings();
  if (config.model && JSON.stringify(config.model) !== JSON.stringify(previous.model)) {
    const { models } = await piModels();
    if (!models.some(model => model.id === config.model?.id && model.provider === config.model.provider)) {
      throw Object.assign(new Error('That model is unavailable in Pi.'), {statusCode: 400});
    }
  }
  const { time, ...preferences } = config;
  write('settings', time === defaultReminderTime ? preferences : config);
  if (JSON.stringify(config.model) !== JSON.stringify(previous.model)) retryAnalysis();
  return config;
});
app.get('/api/models', async (_request, reply) => {
  try { return await piModels(true); }
  catch (error) { return reply.code(503).send({message: error instanceof Error ? error.message : 'Pi is unavailable.'}); }
});
app.get('/api/usage/live', async ({query}, reply) => {
  const {after} = z.object({after:z.coerce.number().int().nonnegative().optional()}).parse(query);
  reply.header('Cache-Control', 'no-store');
  return usageSince(after);
});
app.get('/api/usage', async ({query}, reply) => {
  const {range, offset} = z.object({
    range:z.enum(['7','30','all']).default('30'), offset:z.coerce.number().int().nonnegative().default(0),
  }).parse(query);
  const since = range === 'all' ? 0 : Date.now() - Number(range) * 86_400_000;
  reply.header('Cache-Control', 'no-store');
  return usageDashboard(since, offset);
});
app.put('/api/roots', async ({body}) => {
  const { value, when } = z.object({value: selectionSchema, when: z.enum(['now','next'])}).parse(body);
  const valid = new Set(folders());
  const cleaned = {
    include: [...new Set(value.include)].filter(path => valid.has(path)),
    exclude: [...new Set(value.exclude)].filter(path => valid.has(path)),
  };
  transaction(() => {
    if (when === 'next') write('pendingRoots', { from: localClock().nextMonday, value: cleaned });
    else {
      if (JSON.stringify(read('roots', null)) !== JSON.stringify(cleaned)) write('sessionId', '');
      write('roots', cleaned);
    }
  });
  if (when === 'now') void analyzeNext();
  return { saved: true };
});
app.post('/api/reindex', async () => {
  reindex();
  retryAnalysis();
  return { status: indexStatus };
});
app.get('/api/concepts/:id', async ({ params }, reply) => {
  const {id} = z.object({id: z.string()}).parse(params);
  const concept = one<{label:string; path:string; evidence:string; note_id:string; body:string}>(
    'SELECT c.label,n.path,c.evidence,c.note_id,n.body FROM concepts c JOIN notes n ON n.id=c.note_id WHERE c.id=? AND c.active=1 AND n.active=1', id);
  if (!concept) return reply.code(404).send({message:'Concept is unavailable.'});
  const {body, ...detail} = concept;
  return { ...detail, evidence: completeMathInExcerpt(body, detail.evidence),
    history: all('SELECT rating,created,next_due,kind FROM reviews WHERE concept=? ORDER BY created DESC LIMIT 25', id) };
});
app.put('/api/edge', async ({body}, reply) => {
  const {source,target,kind,remove} = z.object({
    source: z.string(), target: z.string(), kind: z.enum(['prerequisite','related']), remove: z.boolean(),
  }).parse(body);
  if (!editEdge(source, target, kind, remove)) return reply.code(409).send({message:'Choose two different concepts without a prerequisite cycle.'});
  return { saved:true };
});
app.post('/api/merge', async ({body}, reply) => {
  const {source,target} = z.object({source:z.string(),target:z.string()}).parse(body);
  if (!mergeConcept(source,target)) return reply.code(409).send({message:'Choose two different active concepts.'});
  return { saved:true };
});
app.get('/api/asset', async ({ query }, reply) => {
  const { noteId, name } = z.object({noteId:z.string(),name:z.string().max(512)}).parse(query);
  const note = one<Note>('SELECT * FROM notes WHERE id=? AND active=1', noteId);
  let file: string | undefined;
  try { if (note) file = assetPath(note.path, name); } catch { /* Missing attachment. */ }
  if (!file) return reply.code(404).send();
  const format = extname(file).toLowerCase().slice(1);
  return reply.type('image/' + (format === 'jpg' ? 'jpeg' : format)).send(createReadStream(file));
});
app.post('/api/review', async () => startReview());
app.post('/api/reveal', async ({body}, reply) => {
  const {id, question} = z.object({id:z.string(),question:z.string()}).parse(body);
  return revealAnswer(id, question) || reply.code(404).send({message:'This review session has expired.'});
});
app.post('/api/rate', async ({body}, reply) => {
  const {id, question, grade} = z.object({id:z.string(),question:z.string(),grade:z.union([z.literal(1),z.literal(2),z.literal(3),z.literal(4)])}).parse(body);
  return rate(id, question, grade) || reply.code(404).send({message:'This review session has expired.'});
});
app.post('/api/bonus', async ({body}, reply) => {
  const {id} = z.object({id:z.string()}).parse(body);
  return await addBonus(id) || reply.code(404).send({message:'This review session has expired.'});
});
app.post('/api/tick', async () => { desktopTick(); return { checked: true }; });

const dist = join(project, 'dist');
if (existsSync(join(dist, 'index.html'))) {
  await app.register(staticFiles, { root: dist });
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && request.headers.accept?.includes('text/html') && !request.url.startsWith('/api/')) return reply.sendFile('index.html');
    return reply.code(404).send({message:'Page unavailable.'});
  });
}
await app.listen({ host: '127.0.0.1', port });
console.log('RecallTree listening at ' + baseUrl);
const watcher = existsSync(vault) ? watchVault(() => { indexStatus = ''; void analyzeNext(); },
  () => { indexStatus = 'Vault monitoring encountered an error. Use Refresh vault to retry.'; }) : undefined;
const analysisTimer = setInterval(() => { void analyzeNext(); }, 5000);
for (const signal of ['SIGINT','SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(analysisTimer);
    void Promise.all([app.close(), watcher?.close()]).then(() => process.exit(0));
  });
}

