/**
 * =====================================================================
 * Jest + Supertest Suite: SmartCart Authentication (Sign-Up & Login)
 * Author: Arnav Gupta
 * Run: npm test  (from smartcart/server)
 * =====================================================================
 */
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import bcrypt from 'bcrypt';

// In-memory store simulating MongoDB User collection with real bcrypt hashing
const usersStore = [];
let idSeq = 1;

function makeQuery(doc) {
  const promise = Promise.resolve(doc);
  promise.select = () => promise;
  return promise;
}

function hydrateUserDoc(data) {
  const doc = {
    _id: data._id || `507f1f77bcf86cd7994390${String(idSeq++).padStart(2, '0')}`,
    name: data.name,
    email: data.email,
    password: data.password,
    role: data.role || 'user',
    addresses: data.addresses || [],
    cart: data.cart || [],
    mustChangePassword: Boolean(data.mustChangePassword),
    loginOtp: data.loginOtp,
    loginOtpExpires: data.loginOtpExpires,
    createdAt: data.createdAt || new Date(),
    async matchPassword(entered) {
      return bcrypt.compare(entered, this.password);
    },
    async save() {
      if (this.password && !this.password.startsWith('$2b$') && !this.password.startsWith('$2a$')) {
        const salt = await bcrypt.genSalt(10);
        this.password = await bcrypt.hash(this.password, salt);
      }
      const idx = usersStore.findIndex((u) => String(u._id) === String(this._id));
      if (idx >= 0) usersStore[idx] = this;
      else usersStore.push(this);
      return this;
    },
    toPublicJSON() {
      return {
        _id: this._id,
        name: this.name,
        email: this.email,
        role: this.role,
        addresses: this.addresses,
        cart: this.cart,
        mustChangePassword: Boolean(this.mustChangePassword),
        createdAt: this.createdAt,
      };
    },
  };
  return doc;
}

const mockUserModel = {
  findOne: jest.fn((query) => {
    const found = usersStore.find((u) => u.email === query.email) || null;
    return makeQuery(found);
  }),
  findById: jest.fn((id) => {
    const found = usersStore.find((u) => String(u._id) === String(id)) || null;
    return makeQuery(found);
  }),
  create: jest.fn(async (data) => {
    const doc = hydrateUserDoc(data);
    await doc.save();
    return doc;
  }),
};

const sendWelcomeEmailMock = jest.fn(async () => ({ success: true }));
const sendLoginOtpEmailMock = jest.fn(async () => ({ success: true }));
const sendTemporaryPasswordEmailMock = jest.fn(async () => ({ success: true }));

await jest.unstable_mockModule('../models/User.js', () => ({
  default: mockUserModel,
}));

await jest.unstable_mockModule('../services/emailService.js', () => ({
  sendWelcomeEmail: sendWelcomeEmailMock,
  sendLoginOtpEmail: sendLoginOtpEmailMock,
  sendTemporaryPasswordEmail: sendTemporaryPasswordEmailMock,
  getRecentSentEmails: jest.fn(() => []),
}));

const { default: authRoutes } = await import('../routes/auth.js');

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);

