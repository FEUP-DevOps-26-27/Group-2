import {
  AlreadyPromoterError,
  InvalidPromoterIdError,
  TaxIdAccessDeniedError,
  TaxIdAlreadyRegisteredError,
} from './errors.js';
import { PromoterProfile, type ContactEmail, type TaxId } from './promoter-profile.js';

/** Flat, primitive form of a promoter, as stored in the `promoter` table. */
export interface PromoterSnapshot {
  promoterId: string;
  taxId: string;
  contactEmail: string;
  /** Optimistic concurrency: the repository saves only if the stored version still matches. */
  version: number;
}

/**
 * What the use case looked up before registering. Uniqueness spans all promoters, so the
 * aggregate cannot see it alone: the use case queries the repository and the aggregate decides.
 */
export interface RegistrationLookup {
  /** The promoter already registered for this user id, if any. */
  existing: Promoter | null;
  /** The promoter that already has this tax ID, if any. */
  taxIdHolder: Promoter | null;
}

/**
 * Aggregate root: Promoter (spec §1.3).
 *
 * - promoterId IS the user id forwarded by the Gateway as X-User-Id (1 user ↔ 1 promoter),
 *   so there is no second id.
 * - The name is not stored: it lives in Users (Group 4) and cannot drift.
 * - The profile (tax ID + contact email) is editable; a tax ID belongs to one promoter only.
 *
 * The Promoter Service publishes no messages, so this aggregate records no domain events.
 */
export class Promoter {
  private constructor(
    readonly promoterId: string,
    private _profile: PromoterProfile,
    readonly version: number,
  ) {}

  /** registerPromoter (spec §2.1): a user who is not yet a promoter, with a free tax ID. */
  static register(userId: string, profile: PromoterProfile, lookup: RegistrationLookup): Promoter {
    if (userId.trim().length === 0) throw new InvalidPromoterIdError();
    if (lookup.existing !== null) throw new AlreadyPromoterError();
    if (lookup.taxIdHolder !== null) throw new TaxIdAlreadyRegisteredError();
    return new Promoter(userId, profile, 0);
  }

  /** Rebuilds a promoter loaded from the database. */
  static fromSnapshot(snapshot: PromoterSnapshot): Promoter {
    const profile = PromoterProfile.parse({
      taxId: snapshot.taxId,
      contactEmail: snapshot.contactEmail,
    });
    return new Promoter(snapshot.promoterId, profile, snapshot.version);
  }

  toSnapshot(): PromoterSnapshot {
    return {
      promoterId: this.promoterId,
      taxId: this.taxId.value,
      contactEmail: this.contactEmail.value,
      version: this.version,
    };
  }

  get profile(): PromoterProfile {
    return this._profile;
  }

  get taxId(): TaxId {
    return this._profile.taxId;
  }

  get contactEmail(): ContactEmail {
    return this._profile.contactEmail;
  }

  /** True when `profile` has another tax ID: the use case must then look up its holder. */
  changesTaxId(profile: PromoterProfile): boolean {
    return profile.changesTaxIdOf(this._profile);
  }

  /**
   * updatePromoterProfile (spec §2.1): a new tax ID must not be registered by another promoter.
   * `taxIdHolder` is whoever has the new tax ID (null if nobody, or if it is unchanged).
   */
  updateProfile(profile: PromoterProfile, taxIdHolder: Promoter | null): void {
    if (taxIdHolder !== null && taxIdHolder.promoterId !== this.promoterId) {
      throw new TaxIdAlreadyRegisteredError();
    }
    this._profile = profile;
  }

  /** "Owner" means the promoter's own user (spec §2). */
  isOwnedBy(caller: Caller): boolean {
    return caller.isUser(this.promoterId);
  }

  /**
   * getTaxId (spec §2.1): the promoter's own user or the Group 3 (Tickets & Billing) service,
   * otherwise 403. The billing service's name is still open (design doc Q6), so it comes from
   * config.
Service: Promoter Service
Operation: updatePromoterProfile(taxId, contactEmail)
Endpoint: PUT /promoters/me
Access: Promoter (X-User-Id forwarded by Group 4 Gateway)
Preconditions

    The user is a promoter.
    A new taxId must be valid and not already registered.

Postconditions

    taxId and contactEmail updated.

Acceptance Criteria

    PUT /promoters/me implemented.
    Validates NIF format and uniqueness (problem+json RFC 9457 on error).
    Unit/integration tests covering success, non-promoter, and invalid/duplicate NIF.
   */
  assertCanReadTaxId(caller: Caller, billingServiceName: string): void {
    if (this.isOwnedBy(caller) || caller.isService(billingServiceName)) return;
    throw new TaxIdAccessDeniedError();
  }
}

/**
 * Value object: who is calling, as forwarded by the Gateway (X-User-Id) or by a calling service
 * (X-Service-Name). Never taken from the request body (spec §2.1, getTaxId).
 */
export class Caller {
  private constructor(
    readonly userId: string | undefined,
    readonly serviceName: string | undefined,
  ) {}

  static from(identity: { userId?: string | undefined; serviceName?: string | undefined }): Caller {
    return new Caller(Caller.nonEmpty(identity.userId), Caller.nonEmpty(identity.serviceName));
  }

  static user(userId: string): Caller {
    return Caller.from({ userId });
  }

  static service(serviceName: string): Caller {
    return Caller.from({ serviceName });
  }

  isUser(userId: string): boolean {
    return this.userId !== undefined && this.userId === userId;
  }

  isService(serviceName: string): boolean {
    return this.serviceName !== undefined && this.serviceName === serviceName;
  }

  private static nonEmpty(value: string | undefined): string | undefined {
    return value !== undefined && value.trim().length > 0 ? value : undefined;
  }
}
