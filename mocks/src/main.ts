import { createMockApp } from './app.js';
import { AmqpCancellationPublisher } from './booking-cancelled-publisher.js';

const port = Number(process.env.PORT ?? 4000);
const brokerUrl = process.env.BROKER_URL;
const cancellations = brokerUrl ? new AmqpCancellationPublisher(brokerUrl) : undefined;
createMockApp({ cancellations }).listen(port, () => {
  console.log(`mocks listening on :${port} (/places, /tickets, /reviews, /__mock/faults)`);
});