describe('SmartCart Authentication Tests (test_case_ArnavGupta)', () => {
  beforeEach(() => {
    usersStore.length = 0;
    idSeq = 1;
    jest.clearAllMocks();
  });

  test('Test Case 1: Successful User Sign-Up returns 201, JWT token, and sends welcome email without password', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Arnav Gupta',
      email: 'arnav.gupta@example.com',
      password: 'StrongPassword123',
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe('arnav.gupta@example.com');
    expect(res.body.user.password).toBeUndefined();
    expect(sendWelcomeEmailMock).toHaveBeenCalledTimes(1);
    expect(sendWelcomeEmailMock).toHaveBeenCalledWith({
      name: 'Arnav Gupta',
      email: 'arnav.gupta@example.com',
    });
    expect(sendWelcomeEmailMock.mock.calls[0][0].password).toBeUndefined();
  });

  test('Test Case 2: Sign-Up rejects disposable/invalid email, short password, and duplicate email with 400', async () => {
    const disposableRes = await request(app).post('/api/auth/register').send({
      name: 'Test User',
      email: 'fake@mailinator.com',
      password: 'Password123',
    });
    expect(disposableRes.status).toBe(400);
    expect(disposableRes.body.message).toMatch(/disposable/i);

    const shortPwRes = await request(app).post('/api/auth/register').send({
      name: 'Test User',
      email: 'valid.user@example.com',
      password: '123',
    });
    expect(shortPwRes.status).toBe(400);
    expect(shortPwRes.body.message).toMatch(/at least 6 characters/i);

    await request(app).post('/api/auth/register').send({
      name: 'First User',
      email: 'duplicate@example.com',
      password: 'Password123',
    });
    const dupRes = await request(app).post('/api/auth/register').send({
      name: 'Second User',
      email: 'duplicate@example.com',
      password: 'Password123',
    });
    expect(dupRes.status).toBe(400);
    expect(dupRes.body.message).toMatch(/already exists/i);
  });

  test('Test Case 3: Successful User Login authenticates password, issues OTP, and verifies JWT token', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'Arnav Gupta',
      email: 'login.user@example.com',
      password: 'MySecretPassword',
    });

    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'login.user@example.com',
      password: 'MySecretPassword',
    });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.otpRequired).toBe(true);
    expect(sendLoginOtpEmailMock).toHaveBeenCalledTimes(1);

    const dispatchedOtp = sendLoginOtpEmailMock.mock.calls[0][0].otp;
    const verifyRes = await request(app).post('/api/auth/verify-login-otp').send({
      email: 'login.user@example.com',
      otp: dispatchedOtp,
    });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.token).toBeTruthy();
    expect(verifyRes.body.user.email).toBe('login.user@example.com');
  });

  test('Test Case 4: Login rejects wrong password with 401 and unregistered email with 404', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'Arnav Gupta',
      email: 'registered@example.com',
      password: 'CorrectPassword1',
    });

    const wrongPwRes = await request(app).post('/api/auth/login').send({
      email: 'registered@example.com',
      password: 'WrongPassword99',
    });
    expect(wrongPwRes.status).toBe(401);
    expect(wrongPwRes.body.token).toBeUndefined();

    const missingUserRes = await request(app).post('/api/auth/login').send({
      email: 'nonexistent@example.com',
      password: 'SomePassword1',
    });
    expect(missingUserRes.status).toBe(404);
    expect(missingUserRes.body.token).toBeUndefined();
  });

  test('Test Case 5: Forgot Password dispatches temporary password, flags mustChangePassword, and resets via change-password', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'Arnav Gupta',
      email: 'forgot.user@example.com',
      password: 'OldPassword123',
    });

    const forgotRes = await request(app).post('/api/auth/forgot-password').send({
      email: 'forgot.user@example.com',
    });
    expect(forgotRes.status).toBe(200);
    expect(sendTemporaryPasswordEmailMock).toHaveBeenCalledTimes(1);

    const tempPassword = sendTemporaryPasswordEmailMock.mock.calls[0][0].tempPassword;
    expect(tempPassword).toBeTruthy();

    // Sign in with the temporary password
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'forgot.user@example.com',
      password: tempPassword,
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.otpRequired).toBe(true);

    const otp = sendLoginOtpEmailMock.mock.calls[0][0].otp;
    const verifyRes = await request(app).post('/api/auth/verify-login-otp').send({
      email: 'forgot.user@example.com',
      otp,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.user.mustChangePassword).toBe(true);

    // Set a new permanent password using the issued JWT token
    const changeRes = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${verifyRes.body.token}`)
      .send({ newPassword: 'BrandNewPassword456' });

    expect(changeRes.status).toBe(200);
    expect(changeRes.body.user.mustChangePassword).toBe(false);
  });
});
