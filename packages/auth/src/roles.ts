/** Roles issued by Group 4's Users service. New users are `client`. */
export const ROLES = {
  CLIENT: 'client',
  PROMOTER: 'promoter',
  VENUE_MANAGER: 'venue-manager',
  ADMIN: 'admin',
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

export const ALL_ROLES: readonly Role[] = Object.values(ROLES);

/**
 * Users puts the roles in one claim as a comma-separated string ("client,promoter"). An array of
 * strings is accepted too, so a change on their side does not lock everyone out. Anything else
 * yields no roles (never an error: a token without roles is just a token without privileges).
 */
export function parseRoles(claim: unknown): string[] {
  const parts = typeof claim === 'string' ? claim.split(',') : Array.isArray(claim) ? claim : [];
  return parts
    .filter((part): part is string => typeof part === 'string')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}
