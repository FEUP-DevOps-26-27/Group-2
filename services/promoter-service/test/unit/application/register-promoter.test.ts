import { describe, expect, it } from 'vitest';
import type { PromoterRepository } from '../../../src/application/ports/promoter-repository.js';
import type { Promoter } from '../../../src/domain/promoter.js';
import { RegisterPromoter } from '../../../src/application/commands/register-promoter.js';
import {
  AlreadyPromoterError,
  InvalidContactEmailError,
  InvalidTaxIdError,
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

describe('RegisterPromoter', () => {
  it('registers a new promoter and returns promoterId equal to userId', async () => {
    const repo = createStubRepo();
    const useCase = new RegisterPromoter(repo);

    const result = await useCase.execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
    });

    expect(result).toEqual({ promoterId: 'user-123' });

    const saved = await repo.findById('user-123');
    expect(saved).not.toBeNull();
    expect(saved?.taxId.value).toBe('123456789');
    expect(saved?.contactEmail.value).toBe('promoter@example.com');
  });

  it('rejects an invalid NIF', async () => {
    const repo = createStubRepo();
    const useCase = new RegisterPromoter(repo);

    await expect(
      useCase.execute({
        userId: 'user-123',
        taxId: '123456780',
        contactEmail: 'promoter@example.com',
      }),
    ).rejects.toThrow(InvalidTaxIdError);
  });

  it('rejects an invalid contact email', async () => {
    const repo = createStubRepo();
    const useCase = new RegisterPromoter(repo);

    await expect(
      useCase.execute({
        userId: 'user-123',
        taxId: '123456789',
        contactEmail: 'not-an-email',
      }),
    ).rejects.toThrow(InvalidContactEmailError);
  });

  it('rejects when the user is already a promoter', async () => {
    const repo = createStubRepo();
    const useCase = new RegisterPromoter(repo);

    await useCase.execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
    });

    await expect(
      useCase.execute({
        userId: 'user-123',
        taxId: '501442600',
        contactEmail: 'other@example.com',
      }),
    ).rejects.toThrow(AlreadyPromoterError);
  });

  it('rejects when the NIF is already registered by another promoter', async () => {
    const repo = createStubRepo();
    const useCase = new RegisterPromoter(repo);

    await useCase.execute({
      userId: 'user-123',
      taxId: '123456789',
      contactEmail: 'first@example.com',
    });

    await expect(
      useCase.execute({
        userId: 'user-456',
        taxId: '123456789',
        contactEmail: 'second@example.com',
      }),
    ).rejects.toThrow(TaxIdAlreadyRegisteredError);
  });
});
