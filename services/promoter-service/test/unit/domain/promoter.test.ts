import { describe, expect, it } from 'vitest';
import {
  AlreadyPromoterError,
  DomainError,
  InvalidContactEmailError,
  InvalidPromoterIdError,
  InvalidTaxIdError,
  PromoterNotFoundError,
  TaxIdAccessDeniedError,
  TaxIdAlreadyRegisteredError,
} from '../../../src/domain/errors.js';
import { ContactEmail, PromoterProfile, TaxId } from '../../../src/domain/promoter-profile.js';
import { Caller, Promoter } from '../../../src/domain/promoter.js';

const USER = '0b6f2a1e-6f0e-4f0c-9a51-2a2f4d7f9b10';
const VALID_NIF = '123456789'; // check digit 9
const OTHER_VALID_NIF = '999999990'; // remainder 0 → check digit 0

const profile = (taxId = VALID_NIF, contactEmail = 'a@b.pt') =>
  PromoterProfile.parse({ taxId, contactEmail });

describe('TaxId (NIF)', () => {
  it('accepts NIFs with a valid check digit', () => {
    expect(TaxId.parse(VALID_NIF).value).toBe(VALID_NIF);
    expect(TaxId.parse(OTHER_VALID_NIF).toString()).toBe(OTHER_VALID_NIF);
  });

  it('ignores spaces', () => {
    expect(TaxId.parse(' 123 456 789 ').equals(TaxId.parse(VALID_NIF))).toBe(true);
  });

  it.each([
    ['too short', '12345678'],
    ['too long', '1234567890'],
    ['letters', '12345678A'],
    ['empty', ''],
    ['leading zero', '012345678'],
    ['wrong check digit', '123456780'],
  ])('rejects %s', (_label, raw) => {
    expect(() => TaxId.parse(raw)).toThrow(InvalidTaxIdError);
  });
});

describe('ContactEmail', () => {
  it('trims and accepts a valid address', () => {
    const email = ContactEmail.parse('  promo@example.pt ');
    expect(email.value).toBe('promo@example.pt');
    expect(email.toString()).toBe('promo@example.pt');
    expect(email.equals(ContactEmail.parse('promo@example.pt'))).toBe(true);
  });

  it.each([
    ['empty', '   '],
    ['no at', 'promo.example.pt'],
    ['no domain dot', 'promo@example'],
    ['spaces', 'pro mo@example.pt'],
    ['too long', `${'a'.repeat(250)}@x.pt`],
  ])('rejects %s', (_label, raw) => {
    expect(() => ContactEmail.parse(raw)).toThrow(InvalidContactEmailError);
  });
});

describe('PromoterProfile', () => {
  it('validates both fields', () => {
    expect(() => profile('123')).toThrow(InvalidTaxIdError);
    expect(() => profile(VALID_NIF, 'bad')).toThrow(InvalidContactEmailError);
  });

  it('compares profiles and detects a tax ID change', () => {
    expect(profile().equals(profile())).toBe(true);
    expect(profile().equals(profile(VALID_NIF, 'x@b.pt'))).toBe(false);
    expect(profile(OTHER_VALID_NIF).changesTaxIdOf(profile())).toBe(true);
    expect(profile(VALID_NIF, 'x@b.pt').changesTaxIdOf(profile())).toBe(false);
  });
});

describe('Caller', () => {
  it('recognises users and services, ignoring empty headers', () => {
    expect(Caller.user(USER).isUser(USER)).toBe(true);
    expect(Caller.user(USER).isService('tickets')).toBe(false);
    expect(Caller.service('tickets').isService('tickets')).toBe(true);
    expect(Caller.from({ userId: '  ' }).userId).toBeUndefined();
    expect(Caller.from({}).isUser(USER)).toBe(false);
  });
});

