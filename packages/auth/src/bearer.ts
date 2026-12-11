/** The token of an `Authorization: Bearer <token>` header; undefined when absent or malformed. */
export function bearerToken(authorizationHeader: string | undefined): string | undefined {
  const match = /^bearer\s+(\S+)\s*$/i.exec(authorizationHeader?.trim() ?? '');
  return match?.[1];
}
