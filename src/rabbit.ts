import type { Channel } from 'amqplib';

export const EXCHANGE = 'bets';
export const QUEUE = 'tournament.bets';
export const DLX = 'tournament.bets.dlx';
export const DLQ = 'tournament.bets.dlq';

/** The exchanges and queues. Used by the service, the producer and the tests, so they always agree. */
export async function declareTopology(ch: Channel) {
  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  await ch.assertExchange(DLX, 'fanout', { durable: true });
  await ch.assertQueue(DLQ, { durable: true });
  await ch.bindQueue(DLQ, DLX, '');
  await ch.assertQueue(QUEUE, { durable: true, deadLetterExchange: DLX });
  await ch.bindQueue(QUEUE, EXCHANGE, 'bet.*');
}
