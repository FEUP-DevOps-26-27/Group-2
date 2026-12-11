import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ALL_ROLES } from '@group2/auth';
import { createTestIssuer } from '@group2/auth/testing';
import { sendProblem } from './problem.js';

const PROBLEM_BASE = '/problems';
const TOKEN_TTL_SECONDS = 3600;

const tokenBody = z.object({
  sub: z.uuid().optional(),
  roles: z.array(z.enum(ALL_ROLES as [string, ...string[]])).min(1),
});

/**
 * Group 4 (Users): a stand-in that issues tokens in the shape of the real service (RS256, roles as
 * a comma-separated claim) and publishes the matching JWKS. The key pair is generated when the app
 * is created, so tokens stop verifying once the process restarts.
 */
export function usersRouter(issuerUrl: string): Router {
  const issuer = createTestIssuer({ issuer: issuerUrl });
  const router = Router();

  router.get('/.well-known/jwks.json', async (_req, res) => {
    res.json((await issuer).jwks);
  });

  // Dev-only: Users really issues tokens on login; here anyone can ask for any roles.
  router.post('/token', async (req, res) => {
    const parsed = tokenBody.safeParse(req.body);
    if (!parsed.success) {
      return sendProblem(
        res,
        400,
        PROBLEM_BASE,
        'invalid-body',
        'invalid-body',
        parsed.error.message,
      );
    }
    const { sub = randomUUID(), roles } = parsed.data;
    const accessToken = await (
      await issuer
    ).sign({ sub, roles, expiresIn: `${TOKEN_TTL_SECONDS}s` });
    res.json({ access_token: accessToken, token_type: 'Bearer', expires_in: TOKEN_TTL_SECONDS });
  });

  return router;
}
