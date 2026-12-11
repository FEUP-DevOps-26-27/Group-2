import { Router } from 'express';

const AVERAGE = 4.2;

function reviews(eventId: string) {
  const base = {
    eventId,
    target: 'EVENT',
    venueId: null,
    updatedAt: null,
  };
  return [
    {
      ...base,
      reviewId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      userId: 'c1111111-1111-4111-8111-111111111111',
      rating: 5,
      content: 'Great night',
      createdAt: '2027-01-10T12:00:00Z',
    },
    {
      ...base,
      reviewId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      userId: 'c2222222-2222-4222-8222-222222222222',
      rating: 3,
      content: null,
      createdAt: '2027-01-11T09:30:00Z',
    },
  ];
}

/** Group 1 (Reviews): the same fixed rating and two reviews for every event. */
export function reviewsRouter(): Router {
  const router = Router();
  router.get('/api/v1/ratings/events/:eventId', (req, res) => {
    res.json({
      eventId: req.params.eventId,
      average: AVERAGE,
      count: 2,
      distribution: { '1': 0, '2': 0, '3': 1, '4': 0, '5': 1 },
      stampedAt: '2027-01-11T09:30:00Z',
    });
  });
  router.get('/api/v1/reviews', (req, res) => {
    const { eventId, target } = req.query;
    res.json(typeof eventId === 'string' && target === 'EVENT' ? reviews(eventId) : []);
  });
  return router;
}
