import { ConcurrencyConflictError } from '../../application/errors.js';
import type {
  EventRepository,
  EventSearchFilters,
  Page,
  PageResult,
} from '../../application/ports.js';
import type { EventStatus } from '../../domain/event-lifecycle.js';
import { Event, type EventSnapshot } from '../../domain/event.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { PrismaDb } from './prisma-client.js';

type EventRow = Prisma.EventGetPayload<object>;

/** Event aggregate ↔ `event` table, with optimistic concurrency on `version`. */
export class PrismaEventRepository implements EventRepository {
  constructor(private readonly db: PrismaDb) {}

  async findById(eventId: string): Promise<Event | null> {
    const row = await this.db.event.findUnique({ where: { eventId } });
    return row ? PrismaEventRepository.toEvent(row) : null;
  }

  async add(event: Event): Promise<void> {
    await this.db.event.create({ data: event.toSnapshot() });
  }

  async update(event: Event): Promise<void> {
    const { eventId, version, ...data } = event.toSnapshot();
    const { count } = await this.db.event.updateMany({
      where: { eventId, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw new ConcurrencyConflictError('Event', eventId);
  }

  async delete(event: Event): Promise<void> {
    const { count } = await this.db.event.deleteMany({
      where: { eventId: event.eventId, version: event.version },
    });
    if (count === 0) throw new ConcurrencyConflictError('Event', event.eventId);
  }

  search(filters: EventSearchFilters, page: Page): Promise<PageResult<Event>> {
    const startDateTime: Prisma.DateTimeFilter = {};
    if (filters.from) startDateTime.gte = filters.from;
    if (filters.to) startDateTime.lte = filters.to;
    return this.paginate(
      {
        status: 'PUBLISHED',
        ...(filters.category ? { category: filters.category } : {}),
        ...(filters.city ? { city: { equals: filters.city, mode: 'insensitive' } } : {}),
        ...(filters.from || filters.to ? { startDateTime } : {}),
      },
      page,
    );
  }

  listByPromoter(
    promoterId: string,
    status: EventStatus | undefined,
    page: Page,
  ): Promise<PageResult<Event>> {
    return this.paginate({ promoterId, ...(status ? { status } : {}) }, page);
  }

  async findByReservationId(reservationId: string): Promise<Event | null> {
    const row = await this.db.event.findUnique({ where: { reservationId } });
    return row ? PrismaEventRepository.toEvent(row) : null;
  }

  async findEndedPublished(now: Date, limit: number): Promise<Event[]> {
    const rows = await this.db.event.findMany({
      where: { status: 'PUBLISHED', endDateTime: { lte: now } },
      orderBy: { endDateTime: 'asc' },
      take: limit,
    });
    return rows.map((row) => PrismaEventRepository.toEvent(row));
  }

  async hasCompletedEventAt(promoterId: string, placeId: string): Promise<boolean> {
    const row = await this.db.event.findFirst({
      where: { promoterId, placeId, status: 'COMPLETED' },
      select: { eventId: true },
    });
    return row !== null;
  }

  private async paginate(where: Prisma.EventWhereInput, page: Page): Promise<PageResult<Event>> {
    const rows = await this.db.event.findMany({
      where,
      orderBy: [{ startDateTime: 'asc' }, { eventId: 'asc' }],
      skip: (page.page - 1) * page.limit,
      take: page.limit,
    });
    const total = await this.db.event.count({ where });
    return {
      items: rows.map((row) => PrismaEventRepository.toEvent(row)),
      total,
      page: page.page,
      limit: page.limit,
    };
  }

  private static toEvent(row: EventRow): Event {
    const { createdAt: _c, updatedAt: _u, ...snapshot } = row;
    return Event.fromSnapshot(snapshot satisfies EventSnapshot);
  }
}
