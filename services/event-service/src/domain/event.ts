import {
  EventCancelled,
  EventCompleted,
  EventPlaceChanged,
  EventPostponed,
  EventPublished,
  EventUpdated,
  type EventDomainEvent,
} from './domain-events.js';
import {
  EventDetails,
  type EditFacts,
  type EditRequirements,
  type EventCategoryValue,
  type EventEdit,
} from './event-details.js';
import { CancellationReason, EventLifecycle, type EventStatus } from './event-lifecycle.js';
import { EventSchedule } from './event-schedule.js';
import {
  EventAlreadyStartedError,
  InvalidEventDataError,
  NoPlaceBookedError,
  NotEventOwnerError,
} from './errors.js';
import { PlaceBooking, type BookingCancellation, type Venue } from './place.js';

/** Flat, primitive form of an event, column by column as stored in the `event` table. */
export interface EventSnapshot {
  eventId: string;
  promoterId: string;
  title: string;
  description: string;
  category: EventCategoryValue;
  minAge: number | null;
  maxTickets: number;
  status: EventStatus;
  placeId: string | null;
  reservationId: string | null;
  placeName: string | null;
  city: string | null;
  startDateTime: Date;
  endDateTime: Date;
  /** Optimistic concurrency: the repository saves only if the stored version still matches. */
  version: number;
}

export type BookingCancelledOutcome = 'ignored' | 'place-released' | 'cancelled';

/**
 * Aggregate root: Event (spec §1.3).
 *
 * Every business operation of spec §2.3 is a method that checks its rules AND applies the
 * change, so the event can only change through them. Operations that other groups must hear
 * about record a domain event (`pullDomainEvents()`). The status follows `EventLifecycle`.
 *
 * The aggregate never does I/O. Use cases fetch what it needs from other groups (venue capacity,
 * tickets sold, a booking id), pass it in, then save the event and its events in one
 * transaction (transactional outbox, spec §4.3).
 *
 * Invariant: only a DRAFT can be without a place (publishing requires one).
 */
export class Event {
  private recorded: EventDomainEvent[] = [];

  private constructor(
    readonly eventId: string,
    readonly promoterId: string,
    private _details: EventDetails,
    private _schedule: EventSchedule,
    private _booking: PlaceBooking | null,
    private _status: EventStatus,
    readonly version: number,
  ) {
    if (_status !== 'DRAFT' && _booking === null) {
      throw new Error(`Event ${eventId}: a ${_status} event must have a booked place`);
    }
  }

  // ================================================================== factory / persistence

  /** createEvent (spec §2.3): a DRAFT without a place, starting in the future. */
  static create(props: {
    eventId: string;
    promoterId: string;
    details: EventDetails;
    schedule: EventSchedule;
    now: Date;
  }): Event {
    if (!props.schedule.startsAfter(props.now)) {
      throw new InvalidEventDataError('start-in-past', 'startDateTime must be in the future');
    }
    return new Event(
      props.eventId,
      props.promoterId,
      props.details,
      props.schedule,
      null,
      'DRAFT',
      0,
    );
  }

  /** Rebuilds an event loaded from the database. */
  static fromSnapshot(s: EventSnapshot): Event {
    const booking =
      s.placeId !== null && s.reservationId !== null
        ? PlaceBooking.of({
            placeId: s.placeId,
            reservationId: s.reservationId,
            placeName: s.placeName ?? '',
            city: s.city ?? '',
          })
        : null;
    return new Event(
      s.eventId,
      s.promoterId,
      EventDetails.create(s),
      EventSchedule.create(s.startDateTime, s.endDateTime),
      booking,
      s.status,
      s.version,
    );
  }

  toSnapshot(): EventSnapshot {
    return {
      eventId: this.eventId,
      promoterId: this.promoterId,
      title: this._details.title,
      description: this._details.description,
      category: this._details.category.value,
      minAge: this._details.minimumAge?.years ?? null,
      maxTickets: this._details.ticketLimit.value,
      status: this._status,
      placeId: this._booking?.placeId ?? null,
      reservationId: this._booking?.reservationId ?? null,
      placeName: this._booking?.placeName ?? null,
      city: this._booking?.city ?? null,
      startDateTime: this._schedule.startDateTime,
      endDateTime: this._schedule.endDateTime,
      version: this.version,
    };
  }

