import { DemoModule } from '../src/demo/demo.module';
import { bet, board, startApp, until } from './setup';

test('the demo page: send events, see the state, clear the data', async () => {
  const ctx = await startApp({}, DemoModule);
  try {
    const url = await ctx.app.getUrl();
    const post = (path: string, body: unknown) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const state = async () => (await fetch(`${url}/demo/state`)).json() as Promise<any>;

    expect(await (await fetch(url)).text()).toContain('<!doctype html>');
    expect((await post('/demo/events', { events: [] })).status).toBe(400);
    expect((await post('/demo/events', { events: [{ type: 'bet.settled', body: bet() }, { type: 'bet.settled', body: '{broken' }] })).status).toBe(202);
    await until(async () => (await board(url, 'anna')).body.player.points === 10 && (await state()).deadLetters === 1);
    expect(await state()).toMatchObject({ bets: 1, scorePoints: 10, betPoints: 10 });

    expect((await post('/demo/reset', {})).status).toBe(204);
    expect(await state()).toMatchObject({ bets: 0, deadLetters: 0, recent: [] });
  } finally {
    await ctx.stop();
  }
});

test('without the demo module there is no page and nobody can send events', async () => {
  const ctx = await startApp();
  try {
    const url = await ctx.app.getUrl();
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(`${url}/demo/reset`, { method: 'POST' })).status).toBe(404);
  } finally {
    await ctx.stop();
  }
});
