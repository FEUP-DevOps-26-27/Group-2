import { Promoter } from '../../domain/promoter.js';
import { PromoterProfile } from '../../domain/promoter-profile.js';
import type { PromoterRepository } from '../ports/promoter-repository.js';

export interface RegisterPromoterInput {
  userId: string;
  taxId: string;
  contactEmail: string;
}

export interface RegisterPromoterOutput {
  promoterId: string;
}

/**
 * Use case: registerPromoter(taxId, contactEmail) -> promoterId (spec §2.1).
 *
 * Preconditions:
 * - Authenticated user (userId from X-User-Id) who is not yet a promoter.
 * - Valid taxId (NIF) not already registered.
 *
 * Postconditions:
 * - Promoter created with promoterId equal to userId.
 * - Returns promoterId.
 */
export class RegisterPromoter {
  constructor(private readonly repository: PromoterRepository) {}

  async execute(input: RegisterPromoterInput): Promise<RegisterPromoterOutput> {
    const profile = PromoterProfile.parse({
      taxId: input.taxId,
      contactEmail: input.contactEmail,
    });

    const [existing, taxIdHolder] = await Promise.all([
      this.repository.findById(input.userId),
      this.repository.findByTaxId(profile.taxId.value),
    ]);

    const promoter = Promoter.register(input.userId, profile, { existing, taxIdHolder });
    await this.repository.save(promoter);

    return { promoterId: promoter.promoterId };
  }
}
