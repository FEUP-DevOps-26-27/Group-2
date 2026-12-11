import { Router } from 'express';
import { z } from 'zod';
import type { RegisterPromoter } from '../../application/commands/register-promoter.js';
import type { UpdatePromoterProfile } from '../../application/commands/update-promoter-profile.js';
import { identity, requireUser } from './auth.js';
import { input, validate } from './validate.js';

export interface PromotersRouterDeps {
  registerPromoter: RegisterPromoter;
  updatePromoterProfile: UpdatePromoterProfile;
}

const profileBodySchema = z.object({
  taxId: z.string(),
  contactEmail: z.string(),
});

type ProfileBody = z.infer<typeof profileBodySchema>;

export function createPromotersRouter(deps: PromotersRouterDeps): Router {
  const router = Router();
  const { registerPromoter, updatePromoterProfile } = deps;

  router.post(
    '/',
    requireUser,
    validate({ body: profileBodySchema }),
    async (_req, res, next) => {
      try {
        const userId = identity(res).userId!;
        const { taxId, contactEmail } = input<ProfileBody>(res).body;

        const result = await registerPromoter.execute({
          userId,
          taxId,
          contactEmail,
        });

        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/me',
    requireUser,
    validate({ body: profileBodySchema }),
    async (_req, res, next) => {
      try {
        const userId = identity(res).userId!;
        const { taxId, contactEmail } = input<ProfileBody>(res).body;

        const result = await updatePromoterProfile.execute({
          userId,
          taxId,
          contactEmail,
        });

        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
