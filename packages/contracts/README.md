# @group2/contracts

Message schemas (Zod) and inferred types shared between publisher and tests.

## Rules

- Schemas and types only. No business logic, no I/O.
- Versioning goes through `schemaVersion` in the common header (`src/header.ts`).
- Add one file per message in `src/` and export it from `src/index.ts`.
- Consumer-driven contract tests live here in `test/` (design doc section 9).
- Compiles to `dist/`; build it before building/typechecking packages that depend on it:
  `npm run build -w @group2/contracts`.
