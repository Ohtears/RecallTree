import { spawn } from 'node:child_process';
import { baseUrl, localClock, read, selection, settings, write } from './db.ts';
import { previewPrompt, readyCount } from './review.ts';

let pending = false;
function notify(title: string, body: string, weekly: boolean, sent: () => void) {
  const clean = body.replace(/[*_#\x60]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').slice(0, 360);
  const child = spawn('/usr/bin/notify-send', [
    '--app-name=RecallTree', '--icon=accessories-dictionary', '--print-id', '--expire-time=900000',
    '--action=open=' + (weekly ? 'Choose topics' : 'Start review'), '--action=snooze=Snooze 30 min',
    '--action=dismiss=Dismiss', '--', title, clean,
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
  let buffer = '';
  let announced = false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text: string) => {
    buffer += text;
    if (!announced && /^\d+\n/.test(buffer)) {
      announced = true;
      sent();
    }
  });
  child.once('error', () => { pending = false; });
  child.once('close', () => {
    pending = false;
    const action = buffer.trim().split('\n').at(-1);
    if (action === 'open') {
      const browser = spawn('/usr/bin/xdg-open', [baseUrl + (weekly ? '/?view=plan&week=next' : '/?view=review&start=1')], {stdio: 'ignore'});
      browser.on('error', () => {});
    }
    if (action === 'snooze') write(weekly ? 'weeklySnooze' : 'dailySnooze', Date.now() + 30 * 60_000);
  });
  const timeout = setTimeout(() => child.kill(), 15 * 60_000);
  child.once('close', () => clearTimeout(timeout));
}
export function desktopTick() {
  const config = settings();
  if (pending || !config.reminders) return;
  const {day, time, weekday, nextMonday} = localClock();
  const now = Date.now();
  const dailySnooze = read<number>('dailySnooze', 0);
  const due = time >= config.time && (dailySnooze > 0 ? dailySnooze <= now : read('lastDaily', '') !== day);
  const count = due ? readyCount() : 0;
  if (count) {
    pending = true;
    const roots = selection().include.map(root => root.split('/').at(-1)).join(' · ');
    const preview = previewPrompt()?.split(/\n\n/)[0] || '';
    notify('RecallTree · ' + count + (count === 1 ? ' question ready' : ' questions ready'),
      roots + (preview ? '\n' + preview : ''), false,
      () => { write('lastDaily', day); write('dailySnooze', 0); });
    return;
  }
  const weeklySnooze = read<number>('weeklySnooze', 0);
  const weeklyDue = weekday >= 4 && time >= config.time &&
    (weeklySnooze > 0 ? weeklySnooze <= now : read('lastWeekly', '') !== nextMonday);
  if (!weeklyDue) return;
  pending = true;
  notify('RecallTree · Plan next week', 'Check the subjects you want to review next week.', true,
    () => { write('lastWeekly', nextMonday); write('weeklySnooze', 0); });
}

