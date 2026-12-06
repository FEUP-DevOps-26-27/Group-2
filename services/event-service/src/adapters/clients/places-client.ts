import { z } from 'zod';
import { DependencyUnavailableError, PlacesRefusedError } from '../../application/errors.js';
import type {
  BookingOrder,
  CurrentBooking,
  PlacesClient,
  VenueOffer,
  VenueSearch,
} from '../../application/ports.js';
import { Venue } from '../../domain/place.js';
import type { HttpResponse, HttpTransport } from './http-client.js';

// Wire shapes of Places (Group 5): best guesses, all in this file.
const id = z.string().min(1);
const venueSchema = z.looseObject({
  venueId: id,
  name: z.string(),
  city: z.string(),
  capacity: z.number().int().nonnegative(),
  rating: z.number().nullish(),
});
const venueListSchema = z.array(venueSchema);
const bookingCreatedSchema = z.looseObject({ bookingId: id });
const bookingListSchema = z.array(z.looseObject({ bookingId: id, venueId: id }));
const problemSchema = z.looseObject({
  type: z.string().optional(),
  title: z.string().optional(),
  detail: z.string().optional(),
});

type WireVenue = z.infer<typeof venueSchema>;

/** Anti-corruption layer for Places (Group 5). */
export class HttpPlacesClient implements PlacesClient {
  static readonly TIMEOUT_MS = 3_000;
  private static readonly DEPENDENCY = 'places';
  private static readonly DEFAULT_CODE = 'booking-refused';
  private static readonly DAY_MS = 86_400_000;

  constructor(private readonly transport: HttpTransport) {}

  async getVenue(venueId: string): Promise<Venue> {
    const res = await this.transport.request({
      method: 'GET',
      path: `/venues/${encodeURIComponent(venueId)}`,
    });
    if (res.status === 404) {
      throw new PlacesRefusedError('unprocessable', 'unknown-venue', `Unknown venue ${venueId}`);
    }
    this.expectStatus(res, [200]);
    return HttpPlacesClient.toVenue(this.parse(venueSchema, res));
  }

  async searchVenues(search: VenueSearch): Promise<VenueOffer[]> {
    const { firstDay, lastDay } = search.days;
    const res = await this.transport.request({
      method: 'GET',
      path: '/venues',
      query: {
        from: firstDay,
        to: lastDay,
        days: HttpPlacesClient.countDays(firstDay, lastDay),
        minCapacity: search.minCapacity,
        city: search.city,
      },
    });
    this.expectStatus(res, [200]);
    return this.parse(venueListSchema, res).map((v) => ({
      venue: HttpPlacesClient.toVenue(v),
      rating: v.rating ?? null,
    }));
  }

  async book(order: BookingOrder): Promise<string> {
    const res = await this.transport.request({
      method: 'POST',
      path: '/bookings',
      body: {
        venueId: order.venueId,
        eventId: order.eventId,
        firstDay: order.days.firstDay,
        lastDay: order.days.lastDay,
        ...(order.replacesBookingId !== undefined
          ? { replacesBookingId: order.replacesBookingId }
          : {}),
      },
    });
    if (res.status === 409 || res.status === 422) throw HttpPlacesClient.refusal(res);
    this.expectStatus(res, [201]);
    return this.parse(bookingCreatedSchema, res).bookingId;
  }

  async cancelBooking(bookingId: string): Promise<void> {
    const res = await this.transport.request({
      method: 'DELETE',
      path: `/bookings/${encodeURIComponent(bookingId)}`,
    });
    this.expectStatus(res, [200, 204, 404]);
  }

  async findCurrentBooking(eventId: string): Promise<CurrentBooking | null> {
    const res = await this.transport.request({
      method: 'GET',
      path: '/bookings',
      query: { eventId },
    });
    this.expectStatus(res, [200]);
    const first = this.parse(bookingListSchema, res)[0];
    return first ? { bookingId: first.bookingId, venueId: first.venueId } : null;
  }

  private static toVenue(v: WireVenue): Venue {
    return Venue.of({ placeId: v.venueId, name: v.name, city: v.city, capacity: v.capacity });
  }

  /** Whole days from firstDay to lastDay, both included (`YYYY-MM-DD` read as UTC dates). */
  private static countDays(firstDay: string, lastDay: string): number {
    const diff = Date.parse(lastDay) - Date.parse(firstDay);
    return Math.round(diff / HttpPlacesClient.DAY_MS) + 1;
  }

  private static refusal(res: HttpResponse): PlacesRefusedError {
    const kind = res.status === 409 ? 'conflict' : 'unprocessable';
    const parsed = problemSchema.safeParse(res.body);
    const problem = parsed.success ? parsed.data : {};
    // RFC 9457: a missing type, or "about:blank", means no problem-specific code.
    const code =
      problem.type && problem.type !== 'about:blank'
        ? (problem.type.split(/[/:]/).filter(Boolean).pop() ?? HttpPlacesClient.DEFAULT_CODE)
        : HttpPlacesClient.DEFAULT_CODE;
    const detail = problem.detail ?? problem.title ?? `Places refused the request (${res.status})`;
    return new PlacesRefusedError(kind, code, detail);
  }

  private expectStatus(res: HttpResponse, allowed: number[]): void {
    if (!allowed.includes(res.status)) {
      throw new DependencyUnavailableError(
        HttpPlacesClient.DEPENDENCY,
        new Error(`unexpected status ${res.status}`),
      );
    }
  }

  private parse<T extends z.ZodType>(schema: T, res: HttpResponse): z.infer<T> {
    const parsed = schema.safeParse(res.body);
    if (!parsed.success) {
      throw new DependencyUnavailableError(HttpPlacesClient.DEPENDENCY, parsed.error);
    }
    return parsed.data;
  }
}
