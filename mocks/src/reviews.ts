import { Router } from 'express';

const REVIEWS = [
  {
    reviewId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    rating: 5,
    comment: 'Great night',
    createdAt: '2027-01-10T12:00:00Z',
  },
  {
    reviewId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    rating: 3.4,
    comment: 'Good, a bit crowded',
    createdAt: '2027-01-11T09:30:00Z',
  },
];

/** Group 1 (Reviews): the same fixed rating for every event. */
export function reviewsRouter(): Router {
  const router = Router();
  router.get('/events/:eventId/rating', (req, res) => {
    const summary = { averageRating: 4.2, reviewCount: REVIEWS.length };
    res.json(req.query.includeReviews === 'true' ? { ...summary, reviews: REVIEWS } : summary);
  });
  return router;
}
