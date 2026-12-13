import { PromoterNotFoundError, TaxIdAccessDeniedError } from '../../domain/errors.js';
import type { PromoterRepository } from '../ports/promoter-repository.js';

export interface GetTaxIdInput {
  callerId: string;
  promoterId: string;
}

export interface GetTaxIdOutput {
  taxId: string;
}

export class GetTaxId {
  constructor(private readonly promoters: PromoterRepository) {}

  async execute(input: GetTaxIdInput): Promise<GetTaxIdOutput> {
    if (input.callerId !== input.promoterId) {
      throw new TaxIdAccessDeniedError();
    }

    const promoter = await this.promoters.findById(input.promoterId);
    if (!promoter) {
      throw new PromoterNotFoundError(input.promoterId);
    }

    return { taxId: promoter.taxId.value };
  }
}
