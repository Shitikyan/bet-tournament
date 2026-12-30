import { InvalidEventError, parseEvent } from '../src/events';
import { bet } from './setup';

const parse = (type: string, body: unknown) => parseEvent(type, Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));

test('reads both events; amounts may be numbers or strings', () => {
  expect(parse('bet.settled', { ...bet(), stake: 10.1, winAmount: '20.20', currency: 'usd' })).toMatchObject({ bet: { stake: '10.1', winAmount: '20.20', currency: 'USD' } });
  expect(parse('bet.settled', { ...bet(), stake: 1e-7 })).toMatchObject({ bet: { stake: '1e-7' } });
  expect(parse('bet.rollback', { betId: 'b1', reason: 'extra fields are fine' })).toEqual({ type: 'bet.rollback', betId: 'b1' });
});

test.each([
  ['not JSON', 'bet.settled', '{'],
  ['unknown type', 'bet.placed', bet()],
  ['negative stake', 'bet.settled', bet({ stake: '-5' })],
  ['text as an amount', 'bet.settled', bet({ winAmount: 'NaN' })],
  ['no player', 'bet.settled', { ...bet(), playerId: undefined }],
  ['date without a time zone', 'bet.settled', bet({ settledAt: '2026-06-15T12:00:00' })],
  ['rollback without a bet', 'bet.rollback', {}],
])('rejects: %s', (_, type, body) => {
  expect(() => parse(type, body)).toThrow(InvalidEventError);
});
