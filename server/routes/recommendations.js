/**
 * =====================================================================
 * Cart-Only Personalized Product Recommendations API (Feature 4)
 * Returns tailored product recommendations strictly derived from the
 * authenticated user's current shopping cart.
 * =====================================================================
 */
import express from 'express';
import { optionalAuth } from '../middleware/auth.js';
import { getPersonalizedRecommendations } from '../services/recommendationService.js';

const router = express.Router();

/**
 * @route   GET /api/recommendations
 * @desc    Get cart-only personalized product recommendations for the user
 * @access  Public (Tailored strictly from authenticated user's cart; empty state if guest/empty cart)
 */
router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const userId = req.user?._id || null;
    const recommendations = await getPersonalizedRecommendations(userId);
    res.json(recommendations);
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/recommendations
 * @desc    Cart-only recommendations supporting authenticated user's DB cart or guest browser cart
 * @access  Public (Authenticated requests strictly use req.user.cart from MongoDB)
 */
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
