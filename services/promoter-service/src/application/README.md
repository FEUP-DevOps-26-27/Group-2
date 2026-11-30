# application/

One file per spec operation (spec section 2.1). Recommended file names:

- `commands/register-promoter.ts` (`registerPromoter`)
- `commands/update-promoter-profile.ts` (`updatePromoterProfile`)
- `queries/get-promoter-profile.ts` (`getPromoterProfile`)
- `queries/get-tax-id.ts` (`getTaxId`)
- `ports.ts`: interfaces the application needs from the outside world (e.g. a `PromoterRepository`).

May import `domain/` only (plus `packages/contracts` for message types). Recommended, not enforced.
