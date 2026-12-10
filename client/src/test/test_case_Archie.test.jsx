import '@testing-library/jest-dom';
import React from 'react';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mock api module so no real network calls happen during tests
const mockGetMyOrders = jest.fn();
const mockCreateOrder = jest.fn();
const mockSyncCart = jest.fn(() => Promise.resolve({ cart: [] }));
const mockGetCart = jest.fn(() => Promise.resolve({ cart: [] }));

jest.mock('../lib/api', () => ({
  api: {
    getMyOrders: (...args) => mockGetMyOrders(...args),
    createOrder: (...args) => mockCreateOrder(...args),
    syncCart: (...args) => mockSyncCart(...args),
    getCart: (...args) => mockGetCart(...args),
  },
  tokenStore: {
    get: () => null,
    set: jest.fn(),
    clear: jest.fn(),
  },
}));

// Default controllable auth/cart mocks for component tests
let mockCartState = {
  items: [],
  totals: { itemsPrice: 0, shippingPrice: 0, taxPrice: 0, totalPrice: 0 },
  notice: null,
  setQty: jest.fn(),
  removeItem: jest.fn(),
  clearCart: jest.fn(),
  dismissNotice: jest.fn(),
};

let mockAuthState = {
  isAuthenticated: true,
  user: { _id: 'u1', name: 'Archie', email: 'archie@example.com', addresses: [] },
  loading: false,
  addAddress: jest.fn(),
  updateAddress: jest.fn(),
  deleteAddress: jest.fn(),
};

jest.mock('../context/AuthContext', () => ({
  useAuth: () => mockAuthState,
}));

jest.mock('../context/CartContext', () => {
  const actual = jest.requireActual('../context/CartContext');
  return {
    ...actual,
    useCart: () => mockCartState,
  };
});

import CartToast from '../components/CartToast';
import Orders from '../pages/Orders';
import Cart from '../pages/Cart';
import { CartProvider } from '../context/CartContext';

const RealCartContextConsumer = () => {
  // Use real useCart from actual module by reading CartProvider directly via a test harness
  return null;
};

describe('SmartCart Shopping Cart & Checkout Tests (test_case_Archie)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockCartState = {
      items: [],
      totals: { itemsPrice: 0, shippingPrice: 0, taxPrice: 0, totalPrice: 0 },
      notice: null,
      setQty: jest.fn(),
      removeItem: jest.fn(),
      clearCart: jest.fn(),
      dismissNotice: jest.fn(),
    };
  });

  test('Test Case 1 (CartToast.jsx): Displays "Your item" when product has no title', () => {
    mockCartState.notice = { title: '', at: Date.now() };

    render(
      <MemoryRouter>
        <CartToast />
      </MemoryRouter>
    );

    expect(screen.getByText('Added to cart')).toBeInTheDocument();
    expect(screen.getByText('Your item')).toBeInTheDocument();
  });

  test('Test Case 2 (Orders.jsx): Displays "Product" when an order item has no title', async () => {
    mockGetMyOrders.mockResolvedValueOnce({
      orders: [
        {
          _id: '65f1234567890abcdef12345',
          createdAt: new Date().toISOString(),
          totalPrice: 999,
          status: 'Confirmed',
          paymentMethod: 'Cash on Delivery (COD)',
          isPaid: false,
          shippingAddress: {
            fullName: 'Archie',
            mobileNumber: '9876543210',
            houseNo: '12',
            street: 'Sector 17',
            city: 'Chandigarh',
            state: 'Punjab',
            pinCode: '160017',
          },
          items: [
            {
              product: 'p1',
              title: '',
              image: 'https://m.media-amazon.com/images/I/sample.jpg',
              price: 999,
              qty: 1,
            },
          ],
        },
      ],
    });

    render(
      <MemoryRouter>
        <Orders />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Product')).toBeInTheDocument();
    });
  });

  test('Test Case 3 (Orders.jsx): Displays "No orders placed yet" when user has no previous orders', async () => {
    mockGetMyOrders.mockResolvedValueOnce({ orders: [] });

    render(
      <MemoryRouter>
        <Orders />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('No orders placed yet')).toBeInTheDocument();
    });
  });

  test('Test Case 4 (CartContext.jsx): Updating a product quantity correctly updates the cart', async () => {
    const actualCartModule = jest.requireActual('../context/CartContext');
    const RealUseCart = actualCartModule.useCart;

    function CartHarness() {
      const { items, count, addItem, setQty } = RealUseCart();
      return (
        <div>
          <span data-testid="cart-count">{count}</span>
          <span data-testid="item-qty">{items[0]?.qty ?? 0}</span>
          <button
            type="button"
            onClick={() =>
              addItem({ _id: 'prod-1', title: 'Wireless Mouse', price: 499, image: 'img.jpg', countInStock: 10 }, 1)
            }
          >
            Add Item
          </button>
          <button type="button" onClick={() => setQty('prod-1', 4)}>
            Update Qty
          </button>
        </div>
      );
    }

    render(
      <CartProvider>
        <CartHarness />
      </CartProvider>
    );

    await act(async () => {
      fireEvent.click(screen.getByText('Add Item'));
    });
    expect(screen.getByTestId('cart-count')).toHaveTextContent('1');
    expect(screen.getByTestId('item-qty')).toHaveTextContent('1');

    await act(async () => {
      fireEvent.click(screen.getByText('Update Qty'));
    });
    expect(screen.getByTestId('cart-count')).toHaveTextContent('4');
    expect(screen.getByTestId('item-qty')).toHaveTextContent('4');
  });

  test('Test Case 5 (Cart.jsx): Empty cart blocks checkout and displays empty-cart state without calling createOrder', () => {
    mockCartState.items = [];

    render(
      <MemoryRouter>
        <Cart />
      </MemoryRouter>
    );

    expect(screen.getByText('Your cart is empty')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Place|Pay/i })).not.toBeInTheDocument();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });
});
