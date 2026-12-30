/** Sends everything from the dead letter queue back to work, for example after a missing rate was added. */
import { connect } from 'amqplib';
import { loadConfig } from '../src/config';
import { declareTopology, DLQ, EXCHANGE } from '../src/rabbit';

async function main() {
  const connection = await connect(loadConfig().rabbitUrl);
  const ch = await connection.createConfirmChannel();
  await declareTopology(ch);
  // Only what is there now: a message that fails again must not go round forever.
  const { messageCount } = await ch.checkQueue(DLQ);
  let sent = 0;
  for (; sent < messageCount; sent++) {
    const msg = await ch.get(DLQ);
    if (!msg) break;
    ch.publish(EXCHANGE, msg.fields.routingKey, msg.content, { persistent: true, contentType: 'application/json' });
    await ch.waitForConfirms();
    ch.ack(msg);
  }
  await ch.close();
  await connection.close();
  console.log(`Sent back ${sent} messages.`);
}
void main();
