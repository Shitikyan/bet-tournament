import { DemoModule } from '../src/demo/demo.module';
import { bet, board, startApp, until } from './setup';

test('the demo page: send events, see the state and the ledger', async () => {
  const ctx = await startApp({}, DemoModule);
  try {
    const url = await ctx.app.getUrl();
    const post = (path: string, body: unknown) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const state = async () => (await fetch(`${url}/demo/state`)).json() as Promise<any>;

    expect(await (await fetch(url)).text()).toContain('<!doctype html>');
    expect((await post('/demo/events', { events: [] })).status).toBe(400);
    expect((await post('/demo/events', { events: [{ type: 'bet.settled', body: bet() }, { type: 'bet.settled', body: '{broken' }] })).status).toBe(202);
    await until(async () => (await board(url, 'anna')).body.player.points === 10 && (await state()).deadLetters === 1);
    expect(await state()).toMatchObject({ bets: 1, events: 2, rejected: 1, scorePoints: 10, ledgerPoints: 10 });

    const history = async (query: string) => (await fetch(`${url}/demo/history?${query}`)).json() as Promise<any>;
    expect(await history('kind=rejected')).toMatchObject([{ payload: '{broken', reason: 'body is not JSON' }]);
    const [settled] = await history('kind=settled&search=anna');
    expect(settled).toMatchObject({ playerId: 'anna', result: 'applied', points: 10, usd: '10' });
    expect(await history(`kind=settled&before=${settled.id}`)).toEqual([]);
    const late = bet({ playerId: 'late' });
    await post('/demo/events', { events: [{ type: 'bet.rollback', body: { betId: late.betId } }] });
    await until(async () => (await state()).events === 3);
    await post('/demo/events', { events: [{ type: 'bet.settled', body: late }] });
    await until(async () => (await state()).events === 4);
    expect(await history('search=late')).toMatchObject([{ type: 'bet.settled', result: 'ignored' }, { type: 'bet.rollback', result: 'applied' }]);
    expect(await history('search=nobody')).toEqual([]);
    expect((await fetch(`${url}/demo/history?before=x`)).status).toBe(400);
  } finally {
    await ctx.stop();
  }
});

test('without the demo module there is no page and nobody can send events', async () => {
  const ctx = await startApp();
  try {
    const url = await ctx.app.getUrl();
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(`${url}/demo/history`)).status).toBe(404);
  } finally {
    await ctx.stop();
  }
});
