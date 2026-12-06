import type { PrismaClient } from '../../generated/prisma/client.js';

import type { PromoterRepository } from '../../application/ports/promoter-repository.js';
import { Promoter } from '../../domain/promoter.js';

/**
 * Prisma/PostgreSQL implementation of `PromoterRepository`.
 */
export class PrismaPromoterRepository implements PromoterRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findById(promoterId: string): Promise<Promoter | null> {
    const row = await this.prisma.promoter.findUnique({ where: { promoterId } });
    return row ? Promoter.fromSnapshot(row) : null;
  }

  async findByTaxId(taxId: string): Promise<Promoter | null> {
    const row = await this.prisma.promoter.findUnique({ where: { taxId } });
    return row ? Promoter.fromSnapshot(row) : null;
  }

  async save(promoter: Promoter): Promise<void> {
    const snapshot = promoter.toSnapshot();
    await this.prisma.promoter.upsert({
      where: { promoterId: snapshot.promoterId },
      create: {
        promoterId: snapshot.promoterId,
        taxId: snapshot.taxId,
        contactEmail: snapshot.contactEmail,
        version: snapshot.version,
      },
      update: {
        taxId: snapshot.taxId,
        contactEmail: snapshot.contactEmail,
        version: snapshot.version,
      },
    });
  }
}
