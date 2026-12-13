import { describe, expect, it } from 'vitest';
import type { PromoterRepository } from '../../../src/application/ports/promoter-repository.js';
import { GetPromoterProfile } from '../../../src/application/queries/get-promoter-profile.js';
import { PromoterNotFoundError } from '../../../src/domain/errors.js';
import { Promoter } from '../../../src/domain/promoter.js';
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

describe('GetPromoterProfile', () => {
  it('returns contactEmail only when the promoter exists', async () => {
    const existing = Promoter.register(
      'user-123',
      PromoterProfile.parse({ taxId: '123456789', contactEmail: 'promoter@example.com' }),
      { existing: null, taxIdHolder: null },
    );
    const useCase = new GetPromoterProfile(makeRepo([existing]));

    const result = await useCase.execute({ promoterId: 'user-123' });

    expect(result).toEqual({ contactEmail: 'promoter@example.com' });
  });

  it('throws PromoterNotFoundError when the promoter does not exist', async () => {
    const useCase = new GetPromoterProfile(makeRepo());

    await expect(useCase.execute({ promoterId: 'missing-id' })).rejects.toThrow(
      PromoterNotFoundError,
    );
  });
});
