import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Rating } from 'ts-fsrs';
import type { Session } from '../server/db.ts';

const workspace = mkdtempSync(join(tmpdir(), 'recalltree-tests.'));
const userVault = join(workspace, 'vault');
process.env.RECALLTREE_VAULT = userVault;
process.env.RECALLTREE_DATA = join(workspace, 'data');
process.env.RECALLTREE_DB = ':memory:';
process.env.RECALLTREE_TIMEZONE = 'America/New_York';
process.env.RECALLTREE_REMINDER_TIME = '07:20';
for (const dir of ['Algebra','Algebra/Nested','Algorithms','Outside']) mkdirSync(join(userVault,dir),{recursive:true});
const note = (path: string, value: string) => writeFileSync(join(userVault,path),value);
note('Algebra/Zebra.md', 'A vector is an element of a vector space.');
note('Algebra/Nested/Coordinate.md', 'Coordinates depend on the chosen basis. See [[Zebra]].');
note('Algorithms/Stack.md', 'A stack uses last-in, first-out ordering.');
note('Outside/Hidden.md', 'A triangle has three sides.');

const { all, inScope, localClock, one, run, settings, timeZone, write } = await import('../server/db.ts');
const { scan, linkTarget } = await import('../server/vault.ts');
const { editEdge, graph, mergeConcept, makesCycle, analyzeNext, analysisStatus } = await import('../server/graph.ts');
const { addBonus, nextCard, rate, revealAnswer, startReview, readyCount } = await import('../server/review.ts');
const { usageSince, usageDashboard } = await import('../server/usage.ts');

test('study clock uses the configured timezone and respects daylight saving time', () => {
  assert.equal(timeZone, 'America/New_York');
  assert.equal(settings().time, '07:20');
  assert.equal(localClock(new Date('2026-03-08T04:59:00Z')).day, '2026-03-07');
  assert.equal(localClock(new Date('2026-03-08T05:00:00Z')).day, '2026-03-08');
  assert.equal(localClock(new Date('2026-03-08T06:59:00Z')).time, '01:59');
  assert.equal(localClock(new Date('2026-03-08T07:00:00Z')).time, '03:00');
});

test('scope, weekly boundary, and successful recall intervals', () => {
  const roots = {include:['Algebra','Algebra/Nested/Special'],exclude:['Algebra/Nested']};
  assert.ok(inScope('Algebra/Zebra.md',roots));
  assert.ok(!inScope('Algebra/Nested/Coordinate.md',roots));
  assert.ok(inScope('Algebra/Nested/Special/Note.md',roots));
  assert.equal(localClock(new Date('2026-12-27T18:00:00Z')).nextMonday, '2026-12-28');
  let date = new Date('2026-12-24T16:30:00Z');
  let card = nextCard(null, Rating.Good, date);
  for (let i=0;i<4;i++) {
    const interval = card.due.getTime() - date.getTime();
    date = card.due;
    card = nextCard(JSON.parse(JSON.stringify(card)),Rating.Good,date);
    assert.ok(card.due.getTime() - date.getTime() > interval);
  }
  const lapse = nextCard(card,Rating.Again,card.due);
  assert.ok(lapse.scheduled_days < card.scheduled_days);
});

test('scoped session, immediate unlock, idempotent rating, move, revision and merge', () => {
  assert.equal(scan(),4);
  write('roots',{include:['Algebra'],exclude:[]});
  const lookup = (label:string) => graph().nodes.find(node => node.label===label)!;
  const prerequisite = lookup('Zebra');
  const dependent = lookup('Coordinate');
  assert.equal(linkTarget('Algebra/Nested/Coordinate.md','Zebra',['Algebra/Zebra.md','Outside/Zebra.md']),undefined);
  assert.ok(editEdge(prerequisite.id,dependent.id,'prerequisite',false));
  assert.ok(makesCycle(graph().edges,dependent.id,prerequisite.id));
  assert.equal(lookup('Coordinate').status,'Locked');
  const first = startReview();
  assert.equal(first.question?.title,'Zebra');
  assert.equal(first.question?.answer,undefined);
  assert.equal(revealAnswer(first.id,first.question!.id)?.question?.answer,'A vector is an element of a vector space.');
  const next = rate(first.id,first.question!.id,Rating.Good)!;
  assert.equal(next.question?.title,'Coordinate');
  assert.equal(lookup('Zebra').status,'Retained');
  assert.equal(rate(first.id, first.question!.id, Rating.Good)?.reviews.length,1);
  assert.equal(rate(first.id,next.question!.id,Rating.Good)?.reviews.length,2);
  assert.equal(readyCount(),0);

  renameSync(join(userVault,'Algebra/Zebra.md'),join(userVault,'Algebra/Renamed.md'));
  scan();
  assert.equal(lookup('Renamed').id,prerequisite.id);
  assert.ok(lookup('Renamed').passed);
  note('Algebra/Renamed.md','A vector belongs to a vector space over a field.');
  scan();
  assert.equal(lookup('Renamed').status,'Due');
  assert.equal(lookup('Coordinate').status,'Retained');
  assert.ok(mergeConcept(dependent.id,prerequisite.id));
  assert.equal(all('SELECT * FROM reviews WHERE concept=?',prerequisite.id).length,2);
  unlinkSync(join(userVault,'Algebra/Renamed.md'));
  scan();
  assert.equal(graph().nodes.find(node => node.id===prerequisite.id),undefined);
  assert.equal(all('SELECT * FROM reviews').length,2);
});

