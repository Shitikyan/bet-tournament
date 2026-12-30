import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { type AmqpConnectionManager, connect } from 'amqp-connection-manager';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { CONFIG, type Config } from './config';
import { InvalidEventError, parseEvent, SETTLED } from './events';
import { declareTopology, QUEUE } from './rabbit';
import { ScoringService } from './scoring.service';

const RETRY_MS = 1000;

@Injectable()
export class BetsConsumer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(BetsConsumer.name);
  private connection?: AmqpConnectionManager;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly scoring: ScoringService,
  ) {}

  /** The connection manager reconnects by itself and runs this setup again each time. */
  async onApplicationBootstrap() {
    this.connection = connect([this.config.rabbitUrl]);
    this.connection.on('connectFailed', ({ err }) => this.log.warn(`RabbitMQ is not available: ${err.message}`));
    this.connection.on('disconnect', ({ err }) => this.log.warn(`RabbitMQ disconnected: ${err?.message}`));
    this.connection.createChannel({
      setup: async (ch: ConfirmChannel) => {
        await declareTopology(ch);
        await ch.prefetch(20);
        await ch.consume(QUEUE, (msg) => msg && void this.handle(ch, msg));
        this.log.log(`Listening to ${QUEUE}`);
      },
    });
  }

  async onModuleDestroy() {
    await this.connection?.close();
  }

  private async handle(ch: ConfirmChannel, msg: ConsumeMessage) {
    const answer = await this.process(msg);
    try {
      if (answer === 'ack') ch.ack(msg);
      else ch.nack(msg, false, answer === 'retry');
    } catch {
      // The channel closed meanwhile. RabbitMQ delivers the message again and the repeat changes nothing.
    }
  }

  private async process(msg: ConsumeMessage): Promise<'ack' | 'retry' | 'dead'> {
    try {
      const event = parseEvent(msg.fields.routingKey, msg.content);
      if (event.type === SETTLED) await this.scoring.settle(event.bet);
      else await this.scoring.rollback(event.betId);
      return 'ack';
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (e instanceof InvalidEventError || isBadData(e)) {
        this.log.error(`To the dead letter queue: ${reason} (${msg.content.toString('utf8').slice(0, 300)})`);
        return 'dead';
      }
      // For example, the database is down. Wait a little, so the same message does not spin in a loop.
      this.log.error(`Will try again: ${reason}`);
      await sleep(RETRY_MS);
      return 'retry';
    }
  }
}

/** PostgreSQL class 22: the value itself is wrong (such as a number that is too big), so a retry cannot help. */
function isBadData(e: unknown): boolean {
  return typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' && /^22...$/.test(e.code);
}
