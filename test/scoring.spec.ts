import { CONFIG } from '../src/config';
import { Database } from '../src/database';
import { InvalidEventError } from '../src/events';
import { ScoringService } from '../src/scoring.service';
import { bet, startApp } from './setup';

let ctx: Awaited<ReturnType<typeof startApp>>;
let scoring: ScoringService;
let db: Database;

beforeAll(async () => {
  ctx = await startApp({ TOURNAMENT_START: '2026-06-01T00:00:00Z', TOURNAMENT_END: '2026-07-01T00:00:00Z' });
  scoring = ctx.app.get(ScoringService);
  db = ctx.app.get(Database);
});
afterAll(() => ctx?.stop());
beforeEach(() => db.query('truncate bets, player_scores, bet_history'));

const points = async (playerId = 'anna') => (await db.query<{ points: string }>('select points from player_scores where player_id = $1', [playerId]))[0]?.points ?? '0';

test.each([
  ['whole dollars only', { stake: '10.99', winAmount: '30' }, '10'],
  ['less than a dollar', { stake: '0.99', winAmount: '5' }, '0'],
  ['another currency', { currency: 'EUR', stake: '10', winAmount: '30' }, '11'],
  ['exact arithmetic (a float gives 11 here)', { stake: '10.9999999999999999', winAmount: '30' }, '10'],
  ['lost', { winAmount: '0' }, '0'],
  ['stake returned', { stake: '10', winAmount: '10' }, '0'],
  ['first moment of the tournament', { settledAt: '2026-06-01T00:00:00Z' }, '10'],
  ['before the tournament', { settledAt: '2026-05-31T23:59:59Z' }, '0'],
  ['the end is not included', { settledAt: '2026-07-01T00:00:00Z' }, '0'],
])('points: %s', async (_, x, expected) => {
  await scoring.settle(bet(x));
  expect(await points()).toBe(expected);
});

test.each([
  ['ends before it starts', '2026-07-01T00:00:00Z', '2026-06-01T00:00:00Z'],
  ['has a time zone that PostgreSQL cannot read', '2026-06-01T00:00:00+23:00', 'infinity'],
  ['has a year that PostgreSQL cannot read', '0000-01-01T00:00:00Z', 'infinity'],
])('the service does not start when the period %s', async (_, start, end) => {
  await expect(new ScoringService(db, { ...ctx.app.get(CONFIG), start, end }).onModuleInit()).rejects.toThrow();
});

test('a duplicate changes nothing', async () => {
  const b = bet();
  expect(await scoring.settle(b)).toBe(true);
  expect(await scoring.settle(b)).toBe(false);
  expect(await points()).toBe('10');
});

test('a rollback takes back exactly the points of its bet, once', async () => {
  const b = bet();
  await scoring.settle(b);
  await scoring.settle(bet({ stake: '7' }));
  expect(await scoring.rollback(b.betId)).toBe(true);
  expect(await scoring.rollback(b.betId)).toBe(false);
  expect(await points()).toBe('7');
  await scoring.settle(b);
  expect(await points()).toBe('7');
});

test('the ledger keeps every event, also the ones that changed nothing', async () => {
  const b = bet();
  await scoring.settle(b);
  await scoring.settle(b);
  await scoring.rollback(b.betId);
  await scoring.rollback(b.betId);
  expect(await db.query(`select type, result, player_id, points::int from bet_history order by id`)).toEqual([
    { type: 'bet.settled', result: 'applied', player_id: 'anna', points: 10 },
    { type: 'bet.settled', result: 'ignored', player_id: 'anna', points: 0 },
    { type: 'bet.rollback', result: 'applied', player_id: 'anna', points: -10 },
    { type: 'bet.rollback', result: 'ignored', player_id: null, points: 0 },
  ]);
});

test('a rollback that comes before its bet still cancels it', async () => {
  const b = bet();
  await scoring.rollback(b.betId);
  expect(await scoring.settle(b)).toBe(false);
  expect(await points()).toBe('0');
});

test('a currency without a rate is an error, not zero points', async () => {
  await expect(scoring.settle(bet({ currency: 'XXX' }))).rejects.toThrow(InvalidEventError);
  await expect(scoring.settle(bet({ currency: 'constructor' }))).rejects.toThrow(InvalidEventError);
});

test('duplicates and rollbacks at the same time keep the total right', async () => {
  const bets = Array.from({ length: 150 }, (_, i) => bet({ playerId: `p${i % 50}`, stake: '3' }));
  await Promise.all(bets.flatMap((b, i) => [scoring.settle(b), ...(i % 3 ? [] : [scoring.rollback(b.betId)]), scoring.settle(b)]));
  const wrong = await db.query(`
    select s.player_id from player_scores s
    left join (select player_id, sum(points) as points from bets where status = 'settled' group by 1) b using (player_id)
    where s.points <> coalesce(b.points, 0)`);
  expect(wrong).toEqual([]);
  expect(await db.query(`select sum(points)::int as total from player_scores`)).toEqual([{ total: 300 }]);
  expect(await db.query(`select sum(points)::int as total, count(*)::int as events from bet_history`)).toEqual([{ total: 300, events: 350 }]);
});

test('a rollback waits for a bet that another copy is saving, then takes its points back', async () => {
  const { Client } = await import('pg');
  const other = new Client({ connectionString: process.env.DATABASE_URL });
  await other.connect();
  await other.query('begin');
  await other.query(`insert into bets (bet_id, status, player_id, points) values ('slow', 'settled', 'anna', 10)`);
  await other.query(`insert into player_scores values ('anna', 10)`);
  const rollback = scoring.rollback('slow');
  await new Promise((r) => setTimeout(r, 300));
  await other.query('commit');
  await other.end();
  expect(await rollback).toBe(true);
  expect(await points()).toBe('0');
});
