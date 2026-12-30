import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { currency } from './events';

const date = z.iso.datetime({ offset: true }).optional();

const Env = z.object({
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().default('postgres://tournament:tournament@localhost:15432/tournament'),
  RABBITMQ_URL: z.string().default('amqp://guest:guest@localhost:5672'),
  RATES_FILE: z.string().default('config/rates.json'),
  TOURNAMENT_START: date,
  TOURNAMENT_END: date,
});

/** USD for one unit of the currency. Strings, so a rate never becomes a float. A zero rate would silently give no points. */
const Rates = z.record(currency, z.string().regex(/^\d+(\.\d+)?$/).regex(/[1-9]/, 'must be more than 0'));

export type Config = ReturnType<typeof loadConfig>;
export const CONFIG = Symbol('CONFIG');

/** Reads and checks the settings. A mistake stops the service at start, not on the first bet. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  // An empty variable means the default.
  const e = Env.parse(Object.fromEntries(Object.entries(env).filter(([, value]) => value !== '')));
  return {
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    rabbitUrl: e.RABBITMQ_URL,
    rates: Rates.parse(JSON.parse(readFileSync(e.RATES_FILE, 'utf8'))),
    start: e.TOURNAMENT_START ?? '-infinity',
    end: e.TOURNAMENT_END ?? 'infinity',
  };
}
