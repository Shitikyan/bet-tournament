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
    this.connection = connect([this.config.rabbitUrl], { reconnectTimeInSeconds: 1 });
    this.connection.on('connectFailed', ({ err }) => this.log.warn(`RabbitMQ is not available: ${err.message}`));
    this.connection.on('disconnect', ({ err }) => this.log.warn(`RabbitMQ disconnected: ${err?.message ?? 'closed by the service'}`));
    const channel = this.connection.createChannel({
      setup: async (ch: ConfirmChannel) => {
        ch.on('error', (err) => this.reconnect(err));
        await declareTopology(ch);
        await ch.prefetch(20);
        // An empty message means that RabbitMQ stopped this consumer, for example because the queue was deleted.
        await ch.consume(QUEUE, (msg) => (msg ? void this.handle(ch, msg) : this.reconnect('the consumer was cancelled')));
        this.log.log(`Listening to ${QUEUE}`);
      },
    });
    channel.on('error', (err) => this.reconnect(err));
  }

  async onModuleDestroy() {
    await this.connection?.close();
  }

  /** The manager repeats the setup only on a new connection, so any problem with the channel closes the old one. */
  private reconnect(reason: unknown) {
    this.log.error(`Cannot read ${QUEUE}: ${reason}`);
    this.connection?.connection?.close().catch(() => {
      // Already closed: the manager is reconnecting.
    });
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
    const type = msg.fields.routingKey;
    try {
      try {
        const event = parseEvent(type, msg.content);
        if (event.type === SETTLED) await this.scoring.settle(event.bet);
        else await this.scoring.rollback(event.betId);
        return 'ack';
      } catch (e) {
        if (!(e instanceof InvalidEventError || isBadData(e))) throw e;
        const payload = msg.content.toString('utf8');
        this.log.error(`To the dead letter queue: ${e.message} (${payload.slice(0, 300)})`);
        await this.scoring.reject(type, payload, e.message);
        return 'dead';
      }
    } catch (e) {
      // For example, the database is down. Wait a little, so the same message does not spin in a loop.
      this.log.error(`Will try again: ${e instanceof Error ? e.message : e}`);
      await sleep(RETRY_MS);
      return 'retry';
    }
  }
}

/** PostgreSQL class 22: the value itself is wrong (such as a number that is too big), so a retry cannot help. */
function isBadData(e: unknown): e is Error {
  return e instanceof Error && 'code' in e && typeof e.code === 'string' && /^22...$/.test(e.code);
}
