# domain

Pure business rules. Imports nothing outside this folder (no Express, Prisma, fetch, pino).

Recommended contents:

- The `Event` aggregate and its state machine: DRAFT -> PUBLISHED -> COMPLETED | CANCELLED (spec 1.2).
- Booking-days: whole days in the Europe/Lisbon time zone (spec 1.3).
- Domain errors (e.g. invalid transition, validation), mapped to HTTP problems in `adapters/http`.

Structure is a recommendation, not enforced.
