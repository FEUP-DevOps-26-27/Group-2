import { InvalidContactEmailError, InvalidTaxIdError } from './errors.js';

// The promoter's profile (spec §1.3): tax ID (NIF) and contact email, edited together.

/**
 * Value object: a Portuguese tax ID (NIF), 9 digits with a valid modulo-11 check digit
 * (spec §1.3: "unique, with a validated format"). Uniqueness is not a property of the value:
 * the application checks it and a unique index enforces it.
 */
export class TaxId {
  static readonly LENGTH = 9;

  private constructor(readonly value: string) {}

  /** Spaces are ignored ("123 456 789" is accepted). */
  static parse(raw: string): TaxId {
    const digits = raw.replace(/\s+/g, '');
    if (!/^\d{9}$/.test(digits)) {
      throw new InvalidTaxIdError(`must have exactly ${TaxId.LENGTH} digits`);
    }
    if (digits.startsWith('0')) {
      throw new InvalidTaxIdError('cannot start with 0');
    }
    if (TaxId.checkDigitOf(digits) !== Number(digits[8])) {
      throw new InvalidTaxIdError('check digit does not match');
    }
    return new TaxId(digits);
  }

  /** First 8 digits weighted 9..2; r = sum mod 11; check digit = 0 if r < 2, else 11 - r. */
  private static checkDigitOf(digits: string): number {
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      sum += Number(digits[i]) * (9 - i);
    }
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  }

  equals(other: TaxId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}

/** Value object: the promoter's contact email (spec §1.3). */
export class ContactEmail {
  /** RFC 5321 limit for a full address. */
  static readonly MAX_LENGTH = 254;

  // Deliberately simple: something@something.tld, no spaces.
  private static readonly PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  private constructor(readonly value: string) {}

  static parse(raw: string): ContactEmail {
    const value = raw.trim();
    if (value.length === 0) {
      throw new InvalidContactEmailError('must not be empty');
    }
    if (value.length > ContactEmail.MAX_LENGTH) {
      throw new InvalidContactEmailError(`must have at most ${ContactEmail.MAX_LENGTH} characters`);
    }
    if (!ContactEmail.PATTERN.test(value)) {
      throw new InvalidContactEmailError('not a valid email address');
    }
    return new ContactEmail(value);
  }

  equals(other: ContactEmail): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}

/**
 * Value object: the data only a promoter has (spec §3.2 item 2): tax ID and contact email.
 * Both are edited together by updatePromoterProfile.
 */
export class PromoterProfile {
  private constructor(
    readonly taxId: TaxId,
    readonly contactEmail: ContactEmail,
  ) {}

  /** Builds a profile from raw input, validating both fields. */
  static parse(input: { taxId: string; contactEmail: string }): PromoterProfile {
    return new PromoterProfile(TaxId.parse(input.taxId), ContactEmail.parse(input.contactEmail));
  }

  /** True when this profile has a different tax ID than `other`. */
  changesTaxIdOf(other: PromoterProfile): boolean {
    return !this.taxId.equals(other.taxId);
  }

  equals(other: PromoterProfile): boolean {
    return this.taxId.equals(other.taxId) && this.contactEmail.equals(other.contactEmail);
  }
}
