// Demo traffic for the dashboard (scripts/demo.sh traffic [seconds]): a steady mix of 200, 401, 403, 404 and,
// while Places fails in the middle third of the run, 503. Runs in the `k6` Compose service (profile `load`)
// against the local stack: requests go through our edge, tokens come from the mocks (Group 4's Users stand-in).
//
// Every call says which status it expects (responseCallback), so `http_req_failed` counts only the surprises:
// the 503s of the Places fault phase. `places_unavailable` is the share of owner reads that got that 503.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

const EDGE = __ENV.EDGE || 'http://localhost:8000';
const MOCKS = __ENV.MOCKS || 'http://localhost:4000';
const DURATION = Number(__ENV.DURATION || 60);

// The demo promoter (the `sub` of its token, so the event owner), as in scripts/demo.sh.
const PROMOTER = '3b241101-e2bb-4255-8caf-4136c566a962';
const OTHER_PROMOTER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const MISSING_EVENT = '00000000-0000-4000-8000-000000000000';
// A valid NIF (modulo-11 check digit) used only by the demo promoter.
const PROFILE = { taxId: '245000003', contactEmail: 'promoter@demo.example' };
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const placesUnavailable = new Rate('places_unavailable');

export const options = {
  scenarios: {
    // Two iterations a second, seven requests each: about 14 requests a second.
    traffic: {
      executor: 'constant-arrival-rate',
      exec: 'traffic',
      rate: 2,
      timeUnit: '1s',
      duration: `${DURATION}s`,
      preAllocatedVUs: 10,
      maxVUs: 30,
    },
    'places-fault': {
      executor: 'shared-iterations',
      exec: 'placesFault',
      vus: 1,
      iterations: 1,
      maxDuration: `${DURATION}s`,
    },
  },
  thresholds: {
    // Latency of the answers we expected (the 503s of the fault phase are excluded).
    'http_req_duration{expected_response:true}': ['p(95)<500'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'p(95)', 'max'],
};

function token(roles, sub = PROMOTER) {
  const res = http.post(`${MOCKS}/users/token`, JSON.stringify({ sub, roles }), {
    headers: JSON_HEADERS,
  });
  if (res.status !== 200) throw new Error(`token: mocks answered ${res.status}`);
  return res.json('access_token');
}

function bearer(t) {
  return { Authorization: `Bearer ${t}` };
}

function setFault(mode) {
  http.put(`${MOCKS}/__mock/faults/places`, JSON.stringify({ mode }), { headers: JSON_HEADERS });
  console.log(`[mock] Places -> ${mode}`);
}

// Creates the data the traffic reads: the demo promoter and a DRAFT event on a random future day (so runs
// never clash at the Places mock).
export function setup() {
  const owner = token(['client', 'promoter']);
  const client = token(['client']);

  const reg = http.post(`${EDGE}/promoters`, JSON.stringify(PROFILE), {
    headers: { ...JSON_HEADERS, ...bearer(owner) },
    responseCallback: http.expectedStatuses(201, 409),
  });
  if (reg.status !== 201 && !String(reg.body).includes('already-promoter')) {
    throw new Error(`registerPromoter answered ${reg.status}: ${reg.body}`);
  }

  const day = new Date(Date.now() + (400 + Math.floor(Math.random() * 3000)) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const created = http.post(
    `${EDGE}/events`,
    JSON.stringify({
      title: 'Demo concert',
      description: 'Demo',
      category: 'MUSIC',
      maxTickets: 100,
      startDateTime: `${day}T20:00:00Z`,
      endDateTime: `${day}T23:00:00Z`,
    }),
    {
      headers: { ...JSON_HEADERS, ...bearer(owner) },
      responseCallback: http.expectedStatuses(201),
    },
  );
  if (created.status !== 201)
    throw new Error(`createEvent answered ${created.status}: ${created.body}`);

  return { owner, client, eventId: created.json('eventId') };
}

function get(url, headers, expected, name) {
  return http.get(url, {
    headers,
    responseCallback: http.expectedStatuses(...expected),
    tags: { name },
  });
}

export function traffic({ owner, client, eventId }) {
  const places = `${EDGE}/events/${eventId}/places`;

  const ownerRead = get(places, bearer(owner), [200], 'GET /events/{id}/places (owner)');
  check(ownerRead, {
    'owner reads places: 200, or 503 while Places fails': (r) => [200, 503].includes(r.status),
  });
  placesUnavailable.add(ownerRead.status === 503);

  check(get(places, {}, [401], 'GET /events/{id}/places (no token)'), {
    'no token: 401': (r) => r.status === 401,
  });
  check(get(places, bearer(client), [403], 'GET /events/{id}/places (client)'), {
    'client role: 403': (r) => r.status === 403,
  });
  check(
    get(
      `${EDGE}/events/${MISSING_EVENT}/places`,
      bearer(owner),
      [404],
      'GET /events/{id}/places (missing)',
    ),
    {
      'unknown event: 404': (r) => r.status === 404,
    },
  );
  check(get(`${EDGE}/promoters/${PROMOTER}`, bearer(owner), [200], 'GET /promoters/{id}'), {
    'promoter profile: 200': (r) => r.status === 200,
  });
  check(
    get(
      `${EDGE}/promoters/${OTHER_PROMOTER}`,
      bearer(owner),
      [404],
      'GET /promoters/{id} (missing)',
    ),
    {
      'unknown promoter: 404': (r) => r.status === 404,
    },
  );
  check(get(`${EDGE}/events`, {}, [200], 'GET /events'), {
    'public search: 200': (r) => r.status === 200,
  });
}

// Places fails during the middle third of the run: the breaker opens and the owner reads answer 503.
export function placesFault() {
  sleep(DURATION / 3);
  setFault('fail');
  sleep(DURATION / 3);
  setFault('ok');
}

// Resets Places at the end of a normal run (scripts/demo.sh also resets it if the run is interrupted).
export function teardown() {
  setFault('ok');
}
