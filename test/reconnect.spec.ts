import { connect as connectSocket, createServer, type AddressInfo } from 'node:net';
import { connect } from 'amqplib';
import { declareTopology, DLQ, QUEUE } from '../src/rabbit';
import { run, startApp, until } from './setup';

test('RabbitMQ disconnects while the service is still creating its queues: it connects again', async () => {
  const ctx = await startApp();
  const rabbit = await connect(ctx.rabbitUrl);
  const ch = await rabbit.createChannel();
  await declareTopology(ch);

  // A proxy that cuts the first connection right when RabbitMQ answers about the dead letter queue.
  let cuts = 0;
  const broker = new URL(ctx.rabbitUrl);
  const proxy = createServer((client) => {
    const server = connectSocket(Number(broker.port), broker.hostname);
    for (const [a, b] of [[client, server], [server, client]] as const) a.on('error', () => {}).on('close', () => b.destroy());
    client.pipe(server);
    server.on('data', (data) => {
      if (cuts === 0 && data.includes(DLQ)) {
        cuts++;
        client.destroy();
      } else client.write(data);
    });
  });
  await new Promise<void>((r) => proxy.listen(0, r));
  const viaProxy = new URL(ctx.rabbitUrl);
  viaProxy.hostname = 'localhost';
  viaProxy.port = String((proxy.address() as AddressInfo).port);

  const second = run('src/main.ts', { PORT: '0', RABBITMQ_URL: viaProxy.href });
  try {
    await until(async () => second.child.exitCode !== null || (await ch.checkQueue(QUEUE)).consumerCount === 2);
    expect(cuts).toBe(1);
    expect(second.child.exitCode).toBeNull();
  } finally {
    second.child.kill();
    await second.exit;
    proxy.close();
    await rabbit.close();
    await ctx.stop();
  }
}, 20_000);
