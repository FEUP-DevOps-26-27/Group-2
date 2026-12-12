import { createMockApp, DEFAULT_JWT_ISSUER } from './app.js';
import { AmqpCancellationPublisher } from './booking-cancelled-publisher.js';

const port = Number(process.env.PORT ?? 4000);
const brokerUrl = process.env.MOCK_BROKER_URL;
const cancellations = brokerUrl ? new AmqpCancellationPublisher(brokerUrl) : undefined;
createMockApp({
  cancellations,
  jwtIssuer: process.env.MOCK_JWT_ISSUER ?? DEFAULT_JWT_ISSUER,
}).listen(port, () => {
  console.log(`mocks listening on :${port} (/places, /tickets, /reviews, /users, /__mock/faults)`);
});
