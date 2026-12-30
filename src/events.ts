import { z } from 'zod';

export const SETTLED = 'bet.settled';
export const ROLLBACK = 'bet.rollback';

/** The event can never be processed as it is: it goes to the dead letter queue, not to a retry. */
export class InvalidEventError extends Error {}

const id = z.string().trim().min(1).max(128);
/** The rates file uses it too, so "usd" and "USD" are the same everywhere. */
export const currency = z.string().trim().toUpperCase().min(1).max(16);
/** A JSON number or a decimal string. Kept as text: PostgreSQL does the arithmetic in numeric. */
const amount = z.union([z.string(), z.number()]).transform(String).pipe(z.string().max(40).regex(/^\d+(\.\d+)?(e[+-]?\d{1,2})?$/i));

const BetSettled = z.object({
  betId: id,
  playerId: id,
  currency,
  stake: amount,
  winAmount: amount,
  settledAt: z.iso.datetime({ offset: true }),
});
const BetRollback = z.object({ betId: id });

export type BetSettled = z.infer<typeof BetSettled>;
export type BetEvent = { type: typeof SETTLED; bet: BetSettled } | { type: typeof ROLLBACK; betId: string };

export function parseEvent(type: string, body: Buffer): BetEvent {
  let json: unknown;
  try {
    json = JSON.parse(body.toString('utf8'));
  } catch {
    throw new InvalidEventError('body is not JSON');
  }
  if (type === SETTLED) return { type, bet: check(BetSettled, json) };
  if (type === ROLLBACK) return { type, betId: check(BetRollback, json).betId };
  throw new InvalidEventError(`unknown event type "${type}"`);
}

function check<T>(schema: z.ZodType<T>, json: unknown): T {
  const r = schema.safeParse(json);
  if (r.success) return r.data;
  throw new InvalidEventError(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
}
