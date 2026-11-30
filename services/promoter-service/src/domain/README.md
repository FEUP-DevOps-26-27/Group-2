# domain/

Pure business rules. Recommended contents: the `Promoter` entity and NIF (tax ID) validation (spec sections 1.3 and 2.1), domain errors.

May import nothing outside `domain/`: no Express, Prisma, `fetch` or `process.env`. Keeps the rules unit-testable without a database.
