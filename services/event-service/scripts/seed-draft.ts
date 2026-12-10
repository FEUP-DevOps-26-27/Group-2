import { randomUUID } from 'node:crypto';
import { PrismaEventRepository } from '../src/adapters/db/prisma-event-repository.js';
import { createPrismaClient } from '../src/adapters/db/prisma-client.js';
import { Event } from '../src/domain/event.js';

// Dev helper (createEvent is not implemented yet): inserts one DRAFT without a place and prints its
// id on stdout. Usage: DATABASE_URL=... tsx scripts/seed-draft.ts [promoterId] [maxTickets]
// The event gets random future days so that repeated runs never clash at the Places mock.
const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) throw new Error('DATABASE_URL is required');
const promoterId = process.argv[2] ?? 'smoke-promoter';
const maxTickets = Number(process.argv[3] ?? 100);

const dayOffset = 400 + Math.floor(Math.random() * 3000);
const start = new Date(Date.now() + dayOffset * 86_400_000);
start.setUTCHours(20, 0, 0, 0);
const end = new Date(start.getTime() + 3 * 3_600_000);

const prisma = createPrismaClient(databaseUrl);
try {
  const eventId = randomUUID();
  await new PrismaEventRepository(prisma).add(
    Event.fromSnapshot({
      eventId,
      promoterId,
      title: 'Smoke concert',
      description: 'Created by scripts/seed-draft.ts',
      category: 'MUSIC',
      minAge: null,
      maxTickets,
      status: 'DRAFT',
      placeId: null,
      reservationId: null,
      placeName: null,
      city: null,
      startDateTime: start,
      endDateTime: end,
      version: 0,
    }),
  );
  console.log(eventId);
} finally {
  await prisma.$disconnect();
}
