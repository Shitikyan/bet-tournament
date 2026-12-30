import { type ChannelModel, type ConfirmChannel, connect } from 'amqplib';
import { Database } from '../src/database';
import { declareTopology, DLQ, EXCHANGE, QUEUE } from '../src/rabbit';
import { bet, startApp } from './setup';

let ctx: Awaited<ReturnType<typeof startApp>>;
let rabbit: ChannelModel;
let ch: ConfirmChannel;

beforeAll(async () => {
  ctx = await startApp();
  rabbit = await connect(ctx.rabbitUrl);
  ch = await rabbit.createConfirmChannel();
  await declareTopology(ch);
  await until(async () => (await ch.checkQueue(QUEUE)).consumerCount === 1);
});
afterAll(async () => {
  await rabbit?.close();
  await ctx?.stop();
});

const send = (type: string, body: unknown) => ch.publish(EXCHANGE, type, Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
const board = async (playerId?: string) => {
  const r = await fetch(`${await ctx.app.getUrl()}/leaderboard`, { headers: playerId ? { 'x-player-id': playerId } : {} });
  return { status: r.status, body: await r.json() };
};
async function until(ok: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('waited too long');
}

test('empty tournament; the header is required', async () => {
  expect(await board('anna')).toEqual({ status: 200, body: { top: [], player: { playerId: 'anna', points: 0, position: null } } });
  expect((await board()).status).toBe(400);
});

test('from the queue to the leaderboard: top 100, equal points, a player below the top', async () => {
  // p1 has 1 point ... p120 has 120; "tie" has 120 too.
  for (let i = 1; i <= 120; i++) send('bet.settled', bet({ playerId: `p${i}`, stake: String(i), winAmount: '1000' }));
  send('bet.settled', bet({ playerId: 'tie', stake: '120', winAmount: '1000' }));
  await until(async () => (await ctx.app.get(Database).query('select 1 from bets')).length === 121);

  const { body } = await board('p5');
  expect(body.top).toHaveLength(100);
  expect(body.top.slice(0, 3)).toEqual([
    { position: 1, playerId: 'p120', points: 120 },
    { position: 1, playerId: 'tie', points: 120 },
    { position: 3, playerId: 'p119', points: 119 },
  ]);
  expect(body.player).toEqual({ playerId: 'p5', points: 5, position: 117 });
  expect((await board('tie')).body.player.position).toBe(1);
});

test('a bad message goes to the dead letter queue and does not stop the others', async () => {
  send('bet.settled', '{broken');
  send('bet.settled', bet({ currency: 'XXX' }));
  send('bet.settled', bet({ stake: '1e30', winAmount: '1e31' }));
  send('bet.settled', bet({ playerId: 'after' }));
  await until(async () => (await board('after')).body.player.points === 10);
  await until(async () => (await ch.checkQueue(DLQ)).messageCount === 3);
});

test('while the database is down events wait, then they are counted', async () => {
  await ctx.admin.query(`alter database ${ctx.name} allow_connections false`);
  await ctx.admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [ctx.name]);
  send('bet.settled', bet({ playerId: 'patient' }));
  await new Promise((r) => setTimeout(r, 1500));
  await ctx.admin.query(`alter database ${ctx.name} allow_connections true`);
  await until(async () => (await board('patient')).body.player?.points === 10);
  expect((await ch.checkQueue(DLQ)).messageCount).toBe(3);
});
