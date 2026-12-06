import type { PromoterRepository } from '../../application/ports/promoter-repository.js';
import { Promoter, type PromoterSnapshot } from '../../domain/promoter.js';

/**
 * In-memory placeholder repository for Promoter until Prisma/PostgreSQL is wired.
 */
export class InMemoryPromoterRepository implements PromoterRepository {
  private readonly byId = new Map<string, PromoterSnapshot>();
  private readonly byTaxId = new Map<string, string>();

  async findById(promoterId: string): Promise<Promoter | null> {
    const snapshot = this.byId.get(promoterId);
    return snapshot ? Promoter.fromSnapshot(snapshot) : null;
  }

  async findByTaxId(taxId: string): Promise<Promoter | null> {
    const promoterId = this.byTaxId.get(taxId);
    if (!promoterId) return null;
    return this.findById(promoterId);
  }

  async save(promoter: Promoter): Promise<void> {
    const snapshot = promoter.toSnapshot();
    const previous = this.byId.get(snapshot.promoterId);
    if (previous && previous.taxId !== snapshot.taxId) {
      this.byTaxId.delete(previous.taxId);
    }
    this.byId.set(snapshot.promoterId, snapshot);
    this.byTaxId.set(snapshot.taxId, snapshot.promoterId);
  }
}
