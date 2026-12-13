import type { Promoter } from '../../domain/promoter.js';

/**
 * Persistence port for the Promoter aggregate.
 * Implementations live in `adapters/db/`.
 */
export interface PromoterRepository {
  findById(promoterId: string): Promise<Promoter | null>;
  findByTaxId(taxId: string): Promise<Promoter | null>;
  save(promoter: Promoter): Promise<void>;
}
