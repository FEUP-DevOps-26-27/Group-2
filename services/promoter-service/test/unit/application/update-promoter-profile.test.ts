import { describe, expect, it } from 'vitest';
import { InMemoryPromoterRepository } from '../../../src/adapters/db/in-memory-promoter-repository.js';
import { RegisterPromoter } from '../../../src/application/commands/register-promoter.js';
import { UpdatePromoterProfile } from '../../../src/application/commands/update-promoter-profile.js';
import {
  InvalidContactEmailError,
  InvalidTaxIdError,
  PromoterNotFoundError,
  TaxIdAlreadyRegisteredError,
} from '../../../src/domain/errors.js';

describe('UpdatePromoterProfile', () => {
  it('updates taxId and contactEmail for an existing promoter', async () => {
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
    const useCase = new UpdatePromoterProfile(repo);

    await expect(
      useCase.execute({
        userId: 'non-promoter',
        taxId: '123456789',
        contactEmail: 'promoter@example.com',
      }),
    ).rejects.toThrow(PromoterNotFoundError);
  });

  it('rejects an invalid NIF', async () => {
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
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
