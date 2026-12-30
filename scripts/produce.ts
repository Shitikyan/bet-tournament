/**
 * Test producer.
 *   npm run produce                              a small fixed scenario, with the result to expect
 *   npm run produce -- --players 500 --bets 20000   random load: about 10% duplicates and 5% rollbacks
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { connect } from 'amqplib';
import { loadConfig } from '../src/config';
import { ROLLBACK, SETTLED } from '../src/events';
import { declareTopology, EXCHANGE } from '../src/rabbit';

const { values } = parseArgs({ options: { players: { type: 'string', default: '200' }, bets: { type: 'string' } } });
const run = randomUUID().slice(0, 8);
type Message = [type: string, body: object];

const settled = (betId: string, playerId: string, currency: string, stake: string, winAmount: string): Message => [
  SETTLED,
  { betId: `${run}-${betId}`, playerId: `${run}-${playerId}`, currency, stake, winAmount, settledAt: new Date().toISOString() },
];
const rollback = (betId: string): Message => [ROLLBACK, { betId: `${run}-${betId}` }];

function scenario(): Message[] {
  const duplicate = settled('b1', 'anna', 'USD', '100', '250');
  return [
    duplicate, duplicate,                               // anna +100, once
    settled('b2', 'anna', 'EUR', '10.50', '21'),        // anna +11 (11.55 USD)
    settled('b3', 'boris', 'USD', '500', '0'),          // lost: 0
    settled('b4', 'boris', 'RUB', '4000', '9000'),      // boris +50
    settled('b5', 'boris', 'USD', '70', '140'),         // boris +70 ...
    rollback('b5'), rollback('b5'),                     // ... and -70, once
    rollback('b6'),                                     // the rollback comes first ...
    settled('b6', 'carl', 'USD', '900', '1800'),        // ... so carl gets 0
    settled('b7', 'dina', 'USD', '50', '50'),           // stake returned, not a win: 0
    settled('b8', 'dina', 'XXX', '10', '20'),           // no rate: dead letter queue
  ];
}

function load(players: number, bets: number): Message[] {
  const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;
  return Array.from({ length: bets }, (_, i) => {
    const stake = (Math.random() * 100).toFixed(2);
    const bet = settled(`b${i}`, `p${Math.floor(Math.random() * players)}`, pick(['USD', 'EUR', 'GBP']), stake, Math.random() < 0.5 ? '0' : String(Number(stake) * 2));
    const chance = Math.random();
    return chance < 0.1 ? [bet, bet] : chance < 0.15 ? [bet, rollback(`b${i}`)] : [bet];
  }).flat();
}

async function main() {
  const connection = await connect(loadConfig().rabbitUrl);
  const ch = await connection.createConfirmChannel();
  await declareTopology(ch);
  const messages = values.bets ? load(Number(values.players), Number(values.bets)) : scenario();
  for (const [type, body] of messages) ch.publish(EXCHANGE, type, Buffer.from(JSON.stringify(body)), { persistent: true, contentType: 'application/json' });
  await ch.waitForConfirms();
  await connection.close();
  console.log(`Sent ${messages.length} events.`);
  if (!values.bets) {
    console.log(`Expected: ${run}-anna 111, ${run}-boris 50; carl and dina have no points; 1 message in the dead letter queue.`);
    console.log(`Check:    curl -H 'X-Player-Id: ${run}-boris' http://localhost:3000/leaderboard`);
  }
}
void main();
