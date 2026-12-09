import express from 'express';
import { processChatQuery } from '../services/ragService.js';

const router = express.Router();

router.post('/', async (req, res, next) => {
  try {
    const { message = '', history = [] } = req.body;

    if (!message || !message.trim()) {
      return res.status(400).json({ message: 'Message is required to enter' });
    }

    const response = await processChatQuery(message.trim(), history);

    res.json(response);
  } catch (error) {
    next(error);
  }
});

export default router;
