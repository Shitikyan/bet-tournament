import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { AppModule } from '../src/app.module';
import type { BetSettled } from '../src/events';

const { DATABASE_URL = 'postgres://tournament:tournament@localhost:54330/tournament', RABBITMQ_URL = 'amqp://guest:guest@localhost:5672', RABBITMQ_API = 'http://localhost:15672' } = process.env;

/** Starts the real service with its own empty database and RabbitMQ vhost, so tests never touch your data. */
export async function startApp(env: Record<string, string> = {}) {
  const name = `test_${randomUUID().slice(0, 8)}`;
  const admin = new Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await vhost('PUT', name);

  const db = new URL(DATABASE_URL);
  db.pathname = `/${name}`;
  Object.assign(process.env, { TOURNAMENT_START: '', TOURNAMENT_END: '', ...env, DATABASE_URL: db.href, RABBITMQ_URL: `${RABBITMQ_URL}/${name}` });
  const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useLogger(false);
  await app.listen(0);

  const stop = async () => {
    await app.close();
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
    await vhost('DELETE', name);
  };
  return { app, admin, name, rabbitUrl: `${RABBITMQ_URL}/${name}`, stop };
}

async function vhost(method: 'PUT' | 'DELETE', name: string) {
  const r = await fetch(`${RABBITMQ_API}/api/vhosts/${name}`, { method, headers: { authorization: `Basic ${btoa('guest:guest')}` } });
  if (!r.ok) throw new Error(`vhost ${method}: ${r.status}`);
}

export const bet = (x: Partial<BetSettled> = {}): BetSettled => ({
  betId: randomUUID(), playerId: 'anna', currency: 'USD', stake: '10', winAmount: '20', settledAt: '2026-06-15T12:00:00Z', ...x,
});
