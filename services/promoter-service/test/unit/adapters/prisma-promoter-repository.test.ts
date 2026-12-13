import { Prisma, type PrismaClient } from '../../../src/generated/prisma/client.js';
import { describe, expect, it, vi } from 'vitest';

import { PrismaPromoterRepository } from '../../../src/adapters/db/prisma-promoter-repository.js';
import {
  ConcurrencyConflictError,
  TaxIdAlreadyRegisteredError,
} from '../../../src/domain/errors.js';
import { Promoter } from '../../../src/domain/promoter.js';
import { PromoterProfile } from '../../../src/domain/promoter-profile.js';

function createMockPrisma() {
  return {
    promoter: {
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
  } as unknown as PrismaClient & {
    promoter: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };
}

function makeP2002(target: string[]): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '7.10.1',
    meta: { target },
  });
}

describe('PrismaPromoterRepository', () => {
  it('findById returns null when not found', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.findUnique.mockResolvedValue(null);
    const repo = new PrismaPromoterRepository(prisma);

    const result = await repo.findById('user-1');

    expect(result).toBeNull();
    expect(prisma.promoter.findUnique).toHaveBeenCalledWith({ where: { promoterId: 'user-1' } });
  });

  it('findById returns a Promoter with version when found', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.findUnique.mockResolvedValue({
      promoterId: 'user-1',
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
      version: 3,
    });
    const repo = new PrismaPromoterRepository(prisma);

    const result = await repo.findById('user-1');

    expect(result).not.toBeNull();
    expect(result?.promoterId).toBe('user-1');
    expect(result?.taxId.value).toBe('123456789');
    expect(result?.contactEmail.value).toBe('promoter@example.com');
    expect(result?.version).toBe(3);
  });

  it('findByTaxId queries by taxId and returns null when not found', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.findUnique.mockResolvedValue(null);
    const repo = new PrismaPromoterRepository(prisma);

    const result = await repo.findByTaxId('123456789');

    expect(result).toBeNull();
    expect(prisma.promoter.findUnique).toHaveBeenCalledWith({ where: { taxId: '123456789' } });
  });

  it('save creates a new promoter when version is 0 and no existing row matches', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.updateMany.mockResolvedValue({ count: 0 });
    prisma.promoter.create.mockResolvedValue({});
    const repo = new PrismaPromoterRepository(prisma);
    const profile = PromoterProfile.parse({
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
    });
    const promoter = Promoter.register('user-1', profile, { existing: null, taxIdHolder: null });

    await repo.save(promoter);

    expect(prisma.promoter.create).toHaveBeenCalledWith({
      data: {
        promoterId: 'user-1',
        taxId: '123456789',
        contactEmail: 'promoter@example.com',
        version: 0,
      },
    });
  });

  it('save updates an existing promoter and increments version', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.updateMany.mockResolvedValue({ count: 1 });
    const repo = new PrismaPromoterRepository(prisma);
    const promoter = Promoter.fromSnapshot({
      promoterId: 'user-1',
      taxId: '123456789',
      contactEmail: 'new@example.com',
      version: 2,
    });

    await repo.save(promoter);

    expect(prisma.promoter.updateMany).toHaveBeenCalledWith({
      where: { promoterId: 'user-1', version: 2 },
      data: {
        taxId: '123456789',
        contactEmail: 'new@example.com',
        version: { increment: 1 },
      },
    });
    expect(prisma.promoter.create).not.toHaveBeenCalled();
  });

  it('save throws ConcurrencyConflictError when version > 0 and updateMany matches 0 rows', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.updateMany.mockResolvedValue({ count: 0 });
    const repo = new PrismaPromoterRepository(prisma);
    const promoter = Promoter.fromSnapshot({
      promoterId: 'user-1',
      taxId: '123456789',
      contactEmail: 'new@example.com',
      version: 2,
    });

    await expect(repo.save(promoter)).rejects.toThrow(ConcurrencyConflictError);
    expect(prisma.promoter.create).not.toHaveBeenCalled();
  });

  it('save maps P2002 on tax_id to TaxIdAlreadyRegisteredError', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.updateMany.mockResolvedValue({ count: 0 });
    prisma.promoter.create.mockRejectedValue(makeP2002(['tax_id']));
    const repo = new PrismaPromoterRepository(prisma);
    const profile = PromoterProfile.parse({
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
    });
    const promoter = Promoter.register('user-1', profile, { existing: null, taxIdHolder: null });

    await expect(repo.save(promoter)).rejects.toThrow(TaxIdAlreadyRegisteredError);
  });

  it('save maps P2002 on promoter_id to ConcurrencyConflictError', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.updateMany.mockResolvedValue({ count: 0 });
    prisma.promoter.create.mockRejectedValue(makeP2002(['promoter_id']));
    const repo = new PrismaPromoterRepository(prisma);
    const profile = PromoterProfile.parse({
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
    });
    const promoter = Promoter.register('user-1', profile, { existing: null, taxIdHolder: null });

    await expect(repo.save(promoter)).rejects.toThrow(ConcurrencyConflictError);
  });
});
