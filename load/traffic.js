// Demo traffic for the dashboard (scripts/demo.sh traffic [seconds]): a steady mix of 200, 401, 403, 404 and,
// while scripts/demo.sh stops Group 5's Places in the middle third of the run, 503. Runs on the integrated
// system's network against Group 4's Gateway; demo.sh logs in at Group 4 and passes the tokens and the event.
//
// Every call says which status it expects (responseCallback), so `http_req_failed` counts only the surprises:
// the 503s while Places is down. `places_unavailable` is the share of owner reads that got that 503.
import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const GATEWAY = __ENV.GATEWAY || 'http://localhost:8080';
const DURATION = Number(__ENV.DURATION || 60);
const PROMOTER = __ENV.PROMOTER_ID; // the demo promoter, owner of EVENT_ID
const OTHER_PROMOTER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const MISSING_EVENT = '00000000-0000-4000-8000-000000000000';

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
  },
  thresholds: {
    // Latency of the answers we expected (the 503s of the fault phase are excluded).
    'http_req_duration{expected_response:true}': ['p(95)<500'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'p(95)', 'max'],
};

function bearer(t) {
  return { Authorization: `Bearer ${t}` };
}

// The tokens and the event come from scripts/demo.sh (Group 4's /users/login, then createEvent).
export function setup() {
  return { owner: __ENV.OWNER_TOKEN, client: __ENV.CLIENT_TOKEN, eventId: __ENV.EVENT_ID };
}

function get(url, headers, expected, name) {
  return http.get(url, {
    headers,
    responseCallback: http.expectedStatuses(...expected),
    tags: { name },
  });
}

export function traffic({ owner, client, eventId }) {
  const places = `${GATEWAY}/events/${eventId}/places`;

  const ownerRead = get(places, bearer(owner), [200], 'GET /events/{id}/places (owner)');
  check(ownerRead, {
    'owner reads places: 200, or 503 while Places is down': (r) => [200, 503].includes(r.status),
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
      `${GATEWAY}/events/${MISSING_EVENT}/places`,
      bearer(owner),
      [404],
      'GET /events/{id}/places (missing)',
    ),
    {
      'unknown event: 404': (r) => r.status === 404,
    },
  );
  check(get(`${GATEWAY}/promoters/${PROMOTER}`, bearer(owner), [200], 'GET /promoters/{id}'), {
    'promoter profile: 200': (r) => r.status === 200,
  });
  check(
    get(
      `${GATEWAY}/promoters/${OTHER_PROMOTER}`,
      bearer(owner),
      [404],
      'GET /promoters/{id} (missing)',
    ),
    {
      'unknown promoter: 404': (r) => r.status === 404,
    },
  );
  check(get(`${GATEWAY}/events`, {}, [200], 'GET /events'), {
    'public search: 200': (r) => r.status === 200,
  });
}
