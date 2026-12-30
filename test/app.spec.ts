import { type ChannelModel, type ConfirmChannel, connect } from 'amqplib';
import { Database } from '../src/database';
import { declareTopology, DLQ, DLX, EXCHANGE, QUEUE } from '../src/rabbit';
import { bet, board as getBoard, run, startApp, until } from './setup';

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
const board = async (playerId?: string) => getBoard(await ctx.app.getUrl(), playerId);

test('empty tournament; the header is required', async () => {
  expect(await board('anna')).toEqual({ status: 200, body: { top: [], player: { playerId: 'anna', points: 0, position: null } } });
  expect((await board()).status).toBe(400);
});

test('a player whose only bet was rolled back is not in the leaderboard', async () => {
  const b = bet();
  send('bet.settled', b);
  await until(async () => (await board('anna')).body.player.points === 10);
  send('bet.rollback', { betId: b.betId });
  await until(async () => (await board('anna')).body.player.points === 0);
  expect((await board('anna')).body).toEqual({ top: [], player: { playerId: 'anna', points: 0, position: null } });
});

test('from the queue to the leaderboard: top 100, equal points, a player below the top', async () => {
  // p1 has 1 point ... p120 has 120; "tie" has 120 too.
  for (let i = 1; i <= 120; i++) send('bet.settled', bet({ playerId: `p${i}`, stake: String(i), winAmount: '1000' }));
  send('bet.settled', bet({ playerId: 'tie', stake: '120', winAmount: '1000' }));
  await until(async () => (await ctx.app.get(Database).query('select 1 from player_scores where points > 0')).length === 121);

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

test('a player id that is not in Latin letters', async () => {
  send('bet.settled', bet({ playerId: 'Анна' }));
  await until(async () => (await ctx.app.get(Database).query(`select 1 from bets where player_id = 'Анна'`)).length === 1);
  expect((await board('Анна')).body.player).toMatchObject({ playerId: 'Анна', points: 10 });
});

test('a bad message goes to the dead letter queue and does not stop the others', async () => {
  send('bet.settled', '{broken');
  send('bet.settled', bet({ currency: 'XXX' }));
  send('bet.settled', bet({ stake: '1e30', winAmount: '1e31' }));
  send('bet.settled', bet({ playerId: 'null byte \0' }));
  send('bet.settled', bet({ playerId: 'after' }));
  await until(async () => (await board('after')).body.player.points === 10);
  await until(async () => (await ch.checkQueue(DLQ)).messageCount === 4);
  expect(await ctx.app.get(Database).query(`select 1 from bet_history where result = 'rejected' and reason <> ''`)).toHaveLength(4);
});

test('while the database is down events wait, then they are counted', async () => {
  await ctx.admin.query(`alter database ${ctx.name} allow_connections false`);
  await ctx.admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [ctx.name]);
  send('bet.settled', bet({ playerId: 'patient' }));
  await new Promise((r) => setTimeout(r, 1500));
  await ctx.admin.query(`alter database ${ctx.name} allow_connections true`);
  await until(async () => (await board('patient')).body.player?.points === 10);
  expect((await ch.checkQueue(DLQ)).messageCount).toBe(4);
});

test('dlq:replay sends events back to work and keeps a message that has no event type', async () => {
  await ch.purgeQueue(DLQ);
  ch.publish(DLX, 'bet.settled', Buffer.from(JSON.stringify(bet({ playerId: 'replayed' }))));
  ch.publish(DLX, QUEUE, Buffer.from('put straight into the queue by hand'));
  await until(async () => (await ch.checkQueue(DLQ)).messageCount === 2);
  expect(await run('scripts/replay-dlq.ts').exit).toBe(0);
  await until(async () => (await board('replayed')).body.player.points === 10);
  await until(async () => (await ch.checkQueue(DLQ)).messageCount === 1);
});

test('the queue was deleted by hand: the service creates it again and keeps reading', async () => {
  await ch.deleteQueue(QUEUE);
  await until(async () => ((await ch.assertQueue(QUEUE, { durable: true, deadLetterExchange: DLX })).consumerCount) === 1);
  await declareTopology(ch);
  send('bet.settled', bet({ playerId: 'after-delete' }));
  await until(async () => (await board('after-delete')).body.player.points === 10);
});