describe('Promoter (aggregate)', () => {
  const free = { existing: null, taxIdHolder: null };
  const registered = () => Promoter.register(USER, profile(), free);
  const other = () => Promoter.register('user-2', profile(OTHER_VALID_NIF), free);

  describe('register (registerPromoter)', () => {
    it('has promoterId equal to the user id and version 0', () => {
      expect(registered().toSnapshot()).toEqual({
        promoterId: USER,
        taxId: VALID_NIF,
        contactEmail: 'a@b.pt',
        version: 0,
      });
    });

    it('rejects an empty user id', () => {
      expect(() => Promoter.register(' ', profile(), free)).toThrow(InvalidPromoterIdError);
    });

    it('a user registers at most once', () => {
      expect(() => Promoter.register(USER, profile(), { ...free, existing: registered() })).toThrow(
        AlreadyPromoterError,
      );
    });

    it('a tax ID belongs to at most one promoter', () => {
      expect(() =>
        Promoter.register('user-3', profile(), { ...free, taxIdHolder: registered() }),
      ).toThrow(TaxIdAlreadyRegisteredError);
    });
  });

  describe('updateProfile (updatePromoterProfile)', () => {
    it('changes the contact email and tax ID', () => {
      const p = registered();
      expect(p.changesTaxId(profile(VALID_NIF, 'new@b.pt'))).toBe(false);
      expect(p.changesTaxId(profile(OTHER_VALID_NIF))).toBe(true);
      p.updateProfile(profile(OTHER_VALID_NIF, 'new@b.pt'), null);
      expect(p.taxId.value).toBe(OTHER_VALID_NIF);
      expect(p.contactEmail.value).toBe('new@b.pt');
    });

    it('accepts its own tax ID as holder', () => {
      const p = registered();
      expect(() => p.updateProfile(profile(VALID_NIF, 'x@b.pt'), p)).not.toThrow();
    });

    it('refuses a tax ID registered by another promoter, leaving the profile unchanged', () => {
      const p = registered();
      expect(() => p.updateProfile(profile(OTHER_VALID_NIF), other())).toThrow(
        TaxIdAlreadyRegisteredError,
      );
      expect(p.taxId.value).toBe(VALID_NIF);
    });
  });

  it('round-trips through a snapshot', () => {
    const snapshot = { promoterId: USER, taxId: VALID_NIF, contactEmail: 'a@b.pt', version: 3 };
    expect(Promoter.fromSnapshot(snapshot).toSnapshot()).toEqual(snapshot);
    expect(Promoter.fromSnapshot(snapshot).profile.equals(profile())).toBe(true);
  });

  it('is owned by its own user only', () => {
    expect(registered().isOwnedBy(Caller.user(USER))).toBe(true);
    expect(registered().isOwnedBy(Caller.user('someone-else'))).toBe(false);
    expect(registered().isOwnedBy(Caller.from({}))).toBe(false);
  });

  describe('assertCanReadTaxId (getTaxId)', () => {
    it('allows the owner and the billing service', () => {
      expect(() => registered().assertCanReadTaxId(Caller.user(USER), 'tickets')).not.toThrow();
      expect(() =>
        registered().assertCanReadTaxId(Caller.service('tickets'), 'tickets'),
      ).not.toThrow();
    });

    it('denies anyone else with a forbidden domain error', () => {
      const stranger = Caller.from({ userId: 'other', serviceName: 'reviews' });
      expect(() => registered().assertCanReadTaxId(stranger, 'tickets')).toThrow(
        TaxIdAccessDeniedError,
      );
      expect(() => registered().assertCanReadTaxId(stranger, 'tickets')).toThrow(
        expect.objectContaining({ kind: 'forbidden', code: 'tax-id-access-denied' }),
      );
    });
  });
});

describe('domain errors', () => {
  it.each([
    [new AlreadyPromoterError(), 'conflict', 'already-promoter'],
    [new TaxIdAlreadyRegisteredError(), 'conflict', 'tax-id-already-registered'],
    [new PromoterNotFoundError('p1'), 'not_found', 'promoter-not-found'],
  ])('%s has kind %s and code %s', (err, kind, code) => {
    expect(err).toBeInstanceOf(DomainError);
    expect(err.kind).toBe(kind);
    expect(err.code).toBe(code);
    expect(err.name).toBe(err.constructor.name);
  });
});
