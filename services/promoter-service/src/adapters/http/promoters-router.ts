import { Router, type Request } from 'express';
import type { RegisterPromoter } from '../../application/commands/register-promoter.js';
import type { UpdatePromoterProfile } from '../../application/commands/update-promoter-profile.js';
import { HttpProblem } from './problem.js';

export interface PromotersRouterDeps {
  registerPromoter: RegisterPromoter;
  updatePromoterProfile: UpdatePromoterProfile;
}

function requireUserId(req: Request): string {
  const userId = req.header('x-user-id')?.trim();
  if (!userId) {
    throw new HttpProblem({
      status: 401,
      title: 'Unauthorized',
      detail: 'Missing X-User-Id header',
    });
  }
  return userId;
}

function parseProfileBody(req: Request): { taxId: string; contactEmail: string } {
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

  return { taxId, contactEmail };
}

export function createPromotersRouter(deps: PromotersRouterDeps): Router {
  const router = Router();
  const { registerPromoter, updatePromoterProfile } = deps;

  router.post('/', async (req, res, next) => {
    try {
      const userId = requireUserId(req);
      const { taxId, contactEmail } = parseProfileBody(req);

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

  router.put('/me', async (req, res, next) => {
    try {
      const userId = requireUserId(req);
      const { taxId, contactEmail } = parseProfileBody(req);

      const result = await updatePromoterProfile.execute({
        userId,
        taxId,
        contactEmail,
      });

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
