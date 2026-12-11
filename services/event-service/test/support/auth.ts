// Test helper: a throwaway token issuer plus the matching verifier, so tests exercise the real
// JWT verification (signature, issuer, audience, expiry) instead of faking the identity.
import { createJwtVerifier } from '@group2/auth';
import { createTestIssuer, type SignOptions } from '@group2/auth/testing';

export const TEST_JWT_ISSUER = 'https://users.test';

export const testIssuer = await createTestIssuer({ issuer: TEST_JWT_ISSUER });
export const testVerifier = createJwtVerifier({
  issuer: TEST_JWT_ISSUER,
  keys: testIssuer.keys,
});

/** A valid token for `userId` with the given roles (a promoter by default). */
export const tokenFor = (
  userId: string,
  roles: readonly string[] = ['promoter'],
  options: Omit<SignOptions, 'sub' | 'roles'> = {},
): Promise<string> => testIssuer.sign({ sub: userId, roles, ...options });

/** `Authorization` header for `userId`, ready for supertest's `.set(...)`. */
export const asUser = async (
  userId: string,
  roles: readonly string[] = ['promoter'],
): Promise<Record<string, string>> => ({
  Authorization: `Bearer ${await tokenFor(userId, roles)}`,
});
