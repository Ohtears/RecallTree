import { z } from 'zod';
import { all, one, run } from './db.ts';
import type { BonusType } from './db.ts';

export type UsageContext = { purpose: 'path' | BonusType; subject: string };
const count = z.number().int().nonnegative();
const assistant = z.object({
  role: z.literal('assistant'), provider: z.string().min(1), model: z.string().min(1),
  responseModel: z.string().optional(), responseId: z.string().optional(), stopReason: z.string().optional(),
  usage: z.object({ input: count, output: count, cacheRead: count, cacheWrite: count, totalTokens: count.optional() }),
});

export type UsageRecord = UsageContext & {
  id: number; recordedAt: number; provider: string; model: string; requestedModel: string;
  input: number; output: number; cacheRead: number; cacheWrite: number; tokens: number; stopReason: string | null;
};
const columns = 'id, recorded_at AS recordedAt, provider, model, requested_model AS requestedModel, purpose, subject, ' +
  'input_tokens AS input, output_tokens AS output, cache_read AS cacheRead, cache_write AS cacheWrite, ' +
  'total_tokens AS tokens, stop_reason AS stopReason';

export function recordPiUsage(message: unknown, context: UsageContext, seen: Set<string>) {
  const parsed = assistant.safeParse(message);
  if (!parsed.success || parsed.data.stopReason === 'pending') return;
  const {provider, model, responseModel, responseId, stopReason, usage} = parsed.data;
  const {input, output, cacheRead, cacheWrite, totalTokens} = usage;
  const tokens = totalTokens || (input + output + cacheRead + cacheWrite);
  if (!tokens) return;
  const key = responseId ? provider + '/' + responseId : undefined;
  if (key && seen.has(key)) return;
  run('INSERT INTO pi_usage (recorded_at,provider,model,requested_model,purpose,subject,input_tokens,output_tokens,cache_read,cache_write,total_tokens,stop_reason) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', Date.now(), provider, responseModel || model, model, context.purpose, context.subject,
    input, output, cacheRead, cacheWrite, tokens, stopReason ?? null);
  if (key) seen.add(key);
}

export const activityPageSize = 25;

export function usageSince(after?: number) {
  if (after === undefined) {
    const cursor = one<{cursor:number}>('SELECT COALESCE(MAX(id),0) AS cursor FROM pi_usage')!.cursor;
    return {cursor, items:[] as UsageRecord[]};
  }
  const items = all<UsageRecord>('SELECT ' + columns + ' FROM pi_usage WHERE id>? ORDER BY id LIMIT 100', after);
  return {cursor:items.at(-1)?.id ?? after, items};
}

export function usageDashboard(since: number, offset: number) {
  const where = ' FROM pi_usage WHERE recorded_at>=?';
  const summary = one<{
    requests:number; tokens:number; input:number; output:number; cacheRead:number; cacheWrite:number; modelCount:number;
  }>('SELECT COUNT(*) AS requests, COALESCE(SUM(total_tokens),0) AS tokens, COALESCE(SUM(input_tokens),0) AS input, ' +
    'COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(cache_read),0) AS cacheRead, COALESCE(SUM(cache_write),0) AS cacheWrite, ' +
    "COUNT(DISTINCT provider || char(10) || model) AS modelCount" + where, since)!;
  const models = all<{provider:string;model:string;tokens:number}>('SELECT provider, model, SUM(total_tokens) AS tokens' +
    where + ' GROUP BY provider, model ORDER BY tokens DESC, provider, model', since);
  const purposes = all<{purpose:UsageContext['purpose'];tokens:number}>('SELECT purpose, SUM(total_tokens) AS tokens' +
    where + ' GROUP BY purpose ORDER BY tokens DESC, purpose', since);
  const history = all<UsageRecord>('SELECT ' + columns + where + ' ORDER BY id DESC LIMIT ? OFFSET ?', since, activityPageSize, offset);
  return {summary, models, purposes, history, pageSize:activityPageSize};
}
