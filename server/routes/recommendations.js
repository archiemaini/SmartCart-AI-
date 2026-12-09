import express from 'express';
import { optionalAuth } from '../middleware/auth.js';
import { getPersonalizedRecommendations } from '../services/recommendationService.js';

const router = express.Router();


router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const userId = req.user?._id || null;
    const recommendations = await getPersonalizedRecommendations(userId);
    res.json(recommendations);
  } catch (error) {
    next(error);
  }
});


router.post('/', optionalAuth, async (req, res, next) => {
  try {
    const userId = req.user?._id || null;
    const forceEmptyCart = Boolean(req.body?.cartEmpty);
    const guestItems = !userId && Array.isArray(req.body?.items) ? req.body.items : null;
    const guestSearchItems = Array.isArray(req.body?.searchItems) ? req.body.searchItems : null;
    const recommendations = await getPersonalizedRecommendations(
      userId,
      guestItems,
      guestSearchItems,
      { forceEmptyCart }
    );
    res.json(recommendations);
  } catch (error) {
    next(error);
  }
});

export default router;
