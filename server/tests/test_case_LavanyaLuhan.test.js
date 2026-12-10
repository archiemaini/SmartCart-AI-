import { jest } from '@jest/globals';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';

// ---------------------------------------------------------------------------
// In-memory stand-ins for MongoDB collections / external APIs (no DB or network)
// ---------------------------------------------------------------------------
const productsStore = [];
const usersStore = [
  { _id: 'user_1', name: 'Lavanya', email: 'lavanya@smartcart.in', role: 'user', cart: [] },
  { _id: 'user_2', name: 'Shopper', email: 'shopper@smartcart.in', role: 'user', cart: [{ title: 'Boat Rockerz 255', qty: 1 }] },
];

function matchesFilter(p, filter = {}) {
  if (filter.price && filter.price.$lte !== undefined && p.price > filter.price.$lte) return false;
  return true;
}

const mockProductModel = {
  find: jest.fn((filter = {}) => {
        const rows = productsStore.filter((p) => matchesFilter(p, filter));
    const chain = {
      select: () => chain,
      limit: () => chain,
      lean: async () => rows,
    };
    return chain;
  }),
  findOne: jest.fn(() => ({ lean: async () => null })),
  distinct: jest.fn(async () => []),
};

const mockUserModel = {
  findById: jest.fn((id) => {
    const found = usersStore.find((u) => String(u._id) === String(id)) || null;
    const q = Promise.resolve(found);
    q.select = () => q;
    q.populate = () => q;
    q.lean = async () => found;
    return q;
  }),
};

const searchAmazonAndPersistMock = jest.fn(async () => ({ products: [] }));

await jest.unstable_mockModule('../models/Product.js', () => ({ default: mockProductModel }));
await jest.unstable_mockModule('../models/User.js', () => ({ default: mockUserModel }));
await jest.unstable_mockModule('../services/amazonSearchService.js', () => ({
  searchAmazonAndPersist: searchAmazonAndPersistMock,
}));
await jest.unstable_mockModule('../services/openRouterService.js', () => ({
  callOpenRouter: jest.fn(async () => null),
  parseJSONFromLLM: jest.fn(() => null),
  generateProductsForQuery: jest.fn(async () => []),
}));

const {
  generateEmbedding,
  cosineSimilarity,
  extractPriceConstraint,
  extractProductSearchPhrase,
} = await import('../services/ragService.js');
const { default: chatRoutes } = await import('../routes/chat.js');
const { default: recommendationRoutes } = await import('../routes/recommendations.js');

const app = express();
app.use(express.json());
app.use('/api/chat', chatRoutes);
app.use('/api/recommendations', recommendationRoutes);

const JWT_SECRET = process.env.JWT_SECRET || 'smartcart_secret_key_2026';
const userToken = jwt.sign({ id: 'user_1' }, JWT_SECRET);
const cartUserToken = jwt.sign({ id: 'user_2' }, JWT_SECRET);

const headphone = (n, price, rating = 4.2) => ({
  _id: `h${n}`,
  title: `Boat Wireless Headphones Model ${n}`,
  brand: 'Boat',
  category: 'Audio & Wearables',
  description: 'Over-ear wireless headphones with deep bass',
  tags: ['headphones', 'wireless'],
  price,
  mrp: Math.round(price * 1.5),
  rating,
  numReviews: 100 + n,
  countInStock: 10,
});

