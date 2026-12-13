import { z } from 'zod';
import type { RegisterPromoter } from '../../../application/commands/register-promoter.js';
import type { UpdatePromoterProfile } from '../../../application/commands/update-promoter-profile.js';
import type { GetPromoterProfile } from '../../../application/queries/get-promoter-profile.js';
import type { GetTaxId } from '../../../application/queries/get-tax-id.js';
import { identity } from '../auth.js';
import { bind, defineRoute, jsonResponse, type BoundRoute } from '../route.js';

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
    201: jsonResponse(promoterOutputSchema, 'Promoter registered'),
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
  },
});

export const getTaxIdRoute = defineRoute({
  operationId: 'getTaxId',
  method: 'get',
  path: '/promoters/:promoterId/tax-id',
  summary: 'Get a promoter tax ID (owner or internal service)',
  tags: ['Promoters'],
  auth: 'caller',
  request: { params: promoterIdParamsSchema },
  responses: {
    200: jsonResponse(z.object({ taxId: z.string() }), 'Promoter Tax Id'),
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
      return {
        status: 201,
        body: await registerPromoter.execute({ userId, ...body }),
      };
    }),
    bind(updatePromoterProfileRoute, async ({ body }, res) => {
      const userId = identity(res).userId!;
      return {
        status: 200,
        body: await updatePromoterProfile.execute({ userId, ...body }),
      };
    }),
    bind(getPromoterProfileRoute, async ({ params }) => ({
      status: 200,
      body: await getPromoterProfile.execute({ promoterId: params.promoterId }),
    })),
    bind(getTaxIdRoute, async ({ params }, res) => {
      const callerId = identity(res).userId!;
      return {
        status: 200,
        body: await getTaxId.execute({ callerId, promoterId: params.promoterId }),
      };
    }),
  ];
}