  /** Domain events recorded since the last call, oldest first. */
  pullDomainEvents(): EventDomainEvent[] {
    const events = this.recorded;
    this.recorded = [];
    return events;
  }

  // ================================================================== reads

  get status(): EventStatus {
    return this._status;
  }
  get details(): EventDetails {
    return this._details;
  }
  get schedule(): EventSchedule {
    return this._schedule;
  }
  /** placeId, reservationId, placeName and city, set together once a place is booked. */
  get booking(): PlaceBooking | null {
    return this._booking;
  }
  /** Current Group 5 booking id: replacesBookingId of a Rebooking, or DELETE /bookings/{id}. */
  get reservationId(): string | null {
    return this._booking?.reservationId ?? null;
  }

  isFinal(): boolean {
    return EventLifecycle.isFinal(this._status);
  }

  /** "Owner" means event.promoterId equals the user id (`sub`) of the verified token (spec §2). */
  isOwnedBy(userId: string | undefined): boolean {
    return userId !== undefined && userId === this.promoterId;
  }

  assertOwnedBy(userId: string | undefined): void {
    if (!this.isOwnedBy(userId)) throw new NotEventOwnerError();
  }

  /** getEventDetails: a DRAFT is only visible to its owner (spec §2.2). */
  isVisibleTo(userId: string | undefined): boolean {
    return EventLifecycle.isPublic(this._status) || this.isOwnedBy(userId);
  }

  // ================================================================== deleteEvent

  /** deleteEvent: only a DRAFT is deleted (a draft is never cancelled, spec §1.2). */
  assertCanBeDeleted(): void {
    EventLifecycle.assertAllows('delete', this._status);
  }

  // ================================================================== updateEvent

  /** updateEvent state precondition (DRAFT or PUBLISHED), checked before Groups 3 and 5 are called. */
  assertCanBeUpdated(): void {
    EventLifecycle.assertAllows('update', this._status);
  }

  /** Step 1: which facts the use case must fetch from Groups 5 and 3 for this edit. */
  editRequirements(edit: EventEdit): EditRequirements {
    const current = this._details.ticketLimit;
    const next = edit.details.ticketLimit;
    const placeChanges = edit.changesPlaceOf(this._booking);
    const hasPlaceAfterEdit = placeChanges || this._booking !== null;
    const onSale = EventLifecycle.isOnSale(this._status);
    return {
      placeChanges,
      placeCapacity: hasPlaceAfterEdit && (placeChanges || !next.equals(current)),
      ticketsSold: onSale && (placeChanges || next.isLowerThan(current)),
    };
  }

  /**
   * Step 2: checks the edit without changing anything: DRAFT or PUBLISHED, maxTickets ≤ capacity
   * of the (new) place, and ≥ tickets sold while on sale. Runs before a new place is booked, so
   * violations fail with 409 before Group 5 is called (spec §4.3).
   */
  checkEdit(edit: EventEdit, facts: EditFacts): void {
    EventLifecycle.assertAllows('update', this._status);
    const needs = this.editRequirements(edit);
    const limit = edit.details.ticketLimit;
    if (needs.placeCapacity) {
      limit.assertFitsIn(Event.required(facts.placeCapacity, 'placeCapacity'));
    }
    if (needs.ticketsSold) {
      limit.assertCovers(Event.required(facts.ticketsSold, 'ticketsSold'));
    }
  }

