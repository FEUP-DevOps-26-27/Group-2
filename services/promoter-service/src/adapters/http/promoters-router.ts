import { Router } from 'express';
import type { RegisterPromoter } from '../../application/commands/register-promoter.js';
import { HttpProblem } from './problem.js';

export interface PromotersRouterDeps {
  registerPromoter: RegisterPromoter;
}

export function createPromotersRouter(deps: PromotersRouterDeps): Router {
  const router = Router();
  const { registerPromoter } = deps;

  router.post('/', async (req, res, next) => {
    try {
      const userId = req.header('x-user-id')?.trim();
      if (!userId) {
        throw new HttpProblem({
          status: 401,
          title: 'Unauthorized',
          detail: 'Missing X-User-Id header',
        });
      }

      const body = req.body as Record<string, unknown> | undefined;
      const taxId = body?.taxId;
      const contactEmail = body?.contactEmail;

      if (typeof taxId !== 'string' || typeof contactEmail !== 'string') {
        throw new HttpProblem({
          status: 400,
          title: 'Bad Request',
          detail: 'taxId and contactEmail must be provided as strings',
        });
      }

      const result = await registerPromoter.execute({
        userId,
        taxId,
        contactEmail,
      });

      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
