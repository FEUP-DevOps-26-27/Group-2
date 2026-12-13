import { PromoterNotFoundError } from '../../domain/errors.js';
import type { PromoterRepository } from '../ports/promoter-repository.js';

export interface GetPromoterProfileInput {
  promoterId: string;
}

export interface GetPromoterProfileOutput {
  contactEmail: string;
}

export class GetPromoterProfile {
  constructor(private readonly promoters: PromoterRepository) {}

  async execute(input: GetPromoterProfileInput): Promise<GetPromoterProfileOutput> {
    const promoter = await this.promoters.findById(input.promoterId);
    if (!promoter) {
      throw new PromoterNotFoundError(input.promoterId);
    }

    return { contactEmail: promoter.contactEmail.value };
  }
}
