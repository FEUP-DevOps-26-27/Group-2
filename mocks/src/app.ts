import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { CancellationPublisher } from './booking-cancelled-publisher.js';
import { Faults } from './faults.js';
import { placesRouter } from './places.js';
import { sendProblem } from './problem.js';
import { reviewsRouter } from './reviews.js';
import { ticketsRouter } from './tickets.js';

/** Builds the mock server with fresh in-memory state, so tests do not share anything. */
export function createMockApp(options: { cancellations?: CancellationPublisher } = {}): Express {
  const app = express();
  const faults = new Faults();
  app.use(express.json());

  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use(faults.router());
  app.use('/places', faults.middleware('places'), placesRouter(options.cancellations));
  app.use('/tickets', faults.middleware('tickets'), ticketsRouter());
  app.use('/reviews', faults.middleware('reviews'), reviewsRouter());

  // Malformed JSON and other body errors become 400 problems; anything else 500.
  app.use((err: { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
    sendProblem(
      res,
      status,
      'https://mocks/problems',
      status === 500 ? 'internal' : 'bad-request',
      'Request failed',
    );
  });
  return app;
}
