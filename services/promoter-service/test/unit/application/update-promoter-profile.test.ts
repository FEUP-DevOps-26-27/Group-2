import { describe, expect, it } from 'vitest';
import type { PromoterRepository } from '../../../src/application/ports/promoter-repository.js';
import type { Promoter } from '../../../src/domain/promoter.js';
import { RegisterPromoter } from '../../../src/application/commands/register-promoter.js';
import { UpdatePromoterProfile } from '../../../src/application/commands/update-promoter-profile.js';
import {
  InvalidContactEmailError,
  InvalidTaxIdError,
  NotAPromoterError,
  TaxIdAlreadyRegisteredError,
} from '../../../src/domain/errors.js';

function createStubRepo(): PromoterRepository {
  const byId = new Map<string, Promoter>();
  return {
    async findById(promoterId) {
      return byId.get(promoterId) ?? null;
    },
    async findByTaxId(taxId) {
      for (const p of byId.values()) {
        if (p.taxId.value === taxId) return p;
      }
      return null;
    },
    async save(promoter) {
      byId.set(promoter.promoterId, promoter);
    },
  };
}

describe('UpdatePromoterProfile', () => {
  it('updates taxId and contactEmail for an existing promoter', async () => {
    const repo = createStubRepo();
    await new RegisterPromoter(repo).execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'old@example.com',
    });

    const useCase = new UpdatePromoterProfile(repo);
    const result = await useCase.execute({
      userId: 'user-123',
      taxId: '501442600',
      contactEmail: 'new@example.com',
    });

    expect(result).toEqual({
      promoterId: 'user-123',
      taxId: '501442600',
      contactEmail: 'new@example.com',
    });

    const saved = await repo.findById('user-123');
    expect(saved?.taxId.value).toBe('501442600');
    expect(saved?.contactEmail.value).toBe('new@example.com');
  });

  it('allows keeping the same taxId while updating contactEmail', async () => {
    const repo = createStubRepo();
    await new RegisterPromoter(repo).execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'old@example.com',
    });

    const useCase = new UpdatePromoterProfile(repo);
    const result = await useCase.execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'new@example.com',
    });

    expect(result).toEqual({
      promoterId: 'user-123',
      taxId: '123456789',
      contactEmail: 'new@example.com',
    });
  });

  it('rejects when the user is not a promoter', async () => {
    const repo = createStubRepo();
    const useCase = new UpdatePromoterProfile(repo);

    await expect(
      useCase.execute({
        userId: 'non-promoter',
        taxId: '123456789',
        contactEmail: 'promoter@example.com',
      }),
    ).rejects.toThrow(NotAPromoterError);
  });

  it('rejects an invalid NIF', async () => {
    const repo = createStubRepo();
    await new RegisterPromoter(repo).execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'old@example.com',
    });

    const useCase = new UpdatePromoterProfile(repo);
    await expect(
      useCase.execute({
        userId: 'user-123',
        taxId: '123456780',
        contactEmail: 'new@example.com',
      }),
    ).rejects.toThrow(InvalidTaxIdError);
  });

  it('rejects an invalid contact email', async () => {
    const repo = createStubRepo();
    await new RegisterPromoter(repo).execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'old@example.com',
    });

    const useCase = new UpdatePromoterProfile(repo);
    await expect(
      useCase.execute({
        userId: 'user-123',
        taxId: '501442600',
        contactEmail: 'not-an-email',
      }),
    ).rejects.toThrow(InvalidContactEmailError);
  });

  it('rejects when the new NIF is already registered by another promoter', async () => {
    const repo = createStubRepo();
    const register = new RegisterPromoter(repo);
    await register.execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'first@example.com',
    });
    await register.execute({
      userId: 'user-456',
      taxId: '501442600',
      contactEmail: 'second@example.com',
    });

    const useCase = new UpdatePromoterProfile(repo);
    await expect(
      useCase.execute({
        userId: 'user-123',
        taxId: '501442600',
        contactEmail: 'first@example.com',
      }),
    ).rejects.toThrow(TaxIdAlreadyRegisteredError);
  });
});