test('Pi RPC grounds questions in checked notes and records each reported model response once', async () => {
  const executable = join(workspace,'pi');
  writeFileSync(executable,`#!/usr/bin/node
const readline = require('node:readline');
const send = data => console.log(JSON.stringify(data));
let answer;
const model = {id:'test',provider:'fixture',input:['text']};
readline.createInterface({input:process.stdin}).on('line', line => {
  const entry = JSON.parse(line);
  if (entry.type === 'get_available_models') return send({type:'response',id:entry.id,success:true,data:{models:[model]}});
  if (entry.type === 'get_state') return send({type:'response',id:entry.id,success:true,data:{model}});
  if (entry.type === 'prompt') {
    if (entry.message.includes('A triangle has three sides')) process.exit(2);
    answer = JSON.stringify({concepts:[{title:'Stack',prompt:'Which ordering does a stack use?',answer:'Last-in, first-out.',evidence:'A stack uses last-in, first-out ordering.'}]});
    send({type:'response',id:entry.id,success:true,data:{disposition:'started'}});
    const response = {role:'assistant',provider:'fixture',model:'test',responseModel:'test-actual',
      responseId:'completed',stopReason:'stop',usage:{input:120,output:40,cacheRead:30,cacheWrite:10,totalTokens:200,reasoning:20}};
    const failed = {...response,responseId:'failed',stopReason:'error',usage:{input:15,output:0,cacheRead:0,cacheWrite:0,totalTokens:15}};
    send({type:'message_update',usage:response.usage});
    send({type:'message_end',message:failed});
    send({type:'message_end',message:response});
    send({type:'message_end',message:response});
    send({type:'agent_end',messages:[response]});
    send({type:'agent_settled'});
  }
  if (entry.type === 'get_last_assistant_text') send({type:'response',id:entry.id,success:true,data:{text:answer}});
});
`,{mode:0o700});
  process.env.RECALLTREE_PI = executable;
  write('roots',{include:['Algorithms'],exclude:[]});
  await analyzeNext();
  assert.equal(graph().analyzed,1,analysisStatus().message);
  assert.equal(all<{prompt:string}>("SELECT prompt FROM concepts WHERE label='Stack'")[0].prompt,'Which ordering does a stack use?');
  const {summary,models,purposes,history} = usageDashboard(0,0);
  assert.deepEqual({...summary},{requests:2,tokens:215,input:135,output:40,cacheRead:30,cacheWrite:10,modelCount:1});
  assert.deepEqual(models.map(row => ({...row})),[{provider:'fixture',model:'test-actual',tokens:215}]);
  assert.deepEqual(purposes.map(row => ({...row})),[{purpose:'path',tokens:215}]);
  assert.equal(history[0].requestedModel,'test');
  assert.equal(history[0].subject,'Algorithms/Stack.md');
  assert.equal(history[1].stopReason,'error');
  assert.ok(Math.abs(Date.now() - history[0].recordedAt) < 30_000);
  assert.deepEqual(usageSince(),{cursor:history[0].id,items:[]});
  assert.deepEqual(usageSince(history[1].id).items,[history[0]]);
  assert.equal(usageDashboard(Date.now()+60_000,0).summary.tokens,0);
});

const stackEvidence = 'A stack uses last-in, first-out ordering.';
const stackPrompt = 'Which ordering does a **stack** use?';
const stackAnswer = 'Last in, first out.';

function reviewFixture(folder: string, extraNote = false) {
  mkdirSync(join(userVault, folder));
  note(folder + '/A.md', stackEvidence);
  if (extraNote) note(folder + '/B.md', stackEvidence);
  scan();
  write('roots', {include:[folder], exclude:[]});
  write('sessionId', '');
  write('settings', {limit:5});
  const overview = (file: string) => one<{id:string; note_id:string}>(
    'SELECT c.id,c.note_id FROM concepts c JOIN notes n ON n.id=c.note_id WHERE n.path=?', folder + '/' + file + '.md')!;
  const first = overview('A');
  run('UPDATE concepts SET prompt=?,answer=? WHERE id=?', stackPrompt, stackAnswer, first.id);
  const detail = (label: string, prompt: string, answer: string, file = 'A') => {
    const id = folder + ':' + label;
    run('INSERT INTO concepts (id,note_id,label,evidence,prompt,answer) VALUES (?,?,?,?,?,?)',
      id, overview(file).note_id, label, stackEvidence, prompt, answer);
    return id;
  };
  return {first, overview, detail};
}

