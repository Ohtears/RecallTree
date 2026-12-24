import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { resolveConfigPath } from './env.ts';

const vaultPath = process.env.RECALLTREE_VAULT;
if (!vaultPath?.trim()) throw new Error('Set RECALLTREE_VAULT in .env to the path of your Obsidian vault.');
export const vault = resolveConfigPath(vaultPath);
export const preferredSubject = process.env.RECALLTREE_PREFERRED_SUBJECT || '';
export const data = resolve(process.env.RECALLTREE_DATA || join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'recalltree'));
export const port = Number(process.env.RECALLTREE_PORT || 4178);
export const baseUrl = 'http://127.0.0.1:' + port;

export const bonusTypes = ['connections', 'general', 'reasoning', 'challenge'] as const;
export type BonusType = typeof bonusTypes[number];
const modelSchema = z.object({ provider: z.string().min(1).max(100), id: z.string().min(1).max(200) });
const reminderTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export type Model = z.infer<typeof modelSchema>;
export const selectionSchema = z.object({
  include: z.array(z.string().min(1).max(512)).max(500),
  exclude: z.array(z.string().min(1).max(512)).max(500),
});
export type Selection = z.infer<typeof selectionSchema>;
export const settingsSchema = z.object({
  time: reminderTimeSchema,
  limit: z.number().int().min(1).max(30),
  reminders: z.boolean(),
  model: modelSchema.nullable(),
  bonus: z.array(z.enum(bonusTypes)).max(bonusTypes.length),
});
const configuredTime = reminderTimeSchema.safeParse(process.env.RECALLTREE_REMINDER_TIME ?? '20:00');
if (!configuredTime.success) throw new Error('RECALLTREE_REMINDER_TIME must use 24-hour HH:MM format.');
export const defaultReminderTime = configuredTime.data;
const defaults: z.infer<typeof settingsSchema> = { time: defaultReminderTime, limit: 5, reminders: true, model: null, bonus: [] };
export type Settings = typeof defaults;
export type Note = { id: string; path: string; body: string; digest: string; active: number; analyzed: string | null };
export type Concept = {
  id: string; note_id: string; label: string; evidence: string; prompt: string; answer: string;
  active: number; needs_check: number; card: string | null; passed: number; due: number | null;
};
export type Edge = { source: string; target: string; kind: 'prerequisite' | 'related'; manual: number };
export type Reference = { noteId: string; path: string; evidence: string; digest: string };
export type Question = {
  id: string; conceptId: string; title: string; prompt: string; answer: string;
  sources: Reference[]; kind: 'recall' | BonusType;
};
export type Session = { id: string; day: string; questions: Question[]; cursor: number; limit: number; bonusTried: boolean };
const blank: Selection = { include: [], exclude: [] };

export function openDb(filename: string) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(filename);
  database.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
  if (database.prepare('PRAGMA user_version').get()?.user_version === 0) database.exec(`
    BEGIN;
    CREATE TABLE notes (
      id TEXT PRIMARY KEY, path TEXT NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, analyzed TEXT
    );
    CREATE UNIQUE INDEX notes_active_path ON notes(path) WHERE active=1;
    CREATE TABLE concepts (
      id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id), label TEXT NOT NULL,
      evidence TEXT NOT NULL, prompt TEXT NOT NULL, answer TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
      needs_check INTEGER NOT NULL DEFAULT 0, card TEXT, passed INTEGER NOT NULL DEFAULT 0, due INTEGER
    );
    CREATE INDEX concepts_note ON concepts(note_id);
    CREATE TABLE edges (
      source TEXT REFERENCES concepts(id), target TEXT REFERENCES concepts(id),
      kind TEXT NOT NULL CHECK(kind IN ('prerequisite','related')), manual INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(source,target,kind)
    );
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE reviews (
      question TEXT PRIMARY KEY, concept TEXT NOT NULL REFERENCES concepts(id), session TEXT NOT NULL REFERENCES sessions(id),
      kind TEXT NOT NULL, rating INTEGER NOT NULL, created INTEGER NOT NULL, next_due INTEGER
    );
    CREATE INDEX history ON reviews(concept, created);
    PRAGMA user_version=1;
    COMMIT;
  `);
  if (database.prepare('PRAGMA user_version').get()?.user_version === 1) database.exec(`
    BEGIN;
    CREATE TABLE concept_merges (
      source TEXT PRIMARY KEY REFERENCES concepts(id), target TEXT NOT NULL REFERENCES concepts(id)
    );
    PRAGMA user_version=2;
    COMMIT;
  `);
  if (database.prepare('PRAGMA user_version').get()?.user_version === 2) database.exec(`
    BEGIN;
    CREATE TABLE pi_usage (
      id INTEGER PRIMARY KEY, recorded_at INTEGER NOT NULL, provider TEXT NOT NULL,
      model TEXT NOT NULL, requested_model TEXT NOT NULL, purpose TEXT NOT NULL, subject TEXT NOT NULL,
      input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read INTEGER NOT NULL,
      cache_write INTEGER NOT NULL, total_tokens INTEGER NOT NULL, stop_reason TEXT
    );
    CREATE INDEX pi_usage_time ON pi_usage(recorded_at);
    PRAGMA user_version=3;
    COMMIT;
  `);
  return database;
}
export const db = openDb(process.env.RECALLTREE_DB || join(data, 'study.sqlite'));
export function all<T>(sql: string, ...args: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...args) as T[];
}
export function one<T>(sql: string, ...args: (string | number | null)[]): T | undefined {
  return db.prepare(sql).get(...args) as T | undefined;
}
export function run(sql: string, ...args: (string | number | null)[]) {
  return db.prepare(sql).run(...args);
}
export function transaction<T>(work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export function read<T>(key: string, fallback: T): T {
  const row = one<{value: string}>('SELECT value FROM kv WHERE key=?', key);
  return row ? JSON.parse(row.value) as T : fallback;
}
export function write(key: string, value: unknown) {
  run('INSERT INTO kv VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}
export function settings() {
  return settingsSchema.parse({ ...defaults, ...read('settings', {}) });
}
export function inScope(path: string, selection: Selection): boolean {
  const candidates = [
    ...selection.include.map(root => ({ root, include: true })),
    ...selection.exclude.map(root => ({ root, include: false })),
  ].filter(({root}) => path === root || path.startsWith(root + '/'));
  candidates.sort((a, b) => b.root.length - a.root.length || Number(a.include) - Number(b.include));
  return candidates[0]?.include ?? false;
}

function createStudyClock() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: process.env.RECALLTREE_TIMEZONE || undefined,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hourCycle: 'h23', hour: '2-digit', minute: '2-digit', weekday: 'short',
    });
  } catch (error) {
    throw new Error('Set RECALLTREE_TIMEZONE to a valid IANA timezone, such as Europe/Berlin.', { cause: error });
  }
}
const clock = createStudyClock();
export const timeZone = clock.resolvedOptions().timeZone;
export function localClock(at = new Date()) {
  const parts = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, value]));
  const day = parts.year + '-' + parts.month + '-' + parts.day;
  const time = parts.hour + ':' + parts.minute;
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday);
  const next = new Date(day + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate() + 7 - weekday);
  return { day, time, weekday, nextMonday: next.toISOString().slice(0, 10) };
}
export function selection(): Selection {
  const future = read<{from: string; value: Selection} | null>('pendingRoots', null);
  if (future && future.from <= localClock().day) transaction(() => {
    write('roots', future.value);
    write('pendingRoots', null);
    write('sessionId', '');
  });
  return read('roots', blank);
}
