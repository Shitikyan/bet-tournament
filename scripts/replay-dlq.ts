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
  // RabbitMQ gives a message back before the confirm when no queue wants it.
  let returned = false;
  ch.on('return', () => (returned = true));
  let sent = 0;
  let left = 0;
  while (sent + left < messageCount) {
    const msg = await ch.get(DLQ);
    if (!msg) break;
    ch.publish(EXCHANGE, msg.fields.routingKey, msg.content, { mandatory: true, persistent: true, contentType: 'application/json' });
    await ch.waitForConfirms();
    if (returned) left++; // Without ack it goes back to the dead letter queue when the channel closes.
    else {
      ch.ack(msg);
      sent++;
    }
    returned = false;
  }
  await ch.close();
  await connection.close();
  console.log(`Sent back ${sent} messages.`);
  if (left) console.log(`Left in ${DLQ}: ${left} with a routing key that is not an event type.`);
}
void main();
