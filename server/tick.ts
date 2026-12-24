import './env.ts';

const port = process.env.RECALLTREE_PORT || '4178';
try {
  const response = await fetch('http://127.0.0.1:' + port + '/api/tick', {method:'POST', signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error('HTTP ' + response.status);
} catch (error) {
  console.error('RecallTree could not check its reminders.', error);
  process.exitCode = 1;
}
