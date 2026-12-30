import 'reflect-metadata';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { get } from 'node:http';
import type { Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { AppModule } from '../src/app.module';
import type { BetSettled } from '../src/events';

const { DATABASE_URL = 'postgres://tournament:tournament@localhost:15432/tournament', RABBITMQ_URL = 'amqp://guest:guest@localhost:5672', RABBITMQ_API = 'http://localhost:15672' } = process.env;

/** Starts the real service with its own empty database and RabbitMQ vhost, so tests never touch your data. */
export async function startApp(env: Record<string, string> = {}, module: Type = AppModule) {
  const name = `test_${randomUUID().slice(0, 8)}`;
  const admin = new Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await vhost('PUT', name);

  const db = new URL(DATABASE_URL);
  db.pathname = `/${name}`;
  Object.assign(process.env, { TOURNAMENT_START: '', TOURNAMENT_END: '', ...env, DATABASE_URL: db.href, RABBITMQ_URL: `${RABBITMQ_URL}/${name}` });
  const app = (await Test.createTestingModule({ imports: [module] }).compile()).createNestApplication();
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

/** Runs a script from the project as a separate process, with the settings of the last startApp. */
export function run(script: string, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', script], { env: { ...process.env, ...env }, stdio: 'ignore' });
  const exit = new Promise<number | null>((r) => child.on('exit', r));
  return { child, exit };
}

export async function until(ok: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('waited too long');
}

/** GET /leaderboard. The header is sent as raw UTF-8 bytes, like curl does; fetch cannot do that. */
export async function board(url: string, playerId?: string) {
  const headers = playerId === undefined ? {} : { 'x-player-id': Buffer.from(playerId).toString('latin1') };
  return new Promise<{ status?: number; body: any }>((resolve, reject) => {
    get(`${url}/leaderboard`, { headers }, async (r) => {
      let text = '';
      for await (const part of r.setEncoding('utf8')) text += part;
      resolve({ status: r.statusCode, body: JSON.parse(text) });
    }).on('error', reject);
  });
}

async function vhost(method: 'PUT' | 'DELETE', name: string) {
  const r = await fetch(`${RABBITMQ_API}/api/vhosts/${name}`, { method, headers: { authorization: `Basic ${btoa('guest:guest')}` } });
  if (!r.ok) throw new Error(`vhost ${method}: ${r.status}`);
}

export const bet = (x: Partial<BetSettled> = {}): BetSettled => ({
  betId: randomUUID(), playerId: 'anna', currency: 'USD', stake: '10', winAmount: '20', settledAt: '2026-06-15T12:00:00Z', ...x,
});
