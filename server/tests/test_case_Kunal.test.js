import { jest } from '@jest/globals';
import crypto from 'crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';

// In-memory stores simulating MongoDB collections
const productsStore = [];
const ordersStore = [];
const usersStore = [
  { _id: 'user_1', name: 'Normal User', email: 'user@smartcart.in', role: 'user' },
  { _id: 'admin_1', name: 'Kunal Admin', email: 'admin@smartcart.in', role: 'admin' },
];
let idSeq = 1;

function makeQuery(doc) {
  const promise = Promise.resolve(doc);
  promise.select = () => promise;
  promise.populate = () => promise;
  return promise;
}

function matchesFilter(product, filter = {}) {
  if (filter.category) {
    if (typeof filter.category === 'string' && product.category !== filter.category) return false;
    if (filter.category.$in && !filter.category.$in.includes(product.category)) return false;
    if (filter.category.$nin && filter.category.$nin.includes(product.category)) return false;
  }
  if (filter.price) {
    if (filter.price.$gte !== undefined && product.price < filter.price.$gte) return false;
    if (filter.price.$lte !== undefined && product.price > filter.price.$lte) return false;
  }
  return true;
}

function applySort(list, sortOptions = {}) {
  const copy = [...list];
  if (sortOptions.price === 1) return copy.sort((a, b) => a.price - b.price);
  if (sortOptions.price === -1) return copy.sort((a, b) => b.price - a.price);
  if (sortOptions.rating === -1) return copy.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  if (sortOptions.createdAt === -1) return copy.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return copy.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}

const mockProductModel = {
  find: jest.fn((filter = {}) => {
    const filtered = productsStore.filter((p) => matchesFilter(p, filter));
    return {
      sort: (sortOptions = {}) => {
        const sorted = applySort(filtered, sortOptions);
        return { lean: async () => sorted };
      },
      select: () => ({ lean: async () => filtered }),
      limit: async (n) => filtered.slice(0, n),
    };
  }),
  findById: jest.fn((id) => {
    const found = productsStore.find((p) => String(p._id) === String(id)) || null;
    return makeQuery(found);
  }),
  create: jest.fn(async (data) => {
    const doc = {
      _id: data._id || `prod_${idSeq++}`,
      createdAt: data.createdAt || new Date(),
      ...data,
    };
    productsStore.push(doc);
    return doc;
  }),
  findByIdAndUpdate: jest.fn(async (id, update = {}) => {
    const product = productsStore.find((p) => String(p._id) === String(id));
    if (!product) return null;
    if (update.$inc && update.$inc.countInStock !== undefined) {
      product.countInStock += update.$inc.countInStock;
    }
    if (update.countInStock !== undefined) {
      product.countInStock = update.countInStock;
    }
    return product;
  }),
  findByIdAndDelete: jest.fn(async (id) => {
    const idx = productsStore.findIndex((p) => String(p._id) === String(id));
    if (idx === -1) return null;
    const [removed] = productsStore.splice(idx, 1);
    return removed;
  }),
};

const mockOrderModel = {
  findById: jest.fn((id) => {
    const found = ordersStore.find((o) => String(o._id) === String(id)) || null;
    return makeQuery(found);
  }),
};

const mockUserModel = {
  findById: jest.fn((id) => {
    const found = usersStore.find((u) => String(u._id) === String(id)) || null;
    return makeQuery(found);
  }),
};

await jest.unstable_mockModule('../models/Product.js', () => ({ default: mockProductModel }));
await jest.unstable_mockModule('../models/Order.js', () => ({ default: mockOrderModel }));
await jest.unstable_mockModule('../models/User.js', () => ({ default: mockUserModel }));
await jest.unstable_mockModule('../services/emailService.js', () => ({
  sendOrderConfirmationEmail: jest.fn(async () => ({ success: true })),
}));

const { classifyProduct, isValidShoppingQuery, deduplicateProducts } = await import(
  '../services/catalogClassifier.js'
);
const { default: productRoutes } = await import('../routes/products.js');
const { default: paymentRoutes } = await import('../routes/payment.js');

const app = express();
app.use(express.json());
app.use('/api/products', productRoutes);
app.use('/api/payment', paymentRoutes);

const JWT_SECRET = process.env.JWT_SECRET || 'smartcart_secret_key_2026';
const userToken = jwt.sign({ id: 'user_1' }, JWT_SECRET);
const adminToken = jwt.sign({ id: 'admin_1' }, JWT_SECRET);

