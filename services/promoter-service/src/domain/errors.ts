/**
 * Domain errors. `kind` tells `adapters/http` which status to use (design doc section 7):
 * validation → 400, forbidden → 403, not_found → 404, conflict → 409.
 * `code` is stable and machine-readable (it can become the problem+json `type`).
 */
export type DomainErrorKind = 'validation' | 'forbidden' | 'not_found' | 'conflict';

export class DomainError extends Error {
  readonly kind: DomainErrorKind;
  readonly code: string;

  constructor(kind: DomainErrorKind, code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.kind = kind;
    this.code = code;
  }
}

export class InvalidTaxIdError extends DomainError {
  constructor(reason: string) {
    super('validation', 'invalid-tax-id', `Invalid tax ID (NIF): ${reason}`);
  }
}

export class InvalidContactEmailError extends DomainError {
  constructor(reason: string) {
    super('validation', 'invalid-contact-email', `Invalid contact email: ${reason}`);
  }
}

export class InvalidPromoterIdError extends DomainError {
  constructor() {
    super('validation', 'invalid-promoter-id', 'promoterId (the user id) must not be empty');
  }
}

/** registerPromoter / updatePromoterProfile: the tax ID belongs to another promoter (spec §2.1). */
export class TaxIdAlreadyRegisteredError extends DomainError {
  constructor() {
    super('conflict', 'tax-id-already-registered', 'This tax ID is already registered');
  }
}

/** registerPromoter: the user is already a promoter (1 user ↔ 1 promoter, spec §1.3). */
export class AlreadyPromoterError extends DomainError {
  constructor() {
    super('conflict', 'already-promoter', 'This user is already registered as a promoter');
  }
}

export class PromoterNotFoundError extends DomainError {
  constructor(promoterId: string) {
    super('not_found', 'promoter-not-found', `Promoter ${promoterId} does not exist`);
  }
}

/** updatePromoterProfile: the caller is not registered as a promoter (spec §7). */
export class NotAPromoterError extends DomainError {
  constructor() {
    super('forbidden', 'not-a-promoter', 'User is not registered as a promoter');
  }
}

export class ConcurrencyConflictError extends DomainError {
  constructor(promoterId: string) {
    super('conflict', 'concurrency-conflict', `Promoter ${promoterId} was modified concurrently`);
  }
}

/** getTaxId: the caller is neither the promoter nor the Group 3 service (spec §2.1). */
export class TaxIdAccessDeniedError extends DomainError {
  constructor() {
    super(
      'forbidden',
      'tax-id-access-denied',
      'Only the promoter or the billing service can read the tax ID',
    );
  }
}
