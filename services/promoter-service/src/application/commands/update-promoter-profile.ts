import { PromoterNotFoundError } from '../../domain/errors.js';
import { PromoterProfile } from '../../domain/promoter-profile.js';
import type { PromoterRepository } from '../ports/promoter-repository.js';

export interface UpdatePromoterProfileInput {
  userId: string;
  taxId: string;
  contactEmail: string;
}

export interface UpdatePromoterProfileOutput {
  promoterId: string;
  taxId: string;
  contactEmail: string;
}

/**
 * Use case: updatePromoterProfile(taxId, contactEmail) (spec §2.1).
 *
 * Preconditions:
 * - The user is a promoter (promoterId equals X-User-Id).
 * - A new taxId must be valid (NIF) and not already registered by another promoter.
 *
 * Postconditions:
 * - taxId and contactEmail updated.
 */
export class UpdatePromoterProfile {
  constructor(private readonly repository: PromoterRepository) {}

  async execute(input: UpdatePromoterProfileInput): Promise<UpdatePromoterProfileOutput> {
    const profile = PromoterProfile.parse({
      taxId: input.taxId,
      contactEmail: input.contactEmail,
    });

    const promoter = await this.repository.findById(input.userId);
    if (promoter === null) {
      throw new PromoterNotFoundError(input.userId);
    }

    const taxIdHolder = promoter.changesTaxId(profile)
      ? await this.repository.findByTaxId(profile.taxId.value)
      : null;

    promoter.updateProfile(profile, taxIdHolder);
    await this.repository.save(promoter);

    return {
      promoterId: promoter.promoterId,
      taxId: promoter.taxId.value,
      contactEmail: promoter.contactEmail.value,
    };
  }
}