test('review fills its limit with unique prompts and skips rewordings of the same grounded answer', () => {
  const {detail, overview} = reviewFixture('Unique', true);
  detail('A rephrased', 'In what order are stack items removed?', stackAnswer);
  run('UPDATE concepts SET prompt=? WHERE id=?', ' WHICH  ordering does a stack use! ', overview('B').id);
  const prompts = ['Is $x$ positive?', 'Is $X$ positive?', 'Is `push` available?', 'Is `pop` available?'];
  prompts.forEach((prompt, index) => detail('B' + index, prompt, 'Yes.', 'B'));
  detail('Z', 'What else is in the note?', 'Another fact.', 'B');
  write('settings', {limit:10});
  assert.equal(readyCount(), 6);
  write('settings', {limit:5});
  assert.equal(readyCount(), 5);
  let session = startReview();
  assert.equal(session.size, 5);
  for (const prompt of [stackPrompt, ...prompts]) {
    assert.equal(session.question?.prompt, prompt);
    session = rate(session.id, session.question!.id, Rating.Good)!;
  }
  assert.equal(session.question, undefined);
  assert.equal(session.reviews.length, 5);
});

test('resuming a saved session skips queued repeats and a prerequisite unlock fills with an unseen question', () => {
  const {first, detail} = reviewFixture('Unlock');
  const duplicate = detail('B', 'Which ordering does a stack use?', stackAnswer);
  const unique = detail('C', 'Where are items added to a stack?', 'At the top.');
  assert.ok(editEdge(first.id, duplicate, 'prerequisite', false));
  assert.ok(editEdge(first.id, unique, 'prerequisite', false));
  const initial = startReview();
  assert.equal(initial.size, 1);
  const legacy: Session = JSON.parse(one<{data:string}>('SELECT data FROM sessions WHERE id=?', initial.id)!.data);
  legacy.questions.push({ ...legacy.questions[0], id:'queued-repeat', conceptId:duplicate, prompt:'Which ordering does a stack use?' });
  run('UPDATE sessions SET data=? WHERE id=?', JSON.stringify(legacy), legacy.id);

  const resumed = startReview();
  const next = rate(resumed.id, resumed.question!.id, Rating.Good)!;
  assert.equal(next.question?.prompt, 'Where are items added to a stack?');
  assert.equal(next.size, 2);
  const done = rate(next.id, next.question!.id, Rating.Good)!;
  assert.equal(done.question, undefined);
  assert.equal(done.reviews.length, 2);
});

test('bonus generation is given the earlier prompts and cannot append a repeat', async () => {
  const executable = join(workspace, 'pi-bonus');
  writeFileSync(executable, `#!/usr/bin/node
const readline = require('node:readline');
const send = data => console.log(JSON.stringify(data));
let answer;
readline.createInterface({input:process.stdin}).on('line', line => {
  const entry = JSON.parse(line);
  if (entry.type === 'prompt') {
    const context = JSON.parse(entry.message.split('\\nNotebook data:\\n')[1]);
    if (context.previousQuestions.length !== 1 || context.previousQuestions[0] !== ${JSON.stringify(stackPrompt)}) process.exit(2);
    const distinct = process.env.TEST_DISTINCT_BONUS === '1';
    answer = JSON.stringify({prompt:distinct ? 'How could a stack implement undo?' : ' WHICH ordering does a stack use! ',
      answer:distinct ? 'Pop the most recent action.' : ${JSON.stringify(stackAnswer)},
      sources:[{index:0,evidence:${JSON.stringify(stackEvidence)}}]});
    send({type:'response',id:entry.id,success:true,data:{disposition:'started'}});
    send({type:'agent_settled'});
  }
  if (entry.type === 'get_last_assistant_text') send({type:'response',id:entry.id,success:true,data:{text:answer}});
});
`, {mode:0o700});
  process.env.RECALLTREE_PI = executable;
  for (const distinct of [false, true]) {
    reviewFixture(distinct ? 'BonusDistinct' : 'BonusRepeat');
    write('settings', {limit:2, bonus:['reasoning']});
    process.env.TEST_DISTINCT_BONUS = distinct ? '1' : '0';
    const initial = startReview();
    assert.ok(rate(initial.id, initial.question!.id, Rating.Good)?.canBonus);
    const result = await addBonus(initial.id);
    assert.equal(result?.canBonus, false);
    assert.equal(result?.size, distinct ? 2 : 1);
    assert.equal(result?.question?.prompt, distinct ? 'How could a stack implement undo?' : undefined);
    assert.match(result?.message ?? '', distinct ? /^$/ : /repeated a question/);
  }
  delete process.env.TEST_DISTINCT_BONUS;
});

