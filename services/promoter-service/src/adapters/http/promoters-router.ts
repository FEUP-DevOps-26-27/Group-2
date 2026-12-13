import { Router } from 'express';
import { z } from 'zod';

import type { RegisterPromoter } from '../../application/commands/register-promoter.js';
import type { UpdatePromoterProfile } from '../../application/commands/update-promoter-profile.js';
import type { GetPromoterProfile } from '../../application/queries/get-promoter-profile.js';
import type { GetTaxId } from '../../application/queries/get-tax-id.js';

import { identity, requireCaller, requireUser } from './auth.js';
import { input, validate } from './validate.js';

export interface PromotersRouterDeps {
  registerPromoter: RegisterPromoter;
  updatePromoterProfile: UpdatePromoterProfile;
  getPromoterProfile: GetPromoterProfile;
  getTaxId: GetTaxId;
}

const promoterIdParamsSchema = z.object({
  promoterId: z.string().trim().min(1),
});

type PromoterIdParams = z.infer<typeof promoterIdParamsSchema>;

const profileBodySchema = z.object({
  taxId: z.string(),
  contactEmail: z.string(),
});

type ProfileBody = z.infer<typeof profileBodySchema>;

export function createPromotersRouter(deps: PromotersRouterDeps): Router {
  const router = Router();
  const { registerPromoter, updatePromoterProfile, getPromoterProfile, getTaxId } = deps;

  router.post('/', requireUser, validate({ body: profileBodySchema }), async (_req, res, next) => {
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
  });

  router.put('/me', requireUser, validate({ body: profileBodySchema }), async (_req, res, next) => {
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
  });

  // Any user, or a calling service on the internal listener (the event service's createEvent check).
  router.get(
    '/:promoterId',
    requireCaller,
    validate({ params: promoterIdParamsSchema }),
    async (_req, res, next) => {
      try {
        const { promoterId } = input<unknown, PromoterIdParams>(res).params;
        const result = await getPromoterProfile.execute({ promoterId });
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:promoterId/tax-id',
    requireUser,
    validate({ params: promoterIdParamsSchema }),
    async (_req, res, next) => {
      try {
        const callerId = identity(res).userId!;
        const { promoterId } = input<unknown, PromoterIdParams>(res).params;
        const result = await getTaxId.execute({ callerId, promoterId });
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
