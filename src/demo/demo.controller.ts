import { resolve } from 'node:path';
import { Body, Controller, Get, HttpCode, HttpException, Inject, OnModuleDestroy, OnModuleInit, Post, Query, Res } from '@nestjs/common';
import { type AmqpConnectionManager, type ChannelWrapper, connect } from 'amqp-connection-manager';
import type { ConfirmChannel } from 'amqplib';
import type { Response } from 'express';
import { z } from 'zod';
import { CONFIG, type Config } from '../config';
import { Database } from '../database';
import { declareTopology, DLQ, EXCHANGE } from '../rabbit';

/** The body is not checked on purpose: the page also shows what happens to a broken event. */
const Events = z.array(z.object({ type: z.enum(['bet.settled', 'bet.rollback']), body: z.unknown() })).min(1).max(300);
/** The page is public and the ledger is never cleared, so it needs a limit. */
const MAX_EVENTS = 200_000;
const PAGE = 100;

const History = z.object({
  kind: z.enum(['all', 'settled', 'rollback', 'ignored', 'rejected']).default('all'),
  search: z.string().trim().max(128).default(''),
  before: z.coerce.number().int().optional(),
  after: z.coerce.number().int().optional(),
});

@Controller()
export class DemoController implements OnModuleInit, OnModuleDestroy {
  private connection!: AmqpConnectionManager;
  private channel!: ChannelWrapper;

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

  @Get('how')
  how(@Res() res: Response) {
    res.sendFile(resolve('public/how.html'));
  }

  @Post('demo/events')
  @HttpCode(202)
  async send(@Body('events') body: unknown) {
    const events = Events.safeParse(body);
    if (!events.success) throw new HttpException('From 1 to 300 events are expected', 400);
    const [last] = await this.db.query<{ id: number }>('select coalesce(max(id), 0)::float8 as id from bet_history');
    if (last!.id + events.data.length > MAX_EVENTS) throw new HttpException('The demo is full', 429);
    await Promise.all(events.data.map((e) => this.channel.publish(EXCHANGE, e.type, Buffer.from(typeof e.body === 'string' ? e.body : JSON.stringify(e.body ?? null)), { persistent: true })));
    return { sent: events.data.length };
  }

  @Get('demo/state')
  async state() {
    const [[totals], deadLetters] = await Promise.all([
      // Both sums must always be equal: the saved totals and the ledger.
      this.db.query(`select
        (select count(*)::int from bets) as bets,
        (select count(*)::int from bets where status = 'rolled_back') as "rolledBack",
        (select count(*)::int from player_scores where points > 0) as players,
        (select coalesce(sum(points), 0)::float8 from player_scores) as "scorePoints",
        count(*)::int as events, count(*) filter (where result = 'ignored')::int as ignored, count(*) filter (where result = 'rejected')::int as rejected,
        coalesce(sum(points), 0)::float8 as "ledgerPoints" from bet_history`),
      this.channel.checkQueue(DLQ).then((q) => q.messageCount),
    ]);
    return { ...totals, deadLetters, rates: this.config.rates };
  }

  /** The ledger, newest first, by pages of 100. */
  @Get('demo/history')
  async history(@Query() query: unknown) {
    const q = History.safeParse(query);
    if (!q.success) throw new HttpException('Wrong filter', 400);
    const { kind, search, before = null, after = null } = q.data;
    return this.db.query(
      `select h.id::float8 as id, h.received_at as "receivedAt", h.type, h.result, h.bet_id as "betId", coalesce(h.player_id, b.player_id) as "playerId",
         h.points::float8 as points, h.payload, h.reason, b.rate::text as rate, trim_scale(b.stake * b.rate)::text as usd
       from bet_history h left join bets b using (bet_id)
       where ($1 = 'all' or h.result = $1 or (h.result = 'applied' and h.type = 'bet.' || $1))
         -- By bet: a rollback does not name the player, but it belongs to the story too.
         and ($2 = '' or strpos(h.payload, $2) > 0 or h.bet_id in (select bet_id from bet_history where bet_id is not null and strpos(payload, $2) > 0))
         and ($3::bigint is null or h.id < $3) and ($4::bigint is null or h.id > $4)
       order by h.id desc limit ${PAGE}`,
      [kind, search.replaceAll('\0', ''), before, after],
    );
  }
}