  /**
   * Step 3 (updateEvent): applies the edit. If the place changes, `newBooking` is the booking
   * Group 5 just accepted. While on sale, a new place is announced with EventPlaceChanged; a new
   * title or maxTickets without a new place is announced with EventUpdated.
   */
  changeDetails(edit: EventEdit, facts: EditFacts, newBooking?: PlaceBooking): void {
    this.checkEdit(edit, facts);
    const placeChanges = edit.changesPlaceOf(this._booking);
    if (placeChanges && (newBooking === undefined || !newBooking.isAt(edit.placeId ?? ''))) {
      throw new Error(
        'changeDetails: the place changes but no booking for the new place was given',
      );
    }

    const previousPlaceId = this._booking?.placeId ?? null;
    const previous = this._details;
    this._details = edit.details;
    if (!placeChanges || !newBooking) {
      const announced =
        previous.title !== edit.details.title ||
        !previous.ticketLimit.equals(edit.details.ticketLimit);
      if (announced && EventLifecycle.isOnSale(this._status)) {
        this.recorded.push(
          new EventUpdated({
            eventId: this.eventId,
            title: edit.details.title,
            maxTickets: edit.details.ticketLimit.value,
          }),
        );
      }
      return;
    }

    this._booking = newBooking;
    if (EventLifecycle.isOnSale(this._status)) {
      this.recorded.push(
        new EventPlaceChanged({
          eventId: this.eventId,
          previousPlaceId,
          newPlaceId: newBooking.placeId,
          newReservationId: newBooking.reservationId,
          placeName: newBooking.placeName,
          city: newBooking.city,
          maxTickets: this._details.ticketLimit.value,
        }),
      );
    }
  }

  // ================================================================== requestPlaces

  /** requestPlaces precondition (spec §2.3): places are only searched for a DRAFT. */
  assertCanRequestPlaces(): void {
    EventLifecycle.assertAllows('requestPlaces', this._status);
  }

  /** What a venue must hold to be offered: at least maxTickets. */
  get minVenueCapacity(): number {
    return this._details.ticketLimit.value;
  }

  /** The venue is eligible for this event (capacity ≥ maxTickets). */
  canBeHeldAt(venue: Venue): boolean {
    return venue.canHold(this._details.ticketLimit);
  }

  // ================================================================== bookPlace

  /** bookPlace state precondition (DRAFT), checked before Places is called at all. */
  assertCanBookPlace(): void {
    EventLifecycle.assertAllows('bookPlace', this._status);
  }

  /** bookPlace preconditions (spec §2.3), checked before POST /bookings. */
  checkBooking(venue: Venue): void {
    this.assertCanBookPlace();
    venue.assertCanHold(this._details.ticketLimit);
  }

  /** bookPlace: stores the booking Group 5 accepted; a Rebooking replaces the previous one. */
  bookPlace(venue: Venue, reservationId: string): void {
    this.checkBooking(venue);
    this._booking = PlaceBooking.forVenue(venue, reservationId);
  }

  /**
   * Refreshes the copy of the place name and city (owner reads). Returns whether the copy changed.
   * A venue that is not the booked place (for example after a concurrent Rebooking) is ignored.
   */
  refreshPlaceCopy(venue: Pick<Venue, 'placeId' | 'name' | 'city'>): boolean {
    const booking = this._booking;
    if (booking === null || !booking.isAt(venue.placeId) || booking.hasPlaceCopyOf(venue)) {
      return false;
    }
    this._booking = booking.withPlaceCopyFrom(venue);
    return true;
  }

  // ================================================================== publishEvent

  /**
   * publishEvent preconditions that need no venue (DRAFT, a booked place, a start in the future),
   * checked before Places is called.
   */
  checkPublish(now: Date): void {
    EventLifecycle.assertAllows('publish', this._status);
    this.requireBooking();
    if (!this._schedule.startsAfter(now)) throw new EventAlreadyStartedError();
  }

  /** publishEvent (spec §2.3): DRAFT → PUBLISHED, records EventPublished. */
  publish(venue: Venue, now: Date): void {
    this.checkPublish(now);
    const next = EventLifecycle.next('publish', this._status);
    const booking = this.requireBooking();
    venue.assertCanHold(this._details.ticketLimit);

    this._booking = booking.withPlaceCopyFrom(venue);
    this._status = next;
    this.recorded.push(
      new EventPublished({
        eventId: this.eventId,
        promoterId: this.promoterId,
        title: this._details.title,
        category: this._details.category.value,
        minAge: this._details.minimumAge?.years ?? null,
        maxTickets: this._details.ticketLimit.value,
        placeId: booking.placeId,
        reservationId: booking.reservationId,
        startDateTime: this._schedule.startDateTime,
        endDateTime: this._schedule.endDateTime,
      }),
    );
  }

