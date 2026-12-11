import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';

import type { PromoterRepository } from '../../application/ports/promoter-repository.js';
import { ConcurrencyConflictError, TaxIdAlreadyRegisteredError } from '../../domain/errors.js';
import { Promoter } from '../../domain/promoter.js';

function isPrismaUniqueError(err: unknown): err is Prisma.PrismaClientKnownRequestError {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

function isTaxIdUniqueViolation(err: Prisma.PrismaClientKnownRequestError): boolean {
  const target = err.meta?.['target'];
  if (Array.isArray(target)) {
    return target.some((field) => field === 'tax_id' || field === 'taxId');
  }
  return typeof target === 'string' && (target.includes('tax_id') || target.includes('taxId'));
}

/**
 * Prisma/PostgreSQL implementation of `PromoterRepository` with optimistic concurrency on `version`.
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
    const { promoterId, version, ...data } = snapshot;

    try {
      const { count } = await this.prisma.promoter.updateMany({
        where: { promoterId, version },
        data: { ...data, version: { increment: 1 } },
      });

      if (count > 0) return;
      if (version > 0) throw new ConcurrencyConflictError(promoterId);

      await this.prisma.promoter.create({ data: snapshot });
    } catch (err) {
      if (isPrismaUniqueError(err)) {
        if (isTaxIdUniqueViolation(err)) throw new TaxIdAlreadyRegisteredError();
        throw new ConcurrencyConflictError(promoterId);
      }
      throw err;
    }
  }
}
