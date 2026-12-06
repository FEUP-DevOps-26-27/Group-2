import { describe, expect, it } from 'vitest';
import { InMemoryPromoterRepository } from '../../../src/adapters/db/in-memory-promoter-repository.js';
import { RegisterPromoter } from '../../../src/application/commands/register-promoter.js';
import {
  AlreadyPromoterError,
  InvalidContactEmailError,
  InvalidTaxIdError,
  TaxIdAlreadyRegisteredError,
} from '../../../src/domain/errors.js';

describe('RegisterPromoter', () => {
  it('registers a new promoter and returns promoterId equal to userId', async () => {
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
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
    const repo = new InMemoryPromoterRepository();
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
