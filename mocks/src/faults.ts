import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import { sendProblem } from './problem.js';

export const FAULT_TARGETS = ['places', 'tickets', 'reviews'] as const;
export type FaultTarget = (typeof FAULT_TARGETS)[number];

export type FaultState = { mode: 'ok' } | { mode: 'fail' } | { mode: 'slow'; delayMs: number };

const DEFAULT_DELAY_MS = 5_000;
const PROBLEM_BASE = 'https://mocks/problems';

const faultBody = z.object({
  mode: z.enum(['ok', 'fail', 'slow']),
  delayMs: z.number().int().nonnegative().optional(),
});

/** Per-target fault mode, switched at runtime to demo the event service's circuit breakers. */
export class Faults {
  private readonly states = new Map<FaultTarget, FaultState>(
    FAULT_TARGETS.map((t) => [t, { mode: 'ok' }]),
  );

  isTarget(name: string): name is FaultTarget {
    return (FAULT_TARGETS as readonly string[]).includes(name);
  }

  set(target: FaultTarget, mode: 'ok' | 'fail' | 'slow', delayMs?: number): FaultState {
    const state: FaultState =
      mode === 'slow' ? { mode, delayMs: delayMs ?? DEFAULT_DELAY_MS } : { mode };
    this.states.set(target, state);
    return state;
  }

  snapshot(): Record<FaultTarget, FaultState> {
    return Object.fromEntries(this.states) as Record<FaultTarget, FaultState>;
  }

  /** Middleware to mount in front of one group's router. */
  middleware(target: FaultTarget): RequestHandler {
    return (_req: Request, res: Response, next: NextFunction) => {
      const state = this.states.get(target) ?? { mode: 'ok' };
      if (state.mode === 'fail') {
        sendProblem(
          res,
          503,
          PROBLEM_BASE,
          'injected-failure',
          'Injected failure',
          `${target} is set to fail`,
        );
      } else if (state.mode === 'slow') {
        setTimeout(next, state.delayMs);
      } else {
        next();
      }
    };
  }

  /** `GET /__mock/faults` and `PUT /__mock/faults/:target`, mounted at the root. */
  router(): Router {
    const router = Router();
    router.get('/__mock/faults', (_req, res) => {
      res.json(this.snapshot());
    });
    router.put('/__mock/faults/:target', (req, res) => {
      const target = String(req.params.target);
      if (!this.isTarget(target)) {
        sendProblem(res, 404, PROBLEM_BASE, 'unknown-target', 'Unknown target', target);
        return;
      }
      const parsed = faultBody.safeParse(req.body);
      if (!parsed.success) {
        sendProblem(res, 400, PROBLEM_BASE, 'invalid-body', 'Invalid body', parsed.error.message);
        return;
      }
      res.json(this.set(target, parsed.data.mode, parsed.data.delayMs));
    });
    return router;
  }
}