  // ================================================================== postponeEvent

  /** postponeEvent preconditions (spec §2.3), checked before any Rebooking. */
  checkPostpone(newSchedule: EventSchedule, now: Date): void {
    EventLifecycle.assertAllows('postpone', this._status);
    if (!newSchedule.endsAfter(now)) {
      throw new InvalidEventDataError('end-in-past', 'The new endDateTime must be in the future');
    }
  }

  /** A Rebooking is needed only when the booked Lisbon days change, not just the time. */
  needsRebookingFor(newSchedule: EventSchedule): boolean {
    return this._booking !== null && this._schedule.needsRebookingToMoveTo(newSchedule);
  }

  /** postponeEvent: new dates (and booking, after a Rebooking); records EventPostponed. */
  postpone(newSchedule: EventSchedule, now: Date, newReservationId?: string): void {
    this.checkPostpone(newSchedule, now);
    const booking = this.requireBooking();
    if (this.needsRebookingFor(newSchedule) && newReservationId === undefined) {
      throw new Error('postpone: the booked days change but no new reservationId was given');
    }

    const previous = this._schedule;
    this._schedule = newSchedule;
    if (newReservationId !== undefined) {
      this._booking = booking.withReservation(newReservationId);
    }
    this.recorded.push(
      new EventPostponed({
        eventId: this.eventId,
        reservationId: newReservationId ?? booking.reservationId,
        previousStartDateTime: previous.startDateTime,
        previousEndDateTime: previous.endDateTime,
        newStartDateTime: newSchedule.startDateTime,
        newEndDateTime: newSchedule.endDateTime,
      }),
    );
  }

  // ================================================================== cancelEvent

  /** cancelEvent (spec §2.3): PUBLISHED → CANCELLED, records EventCancelled. */
  cancel(reason: CancellationReason): void {
    this._status = EventLifecycle.next('cancel', this._status);
    this.recorded.push(
      new EventCancelled({
        eventId: this.eventId,
        reason: reason.value,
        reservationId: this.reservationId,
      }),
    );
  }

  // ================================================================== completeEvent

  /** The Event Ends job completes PUBLISHED events whose end date has passed. */
  isDueForCompletion(now: Date): boolean {
    return EventLifecycle.allows('complete', this._status) && this._schedule.hasEndedBy(now);
  }

  /** completeEvent, run only by the Event Ends job: PUBLISHED → COMPLETED. */
  complete(now: Date): void {
    const next = EventLifecycle.next('complete', this._status);
    if (!this._schedule.hasEndedBy(now)) {
      throw new InvalidEventDataError('not-ended', 'The event has not ended yet');
    }
    this._status = next;
    // A PUBLISHED event always has a booked place (constructor invariant).
    const placeId = this._booking!.placeId;
    this.recorded.push(
      new EventCompleted({ eventId: this.eventId, placeId, completedAt: new Date(now) }),
    );
  }

  // ================================================================== BookingCancelled

  /**
   * BookingCancelled from Group 5 (spec §4.2). Ignored if this service caused it or it is not
   * the current booking. Otherwise a DRAFT loses its place, a PUBLISHED event is cancelled with
   * reason VENUE_CANCELLED, and final events are not affected.
   */
  handleBookingCancelled(cancellation: BookingCancellation): BookingCancelledOutcome {
    if (cancellation.wasCausedByThisService() || !cancellation.concerns(this._booking)) {
      return 'ignored';
    }
    if (EventLifecycle.allows('cancel', this._status)) {
      this.cancel(CancellationReason.VENUE_CANCELLED);
      return 'cancelled';
    }
    if (EventLifecycle.allows('bookPlace', this._status)) {
      this._booking = null;
      return 'place-released';
    }
    return 'ignored';
  }

  // ================================================================== helpers

  private requireBooking(): PlaceBooking {
    if (!this._booking) throw new NoPlaceBookedError();
    return this._booking;
  }

  /** A missing fact is a bug in the use case (see editRequirements), not a user error. */
  private static required(value: number | undefined, name: string): number {
    if (value === undefined) {
      throw new Error(`${name} is required for this edit (see Event.editRequirements)`);
    }
    return value;
  }
}
