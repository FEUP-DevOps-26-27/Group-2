# mocks

Fake HTTP APIs of Groups 1 (Reviews), 3 (Tickets) and 5 (Places) for local development and tests. Never deployed.

Not built yet: whoever picks up the mocks issue decides the shape (one process or three, how failures are
simulated). Endpoints to fake:

- Group 5: `GET /venues`, `GET /venues/{venueId}`, `POST /bookings`, `DELETE /bookings/{bookingId}`,
  `GET /bookings?eventId=`
- Group 3: sold-tickets count for an event (pending Q2)
- Group 1: event rating and reviews (pending Q3)

To make it a workspace, add `"mocks"` to `workspaces` in the root `package.json`; CI picks it up automatically.
