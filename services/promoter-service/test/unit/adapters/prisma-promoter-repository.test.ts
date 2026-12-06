import type { PrismaClient } from '../../../src/generated/prisma/client.js';
import { describe, expect, it, vi } from 'vitest';

import { PrismaPromoterRepository } from '../../../src/adapters/db/prisma-promoter-repository.js';
import { Promoter } from '../../../src/domain/promoter.js';
import { PromoterProfile } from '../../../src/domain/promoter-profile.js';

function createMockPrisma() {
  return {
    promoter: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
  } as unknown as PrismaClient & {
    promoter: {
      findUnique: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
    };
  };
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

  it('findById returns a Promoter when found', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.findUnique.mockResolvedValue({
      promoterId: 'user-1',
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
      version: 0,
    });
    const repo = new PrismaPromoterRepository(prisma);

    const result = await repo.findById('user-1');

    expect(result).not.toBeNull();
    expect(result?.promoterId).toBe('user-1');
    expect(result?.taxId.value).toBe('123456789');
    expect(result?.contactEmail.value).toBe('promoter@example.com');
  });

  it('findByTaxId queries by taxId and returns null when not found', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.findUnique.mockResolvedValue(null);
    const repo = new PrismaPromoterRepository(prisma);

    const result = await repo.findByTaxId('123456789');

    expect(result).toBeNull();
    expect(prisma.promoter.findUnique).toHaveBeenCalledWith({ where: { taxId: '123456789' } });
  });

  it('save upserts the promoter snapshot', async () => {
    const prisma = createMockPrisma();
    prisma.promoter.upsert.mockResolvedValue({});
    const repo = new PrismaPromoterRepository(prisma);
    const profile = PromoterProfile.parse({
      taxId: '123456789',
      contactEmail: 'promoter@example.com',
    });
    const promoter = Promoter.register('user-1', profile, { existing: null, taxIdHolder: null });

    await repo.save(promoter);

    expect(prisma.promoter.upsert).toHaveBeenCalledWith({
      where: { promoterId: 'user-1' },
      create: {
        promoterId: 'user-1',
        taxId: '123456789',
        contactEmail: 'promoter@example.com',
        version: 0,
      },
      update: {
        taxId: '123456789',
        contactEmail: 'promoter@example.com',
        version: 0,
      },
    });
  });
});