describe('SmartCart Product & Payment Tests (test_case_Kunal)', () => {
  beforeEach(() => {
    productsStore.length = 0;
    ordersStore.length = 0;
    idSeq = 1;
    delete process.env.RAZORPAY_KEY_ID;

    delete process.env.RAZORPAY_KEY_SECRET;
    jest.clearAllMocks();
  });

  test('Test Case 1: Catalog Classifier normalizes categories, validates queries, and deduplicates titles', () => {
    expect(classifyProduct({ title: 'Lenovo IdeaPad Slim 3 Laptop' }).category).toBe('Computers & Accessories');
    expect(classifyProduct({ title: 'Silicone Mobile Cover for iPhone 15' }).category).toBe('Mobile Accessories');

    expect(isValidShoppingQuery('wireless mouse')).toBe(true);
    expect(isValidShoppingQuery('12345')).toBe(false);

    const unique = deduplicateProducts([
      { _id: '1', title: 'Boat Rockerz 450' },
      { _id: '2', title: 'Boat Rockerz 450!' },
    ]);
    expect(unique).toHaveLength(1);
  });

  test('Test Case 2: GET /api/products filters by category and price range and sorts ascending', async () => {
    productsStore.push(
      { _id: 'p1', title: 'Smart Watch', category: 'Electronics', price: 3500, createdAt: new Date('2026-01-01') },
      { _id: 'p2', title: 'Bluetooth Speaker', category: 'Electronics', price: 1500, createdAt: new Date('2026-01-02') },
      { _id: 'p3', title: 'DSLR Camera', category: 'Electronics', price: 45000, createdAt: new Date('2026-01-03') },
      { _id: 'p4', title: 'Cotton T-Shirt', category: 'Fashion & Apparel', price: 1200, createdAt: new Date('2026-01-04') }
    );

    const res = await request(app).get('/api/products?category=Electronics&minPrice=1000&maxPrice=5000&sort=price-asc');

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.products.map((p) => p.title)).toEqual(['Bluetooth Speaker', 'Smart Watch']);
  });

  test('Test Case 3: Admin-only POST /api/products creates product with 25% default MRP and DELETE removes it', async () => {
    // Non-admin user is blocked by adminOnly middleware
    const forbiddenRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ title: 'Test Item', category: 'Electronics', price: 1000, imageUrl: 'https://example.com/img.png' });
    expect(forbiddenRes.status).toBe(403);

    // Admin missing required fields gets 400
    const badRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'No Image Product', category: 'Electronics', price: 1000 });
    expect(badRes.status).toBe(400);

    // Admin creates valid product (default mrp = price * 1.25)
    const createRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Mechanical Keyboard',
        category: 'Computers & Accessories',
        price: 2000,
        imageUrl: 'https://example.com/kb.png',
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.product.mrp).toBe(2500);

    // Admin deletes created product, and deleting again returns 404
    const createdId = createRes.body.product._id;
    const delRes = await request(app)
      .delete(`/api/products/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);

    const notFoundRes = await request(app)
      .delete(`/api/products/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(notFoundRes.status).toBe(404);
  });

  test('Test Case 4: POST /api/payment/create-order validates INR amount and converts it to paise', async () => {
    const noAuthRes = await request(app).post('/api/payment/create-order').send({ amount: 499 });
    expect(noAuthRes.status).toBe(401);

    const invalidRes = await request(app)
      .post('/api/payment/create-order')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ amount: 0 });
    expect(invalidRes.status).toBe(400);

    const validRes = await request(app)
      .post('/api/payment/create-order')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ amount: 499, orderId: 'ord_101' });

    expect(validRes.status).toBe(200);
    expect(validRes.body.currency).toBe('INR');
    expect(validRes.body.amount).toBe(49900);
  });

  test('Test Case 5: POST /api/payment/verify rejects invalid HMAC signature and deducts stock on valid payment', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_kunal_123';
    process.env.RAZORPAY_KEY_SECRET = 'kunal_secret_key';

    productsStore.push({ _id: 'prod_stock', title: 'USB-C Hub', countInStock: 10 });
    const order = {
      _id: 'ord_202',
      items: [{ product: 'prod_stock', qty: 2 }],
      shippingAddress: {},
      paymentStatus: 'Pending',
      status: 'Pending',
      isPaid: false,
      stockDeducted: false,
      save: jest.fn(async function () {
        return this;
      }),
    };
    ordersStore.push(order);

    // 1. Invalid signature must fail with 400 and keep stock untouched
    const failRes = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        orderId: 'ord_202',
        razorpay_order_id: 'order_rzp_1',
        razorpay_payment_id: 'pay_rzp_1',
        razorpay_signature: 'wrong_signature',
      });

    expect(failRes.status).toBe(400);
    expect(order.paymentStatus).toBe('Failed');
    expect(productsStore[0].countInStock).toBe(10);

    // 2. Valid HMAC-SHA256 signature confirms order and deducts 2 from stock
    const validSignature = crypto
      .createHmac('sha256', 'kunal_secret_key')
      .update('order_rzp_1|pay_rzp_1')
      .digest('hex');

    const okRes = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        orderId: 'ord_202',
        razorpay_order_id: 'order_rzp_1',
        razorpay_payment_id: 'pay_rzp_1',
        razorpay_signature: validSignature,
      });

    expect(okRes.status).toBe(200);
    expect(order.isPaid).toBe(true);
    expect(order.paymentStatus).toBe('Completed');
    expect(order.status).toBe('Confirmed');
    expect(productsStore[0].countInStock).toBe(8);
  });
});
