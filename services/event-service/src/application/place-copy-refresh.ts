import type { Event } from '../domain/event.js';
import type { Venue } from '../domain/place.js';
import {
  ConcurrencyConflictError,
  DependencyUnavailableError,
  PlacesRefusedError,
} from './errors.js';
import type { ApplicationLogger, FallbackRecorder, PlacesClient, UnitOfWork } from './ports.js';

/** What asking Places for one venue gave: the venue, or the reason there is none. */
type VenueLookup = { venue: Venue } | { failure: unknown };

/**
 * The place copy refresh of the owner reads (spec §2.2, §5.6): getEventDetails by the owner and
 * listMyEvents refresh the stored place name and city from Places (Group 5). If Places is down the
 * stored copy is returned (the fallback), so an owner read never fails because of Places.
 *
 * Rules:
 * - No booking, or the venue has the same name and city: the event is returned unchanged, no write.
 * - The copy changed: the event is reloaded in a transaction, `refreshPlaceCopy` is applied and saved.
 *   No outbox message: the refresh records no domain event.
 * - Places unavailable (timeout, 5xx, open breaker): the stored copy is returned, one warn log and
 *   one fallback counted per event.
 * - Places refuses (unknown venue): the stored copy is returned with a warn log. Not a fallback,
 *   because it is not an outage.
 * - The event was changed by another request while refreshing (version conflict): the loaded event
 *   is returned. Any other save error propagates.
 *
 * Public reads never call this: they show the stored copy.
 *
 * @example
 * // In getEventDetails (owner) and listMyEvents, before mapping the response:
 * const event = await placeCopyRefresh.refresh(loaded);
 * const myEvents = await placeCopyRefresh.refreshAll(page.items);
 */
export class PlaceCopyRefresh {
  static readonly FALLBACK = 'stored-place-copy';

  constructor(
    private readonly places: PlacesClient,
    private readonly unitOfWork: UnitOfWork,
    private readonly fallbacks: FallbackRecorder,
    private readonly logger: ApplicationLogger,
  ) {}

  /** The event with a fresh place copy, or with the stored copy if Places is down. */
  async refresh(event: Event): Promise<Event> {
    const [refreshed] = await this.refreshAll([event]);
    return refreshed ?? event;
  }

  /** `refresh` for each event, each distinct placeId fetched once; the order is kept. */
  async refreshAll(events: Event[]): Promise<Event[]> {
    const lookups = new Map<string, Promise<VenueLookup>>();
    const lookup = (placeId: string): Promise<VenueLookup> => {
      let found = lookups.get(placeId);
      if (!found) {
        found = this.places.getVenue(placeId).then(
          (venue) => ({ venue }),
          (failure: unknown) => ({ failure }),
        );
        lookups.set(placeId, found);
      }
      return found;
    };
    return Promise.all(
      events.map(async (event) => {
        const booking = event.booking;
        if (booking === null) return event;
        return this.apply(event, await lookup(booking.placeId));
      }),
    );
  }

  private async apply(event: Event, lookup: VenueLookup): Promise<Event> {
    if ('failure' in lookup) return this.storedCopy(event, lookup.failure);
    const { venue } = lookup;
    const booking = event.booking;
    if (booking?.placeName === venue.name && booking.city === venue.city) return event;
    try {
      return await this.save(event, venue);
    } catch (err) {
      if (err instanceof ConcurrencyConflictError) return event;
      throw err;
    }
  }

  private save(event: Event, venue: Venue): Promise<Event> {
    return this.unitOfWork.run(async (tx) => {
      const fresh = await tx.events.findById(event.eventId);
      if (fresh === null) return event;
      fresh.refreshPlaceCopy(venue);
      await tx.events.update(fresh);
      return fresh;
    });
  }

  /** Places gave no venue: the event keeps its stored copy; only an outage counts as a fallback. */
  private storedCopy(event: Event, failure: unknown): Event {
    if (failure instanceof DependencyUnavailableError) {
      this.logger.warn(
        { eventId: event.eventId, dependency: 'places' },
        'Places unavailable; returning the stored place copy',
      );
      this.fallbacks.recordFallback('places', PlaceCopyRefresh.FALLBACK);
      return event;
    }
    if (failure instanceof PlacesRefusedError) {
      this.logger.warn(
        { eventId: event.eventId, dependency: 'places', code: failure.code },
        'Places refused the venue; returning the stored place copy',
      );
      return event;
    }
    throw failure;
  }
}
