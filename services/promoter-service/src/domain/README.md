# domain/

Classic DDD model, grouped by meaning. Imports nothing outside `domain/` and never does I/O.

| File                  | Classes                                                                                                                                                             | Spec          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `promoter.ts`         | `Promoter`, the aggregate root (`register`, `updateProfile`, `assertCanReadTaxId`); `Caller` (who is calling); `PromoterSnapshot` (its row in the `promoter` table) | §1.3, §2.1    |
| `promoter-profile.ts` | Value objects: `PromoterProfile`, `TaxId` (NIF with check digit), `ContactEmail`                                                                                    | §1.3          |
| `errors.ts`           | `DomainError` subclasses; `kind` maps to the HTTP status in `adapters/http`                                                                                         | design doc §7 |

Tax ID uniqueness spans all promoters, so the use case looks up the current holder in the repository and passes it to the aggregate, which decides.