describe('SmartCart AI Features Tests (test_case_LavanyaLuhan)', () => {
  beforeEach(() => {
    productsStore.length = 0;
    delete process.env.GEMINI_API_KEY;
    delete process.env.RAINFOREST_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    jest.clearAllMocks();
  });

  test('Test Case 1: Local embedding is a 64-D unit vector, deterministic, and ranks related text above unrelated text', async () => {
    const a = await generateEmbedding('wireless bluetooth headphones');
    const again = await generateEmbedding('wireless bluetooth headphones');
    const related = await generateEmbedding('bluetooth wireless headphone with mic');
    const unrelated = await generateEmbedding('cotton kitchen towel set');

    expect(a).toHaveLength(64);
    expect(Math.sqrt(a.reduce((s, v) => s + v * v, 0))).toBeCloseTo(1, 3);
    expect(again).toEqual(a);

    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 3);
    expect(cosineSimilarity(a, related)).toBeGreaterThan(cosineSimilarity(a, unrelated));
    expect(cosineSimilarity(a, [1, 2, 3])).toBe(0); // length mismatch is rejected
  });

  test('Test Case 2: Budget and product phrase are extracted correctly from natural-language queries', () => {
    expect(extractPriceConstraint('show me laptops under 50000')).toBe(50000);
    expect(extractPriceConstraint('phones within 60k')).toBe(60000);
    expect(extractPriceConstraint('shoes below ₹2,500')).toBe(2500);
    expect(extractPriceConstraint('less than 1500 earphones')).toBe(1500);
    expect(extractPriceConstraint('show me a laptop')).toBeNull();

    expect(extractProductSearchPhrase('Show me a good laptop under ₹50,000')).toBe('laptop');
    expect(extractProductSearchPhrase('suggest wireless mouse under 800')).toBe('wireless mouse');
    expect(extractProductSearchPhrase('please')).toBe('please'); // never returns an empty phrase
  });

  test('Test Case 3: POST /api/chat rejects empty messages and returns matching products with the parsed budget', async () => {
    const emptyRes = await request(app).post('/api/chat').send({ message: '   ' });
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.message).toMatch(/Message is required/);

    const missingRes = await request(app).post('/api/chat').send({});
    expect(missingRes.status).toBe(400);

    productsStore.push(headphone(1, 1500), headphone(2, 1800), headphone(3, 1999));

    const res = await request(app).post('/api/chat').send({ message: 'Show me headphones under 2000' });

    expect(res.status).toBe(200);
    expect(res.body.maxPrice).toBe(2000);
    expect(res.body.products).toHaveLength(3);
    expect(res.body.products.every((p) => p.price <= 2000)).toBe(true);
    expect(res.body.reply).toMatch(/under \*\*₹2,000\*\*/);
    expect(res.body.reply).toMatch(/Boat Wireless Headphones/);
    // 3 local matches are enough, so the live Amazon fallback must NOT be used
    expect(searchAmazonAndPersistMock).not.toHaveBeenCalled();
  });

  test('Test Case 4: Chatbot falls back to live Amazon search when fewer than 3 matches exist, and apologises when nothing is found', async () => {
    productsStore.push(headphone(1, 1500));
    searchAmazonAndPersistMock.mockResolvedValueOnce({
      products: [headphone(7, 900), headphone(8, 1200), headphone(9, 3000)],
    });

    const res = await request(app).post('/api/chat').send({ message: 'headphones under 2000' });

    expect(res.status).toBe(200);
    expect(searchAmazonAndPersistMock).toHaveBeenCalledWith('headphones', 5);
    // budget filter is applied to the live results
    expect(res.body.products.map((p) => p._id)).toEqual(['h7', 'h8']);

    productsStore.length = 0;
    const noneRes = await request(app).post('/api/chat').send({ message: 'dragon eggs' });
    expect(noneRes.status).toBe(200);
    expect(noneRes.body.products).toEqual([]);
    expect(noneRes.body.reply).toMatch(/couldn't find matching products/i);
  });

  test('Test Case 5: Comparison builds a Markdown table; recommendations return an empty state without cart items', async () => {
    const cheap = { ...headphone(1, 1200, 4.0), _id: 'c1', title: 'Boat Rockerz 255' };
    const costly = { ...headphone(2, 2500, 4.6), _id: 'c2', title: 'JBL Tune 760' };

    const cmpRes = await request(app)
      .post('/api/chat')
      .send({ message: 'compare these', history: [cheap, costly] });

    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.isComparison).toBe(true);
    expect(cmpRes.body.products).toHaveLength(2);
    expect(cmpRes.body.reply).toMatch(/Side-by-Side Product Comparison/);
    expect(cmpRes.body.reply).toMatch(/\*\*Value Pick:\*\* \*\*Boat Rockerz 255\*\*/);
    expect(cmpRes.body.reply).toMatch(/\*\*JBL Tune 760\*\* carries higher customer ratings/);

    // Guest with no cart or searches -> empty state
    const guestRes = await request(app).post('/api/recommendations').send({});
    expect(guestRes.status).toBe(200);
    expect(guestRes.body.signalSource).toBe('none');
    expect(guestRes.body.hasCartItems).toBe(false);
    expect(guestRes.body.topPicks).toEqual([]);
    expect(guestRes.body.message).toMatch(/^Search for products or add items/);

    // Logged-in user with an empty cart -> personalised empty-state message
    const userRes = await request(app)
      .get('/api/recommendations')
      .set('Authorization', `Bearer ${userToken}`);
    expect(userRes.status).toBe(200);
    expect(userRes.body.signalSource).toBe('none');
    expect(userRes.body.message).toMatch(/^Your cart is empty/);

    // cartEmpty flag (sent by the app right after the cart is cleared) ignores a stale saved cart
    const clearedRes = await request(app)
      .post('/api/recommendations')
      .set('Authorization', `Bearer ${cartUserToken}`)
      .send({ cartEmpty: true });
    expect(clearedRes.status).toBe(200);
    expect(clearedRes.body.signalSource).toBe('none');
    expect(clearedRes.body.hasCartItems).toBe(false);
  });
});