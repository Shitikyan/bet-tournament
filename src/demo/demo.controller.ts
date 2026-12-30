import { resolve } from 'node:path';
import { Body, Controller, Get, HttpCode, HttpException, Inject, OnModuleDestroy, OnModuleInit, Post, Res } from '@nestjs/common';
import { type AmqpConnectionManager, type ChannelWrapper, connect } from 'amqp-connection-manager';
import type { ConfirmChannel } from 'amqplib';
import type { Response } from 'express';
import { z } from 'zod';
import { CONFIG, type Config } from '../config';
import { Database } from '../database';
import { declareTopology, DLQ, EXCHANGE, QUEUE } from '../rabbit';

/** The body is not checked on purpose: the page also shows what happens to a broken event. */
const Events = z.array(z.object({ type: z.enum(['bet.settled', 'bet.rollback']), body: z.unknown() })).min(1).max(300);
/** The page is public, so the demo data must not grow forever. */
const MAX_EVENTS = 20_000;

@Controller()
export class DemoController implements OnModuleInit, OnModuleDestroy {
  private connection!: AmqpConnectionManager;
  private channel!: ChannelWrapper;
  private sent = 0;

  constructor(
    private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  onModuleInit() {
    this.connection = connect([this.config.rabbitUrl], { reconnectTimeInSeconds: 1 });
    this.channel = this.connection.createChannel({ setup: (ch: ConfirmChannel) => declareTopology(ch), publishTimeout: 5000 });
    this.channel.on('error', () => {}); // The consumer already logs connection problems.
  }

  async onModuleDestroy() {
    await this.connection.close();
  }

  @Get()
  page(@Res() res: Response) {
    res.sendFile(resolve('public/index.html'));
  }

  @Post('demo/events')
  @HttpCode(202)
  async send(@Body('events') body: unknown) {
    const events = Events.safeParse(body);
    if (!events.success) throw new HttpException('From 1 to 300 events are expected', 400);
    if (this.sent + events.data.length > MAX_EVENTS) throw new HttpException('The demo is full: clear the data first', 429);
    this.sent += events.data.length;
    await Promise.all(events.data.map((e) => this.channel.publish(EXCHANGE, e.type, Buffer.from(typeof e.body === 'string' ? e.body : JSON.stringify(e.body ?? null)), { persistent: true })));
    return { sent: events.data.length };
  }

  @Get('demo/state')
  async state() {
    const [[totals], recent, deadLetters] = await Promise.all([
      // Both sums must always be equal: the saved totals and the points of all active bets.
      this.db.query(`select
        (select count(*)::int from bets) as bets,
        (select count(*)::int from bets where status = 'rolled_back') as "rolledBack",
        (select count(*)::int from player_scores where points > 0) as players,
        (select coalesce(sum(points), 0)::float8 from player_scores) as "scorePoints",
        (select coalesce(sum(points), 0)::float8 from bets where status = 'settled') as "betPoints"`),
      this.db.query(`select bet_id as "betId", status, player_id as "playerId", currency, stake::text, win_amount::text as "winAmount", points::float8 as points
        from bets order by received_at desc, bet_id limit 12`),
      this.channel.checkQueue(DLQ).then((q) => q.messageCount),
    ]);
    return { ...totals, recent, deadLetters, rates: this.config.rates };
  }

  @Post('demo/reset')
  @HttpCode(204)
  async reset() {
    await Promise.all([this.channel.purgeQueue(QUEUE), this.channel.purgeQueue(DLQ)]);
    await this.db.query('truncate bets, player_scores');
    this.sent = 0;
  }
}
