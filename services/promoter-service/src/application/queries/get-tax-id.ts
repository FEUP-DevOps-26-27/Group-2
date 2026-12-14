import { PromoterNotFoundError } from '../../domain/errors.js';
import type { Caller } from '../../domain/promoter.js';
import type { PromoterRepository } from '../ports/promoter-repository.js';

export interface GetTaxIdInput {
  caller: Caller;
  promoterId: string;
}

export interface GetTaxIdOutput {
  taxId: string;
}

/** getTaxId (spec §2.1): the promoter's own user or Group 3's billing service, otherwise 403. */
export class GetTaxId {
  constructor(
    private readonly promoters: PromoterRepository,
    private readonly billingServiceName: string,
  ) {}

  async execute(input: GetTaxIdInput): Promise<GetTaxIdOutput> {
    const promoter = await this.promoters.findById(input.promoterId);
    if (!promoter) {
      throw new PromoterNotFoundError(input.promoterId);
    }
    promoter.assertCanReadTaxId(input.caller, this.billingServiceName);
    return { taxId: promoter.taxId.value };
  }
}
