import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingFlow, type BookingRequest } from '../../../src/application/booking-flow.js';
import { ConcurrencyConflictError, PlacesRefusedError } from '../../../src/application/errors.js';
import type {
  ApplicationLogger,
  BookingOrder,
  CurrentBooking,
  PlacesClient,
} from '../../../src/application/ports.js';
import { BookingDays } from '../../../src/domain/event-schedule.js';

/** In-memory Places: records calls, results are programmable per test. */
class FakePlacesClient implements PlacesClient {
  readonly bookCalls: BookingOrder[] = [];
  readonly cancelCalls: string[] = [];
  bookResult: () => Promise<string> = () => Promise.resolve('b-new');
  cancelResult: () => Promise<void> = () => Promise.resolve();
  currentResult: () => Promise<CurrentBooking | null> = () => Promise.resolve(null);

  book(order: BookingOrder): Promise<string> {
    this.bookCalls.push(order);
    return this.bookResult();
  }
  cancelBooking(bookingId: string): Promise<void> {
    this.cancelCalls.push(bookingId);
    return this.cancelResult();
  }
  findCurrentBooking(): Promise<CurrentBooking | null> {
    return this.currentResult();
  }
  getVenue(): never {
    throw new Error('not used');
  }
  searchVenues(): never {
    throw new Error('not used');
  }
}

class SpyLogger implements ApplicationLogger {
  readonly warnings: { obj: object; msg: string }[] = [];
  readonly errors: { obj: object; msg: string }[] = [];
  warn(obj: object, msg: string): void {
    this.warnings.push({ obj, msg });
  }
  error(obj: object, msg: string): void {
    this.errors.push({ obj, msg });
  }
}

const days = BookingDays.between(
  new Date('2027-01-10T20:00:00Z'),
  new Date('2027-01-10T23:00:00Z'),
);
const firstBooking: BookingRequest = {
  eventId: 'e1',
  promoterId: 'u1',
  venueId: 'v1',
  days,
  currentReservationId: null,
};
const rebooking: BookingRequest = { ...firstBooking, currentReservationId: 'b-old' };

describe('BookingFlow', () => {
  let places: FakePlacesClient;
  let logger: SpyLogger;
  let flow: BookingFlow;

  beforeEach(() => {
    places = new FakePlacesClient();
    logger = new SpyLogger();
    flow = new BookingFlow(places, logger);
  });

  it('first booking: books without replacesBookingId and saves the new id', async () => {
    const save = vi.fn().mockResolvedValue('saved');

    await expect(flow.bookAndSave(firstBooking, save)).resolves.toBe('saved');

    expect(places.bookCalls).toEqual([{ eventId: 'e1', promoterId: 'u1', venueId: 'v1', days }]);
    expect(places.bookCalls[0]?.replacesBookingId).toBeUndefined();
    expect(save).toHaveBeenCalledWith('b-new');
    expect(places.cancelCalls).toEqual([]);
  });

  it('first booking: compensates when save fails', async () => {
    const err = new Error('db down');
    const save = vi.fn().mockRejectedValue(err);

    await expect(flow.bookAndSave(firstBooking, save)).rejects.toBe(err);

    expect(places.cancelCalls).toEqual(['b-new']);
  });

  it('first booking: compensation failure is logged, save error rethrown', async () => {
    const err = new Error('db down');
    places.cancelResult = () => Promise.reject(new Error('delete timed out'));
    const save = vi.fn().mockRejectedValue(err);

    await expect(flow.bookAndSave(firstBooking, save)).rejects.toBe(err);

    expect(logger.errors).toHaveLength(1);
    expect(logger.errors[0]?.obj).toMatchObject({ eventId: 'e1', bookingId: 'b-new' });
  });

  it('refusal: nothing saved, nothing cancelled', async () => {
    const refusal = new PlacesRefusedError('conflict', 'days-taken', 'x');
    places.bookResult = () => Promise.reject(refusal);
    const save = vi.fn();

    await expect(flow.bookAndSave(firstBooking, save)).rejects.toBe(refusal);

    expect(save).not.toHaveBeenCalled();
    expect(places.cancelCalls).toEqual([]);
  });

  it('rebooking: sends replacesBookingId', async () => {
    await flow.bookAndSave(rebooking, vi.fn().mockResolvedValue(undefined));

    expect(places.bookCalls[0]?.replacesBookingId).toBe('b-old');
  });

  it('rebooking: retries save, never cancels', async () => {
    places.currentResult = () => Promise.resolve({ bookingId: 'b-new', venueId: 'v1' });
    const save = vi
      .fn()
      .mockRejectedValueOnce(new ConcurrencyConflictError('Event', 'e1'))
      .mockResolvedValueOnce('saved');

    await expect(flow.bookAndSave(rebooking, save)).resolves.toBe('saved');

    expect(save).toHaveBeenCalledTimes(2);
    expect(places.cancelCalls).toEqual([]);
  });

  it('rebooking: uses the id Group 5 reports on retry', async () => {
    places.currentResult = () => Promise.resolve({ bookingId: 'b-other', venueId: 'v1' });
    const save = vi.fn().mockRejectedValueOnce(new Error('conflict')).mockResolvedValueOnce('ok');

    await flow.bookAndSave(rebooking, save);

    expect(save).toHaveBeenNthCalledWith(1, 'b-new');
    expect(save).toHaveBeenNthCalledWith(2, 'b-other');
  });

  it('rebooking: gives up after MAX_SAVE_ATTEMPTS', async () => {
    places.currentResult = () => Promise.resolve({ bookingId: 'b-new', venueId: 'v1' });
    const last = new Error('attempt 3');
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error('attempt 1'))
      .mockRejectedValueOnce(new Error('attempt 2'))
      .mockRejectedValueOnce(last);

    await expect(flow.bookAndSave(rebooking, save)).rejects.toBe(last);

    expect(save).toHaveBeenCalledTimes(BookingFlow.MAX_SAVE_ATTEMPTS);
    expect(logger.warnings).toHaveLength(2);
    expect(logger.errors).toHaveLength(1);
    expect(logger.errors[0]?.msg).toBe('rebooking accepted by Group 5 but not saved');
    expect(places.cancelCalls).toEqual([]);
  });

  it('rebooking: recovery lookup failing keeps the known id', async () => {
    places.currentResult = () => Promise.reject(new Error('places down'));
    const save = vi.fn().mockRejectedValueOnce(new Error('conflict')).mockResolvedValueOnce('ok');

    await flow.bookAndSave(rebooking, save);

    expect(save).toHaveBeenNthCalledWith(2, 'b-new');
  });
});
