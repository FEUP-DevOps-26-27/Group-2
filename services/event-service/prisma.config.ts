import { defineConfig } from 'prisma/config';

// Prisma 7 reads the connection URL here, not in schema.prisma. `prisma generate` needs no
// database, so a missing DATABASE_URL is only an error for commands that connect (migrate).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env['DATABASE_URL'] ?? '' },
});
