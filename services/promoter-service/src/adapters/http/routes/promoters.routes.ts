import { z } from 'zod';
import type { RegisterPromoter } from '../../../application/commands/register-promoter.js';
import type { UpdatePromoterProfile } from '../../../application/commands/update-promoter-profile.js';
import type { GetPromoterProfile } from '../../../application/queries/get-promoter-profile.js';
import type { GetTaxId } from '../../../application/queries/get-tax-id.js';
import { Caller } from '../../../domain/promoter.js';
import { identity } from '../auth.js';
import { bind, defineRoute, jsonResponse, problemResponse, type BoundRoute } from '../route.js';

const profileBodySchema = z.object({
  taxId: z.string(),
  contactEmail: z.string(),
});

const promoterIdParamsSchema = z.object({
  promoterId: z.string().trim().min(1),
});

const promoterOutputSchema = z.object({
  promoterId: z.string(),
  taxId: z.string(),
  contactEmail: z.string(),
});

export const registerPromoterRoute = defineRoute({
  operationId: 'registerPromoter',
  method: 'post',
  path: '/promoters',
  summary: 'Register the authenticated user as a promoter',
  tags: ['Promoters'],
  auth: 'user',
  request: { body: profileBodySchema },
  responses: {
    201: jsonResponse(z.object({ promoterId: z.string() }), 'Promoter registered'),
    409: problemResponse('The user is already a promoter, or the tax ID is registered'),
  },
});

export const updatePromoterProfileRoute = defineRoute({
  operationId: 'updatePromoterProfile',
  method: 'put',
  path: '/promoters/me',
  summary: 'Update the authenticated promoter profile',
  tags: ['Promoters'],
  auth: 'user',
  request: { body: profileBodySchema },
  responses: {
    200: jsonResponse(promoterOutputSchema, 'Promoter profile updated'),
    403: problemResponse('The user is not a promoter'),
    409: problemResponse('The tax ID is registered by another promoter'),
  },
});

export const getPromoterProfileRoute = defineRoute({
  operationId: 'getPromoterProfile',
  method: 'get',
  path: '/promoters/:promoterId',
  summary: 'Get a promoter public contact email',
  tags: ['Promoters'],
  auth: 'caller',
  request: { params: promoterIdParamsSchema },
  responses: {
    200: jsonResponse(z.object({ contactEmail: z.string() }), 'Promoter contact email'),
    404: problemResponse('No promoter with this id'),
  },
});

export const getTaxIdRoute = defineRoute({
  operationId: 'getTaxId',
  method: 'get',
  path: '/promoters/:promoterId/tax-id',
  summary: "Get a promoter tax ID (the promoter's own user, or Group 3's billing service)",
  tags: ['Promoters'],
  auth: 'caller',
  request: { params: promoterIdParamsSchema },
  responses: {
    200: jsonResponse(z.object({ taxId: z.string() }), 'Promoter Tax Id'),
    403: problemResponse('The caller is neither the promoter nor the billing service'),
    404: problemResponse('No promoter with this id'),
  },
});

export const promoterRouteDefinitions = [
  registerPromoterRoute,
  updatePromoterProfileRoute,
  getPromoterProfileRoute,
  getTaxIdRoute,
];

export interface PromotersRoutesDeps {
  registerPromoter: RegisterPromoter;
  updatePromoterProfile: UpdatePromoterProfile;
  getPromoterProfile: GetPromoterProfile;
  getTaxId: GetTaxId;
}

export function promotersRoutes(deps: PromotersRoutesDeps): BoundRoute[] {
  const { registerPromoter, updatePromoterProfile, getPromoterProfile, getTaxId } = deps;
  return [
    bind(registerPromoterRoute, async ({ body }, res) => {
      const userId = identity(res).userId!;
      res.status(201).json(await registerPromoter.execute({ userId, ...body }));
    }),
    bind(updatePromoterProfileRoute, async ({ body }, res) => {
      const userId = identity(res).userId!;
      res.status(200).json(await updatePromoterProfile.execute({ userId, ...body }));
    }),
    // Any user, or a calling service on the internal listener (the event service's createEvent check).
    bind(getPromoterProfileRoute, async ({ params }, res) => {
      res.status(200).json(await getPromoterProfile.execute({ promoterId: params.promoterId }));
    }),
    bind(getTaxIdRoute, async ({ params }, res) => {
      const caller = Caller.from(identity(res));
      res.status(200).json(await getTaxId.execute({ caller, promoterId: params.promoterId }));
    }),
  ];
}
