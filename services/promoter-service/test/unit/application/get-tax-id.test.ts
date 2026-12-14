import { describe, expect, it } from 'vitest';
import type { PromoterRepository } from '../../../src/application/ports/promoter-repository.js';
import { GetTaxId } from '../../../src/application/queries/get-tax-id.js';
import { PromoterNotFoundError, TaxIdAccessDeniedError } from '../../../src/domain/errors.js';
import { Caller, Promoter } from '../../../src/domain/promoter.js';
import { PromoterProfile } from '../../../src/domain/promoter-profile.js';

function makeRepo(initial: Promoter[] = []): PromoterRepository {
  const byId = new Map(initial.map((p) => [p.promoterId, p]));
  return {
    async findById(id) {
      return byId.get(id) ?? null;
    },
    async findByTaxId(taxId) {
      for (const p of byId.values()) {
        if (p.taxId.value === taxId) return p;
      }
      return null;
    },
    async save(promoter) {
      byId.set(promoter.promoterId, promoter);
    },
  };
}

describe('GetTaxId', () => {
  it('returns taxId when callerId matches promoterId', async () => {
    const existing = Promoter.register(
      'user-123',
      PromoterProfile.parse({ taxId: '123456789', contactEmail: 'promoter@example.com' }),
      { existing: null, taxIdHolder: null },
    );
    const useCase = new GetTaxId(makeRepo([existing]), 'tickets');

    const result = await useCase.execute({
      caller: Caller.user('user-123'),
      promoterId: 'user-123',
    });

    expect(result).toEqual({ taxId: '123456789' });
  });

  it('throws TaxIdAccessDeniedError when callerId does not match promoterId', async () => {
    const existing = Promoter.register(
      'user-123',
      PromoterProfile.parse({ taxId: '123456789', contactEmail: 'promoter@example.com' }),
      { existing: null, taxIdHolder: null },
    );
    const useCase = new GetTaxId(makeRepo([existing]), 'tickets');

    await expect(
      useCase.execute({ caller: Caller.user('other-user'), promoterId: 'user-123' }),
    ).rejects.toThrow(TaxIdAccessDeniedError);
  });

  it('returns taxId to the billing service', async () => {
    const existing = Promoter.register(
      'user-123',
      PromoterProfile.parse({ taxId: '123456789', contactEmail: 'promoter@example.com' }),
      { existing: null, taxIdHolder: null },
    );
    const useCase = new GetTaxId(makeRepo([existing]), 'tickets');

    const result = await useCase.execute({
      caller: Caller.service('tickets'),
      promoterId: 'user-123',
    });

    expect(result).toEqual({ taxId: '123456789' });
  });

  it('throws PromoterNotFoundError when owner requests non-existent promoter', async () => {
    const useCase = new GetTaxId(makeRepo(), 'tickets');

    await expect(
      useCase.execute({ caller: Caller.user('user-123'), promoterId: 'user-123' }),
    ).rejects.toThrow(PromoterNotFoundError);
  });
});
