/**
 * =====================================================================
 * Shopping Cart Context with Persistent Storage (Feature 7 & Core)
 * Preserves cart items across sessions, logouts, and logins.
 * Syncs seamlessly between LocalStorage and MongoDB backend.
 * =====================================================================
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { api, tokenStore } from '../lib/api';
import { useAuth } from './AuthContext';

const CartContext = createContext(null);
const STORAGE_KEY = 'smartcart.cart.v2';

const TAX_RATE = 0.18; // 18% GST
const FREE_SHIPPING_THRESHOLD = 500; // Free shipping over ₹500
const FLAT_SHIPPING = 50; // ₹50 flat rate

const MAX_QTY_PER_PRODUCT = 5; // Strict customer purchase limit per item

function toLine(product, qty) {
  const stock = product.countInStock !== undefined ? product.countInStock : 99;
  return {
    _id: product._id || product.id,
    title: product.title,
    image: product.image,
    price: Number(product.price),
    brand: product.brand || 'Generic',
    category: product.category || 'General',
    countInStock: stock,
    qty: Math.min(qty, Math.min(MAX_QTY_PER_PRODUCT, stock)),
  };
}

function reducer(state, action) {
  switch (action.type) {
    case 'SET_ITEMS':
      return action.items;

    case 'ADD': {
      const { product, qty } = action;
      const pid = product._id || product.id;
      const existing = state.find((i) => i._id === pid);
      const stock = product.countInStock !== undefined ? product.countInStock : 99;
      const max = Math.min(MAX_QTY_PER_PRODUCT, stock);

      if (existing) {
        return state.map((i) =>
          i._id === pid ? { ...i, qty: Math.min(i.qty + qty, max) } : i
        );
      }
      return [...state, toLine(product, Math.min(qty, max))];
    }

    case 'SET_QTY': {
      return state.map((i) => {
        if (i._id === action.id) {
          const stock = i.countInStock !== undefined ? i.countInStock : 99;
          const max = Math.min(MAX_QTY_PER_PRODUCT, stock);
          const qty = Math.min(Math.max(1, action.qty), max);
          return { ...i, qty };
        }
        return i;
      });
    }

    case 'REMOVE':
      return state.filter((i) => i._id !== action.id);

    case 'CLEAR':
      return [];

    default:
      return state;
  }
}

function readStoredCart(key = `${STORAGE_KEY}.guest`) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeServerCart(cart = []) {
  return (Array.isArray(cart) ? cart : [])
    .filter((item) => item && (item.product?._id || item.product || item._id))
    .map((item) => ({
      _id: item.product?._id || item.product || item._id,
      title: item.title,
      image: item.image,
      price: Number(item.price),
      brand: item.brand || 'Generic',
      category: item.category || 'General',
      countInStock: item.countInStock ?? 99,
      qty: item.qty || 1,
    }));
}

function cartFingerprint(list = []) {
  return JSON.stringify(
    (Array.isArray(list) ? list : []).map((i) => ({
      _id: String(i._id || i.product || ''),
      qty: Number(i.qty) || 1,
    }))
  );
}

export function CartProvider({ children }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?._id || null;
  const storageKey = userId ? `${STORAGE_KEY}.${userId}` : `${STORAGE_KEY}.guest`;

  const [items, dispatch] = useReducer(reducer, undefined, () => readStoredCart(`${STORAGE_KEY}.guest`));
  const [notice, setNotice] = useState(null);
  const [syncVersion, setSyncVersion] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);

  const prevUserIdRef = useRef(undefined);
  const hydratedUserRef = useRef(undefined);
  const lastSyncedHashRef = useRef('');

  // Hydrate strictly user-specific cart upon session start, login, account switch, or logout
  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = userId;

    async function syncOnAuthChange() {
      if (!userId || !tokenStore.get()) {
        hydratedUserRef.current = null;
        lastSyncedHashRef.current = '';
        if (prevUserId) {
          dispatch({ type: 'SET_ITEMS', items: [] });
          try {
            localStorage.removeItem(`${STORAGE_KEY}.guest`);
          } catch {
            /* ignore */
          }
        } else {
          const guestItems = readStoredCart(`${STORAGE_KEY}.guest`);
          dispatch({ type: 'SET_ITEMS', items: guestItems });
        }
        if (!cancelled) {
          setIsSyncing(false);
          setSyncVersion((v) => v + 1);
        }
        return;
      }

      try {
        setIsSyncing(true);
        const { cart } = await api.getCart();
        if (cancelled) return;

        const serverItems = normalizeServerCart(cart);
        const mergedMap = new Map();
        for (const sItem of serverItems) {
          mergedMap.set(String(sItem._id), sItem);
        }

        // Only merge guest items if transitioning directly from guest -> logged in
        if (prevUserId === null || prevUserId === undefined) {
          const guestItems = readStoredCart(`${STORAGE_KEY}.guest`);
          for (const gItem of guestItems) {
            if (gItem?._id && !mergedMap.has(String(gItem._id))) {
              mergedMap.set(String(gItem._id), gItem);
            }
          }
          try {
            localStorage.removeItem(`${STORAGE_KEY}.guest`);
          } catch {
            /* ignore */
          }
        }

        const finalItems = Array.from(mergedMap.values());
        const finalHash = cartFingerprint(finalItems);

        if (finalItems.length !== serverItems.length) {
          await api.syncCart(finalItems).catch(() => {});
        }

        if (!cancelled) {
          lastSyncedHashRef.current = finalHash;
          hydratedUserRef.current = userId;
          dispatch({ type: 'SET_ITEMS', items: finalItems });
          setSyncVersion((v) => v + 1);
        }
      } catch {
        if (!cancelled) {
          const cachedUserItems = readStoredCart(`${STORAGE_KEY}.${userId}`);
          lastSyncedHashRef.current = cartFingerprint(cachedUserItems);
          hydratedUserRef.current = userId;
          dispatch({ type: 'SET_ITEMS', items: cachedUserItems });
        }
      } finally {
        if (!cancelled) setIsSyncing(false);
      }
    }

    syncOnAuthChange();
    return () => {
      cancelled = true;
      setIsSyncing(false);
    };
  }, [userId, authLoading]);

  // Save to user-scoped LocalStorage and sync immediately to MongoDB whenever cart changes
  useEffect(() => {
    if (authLoading) return;

    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
    } catch {
      /* ignore */
    }

    const currentHash = cartFingerprint(items);

    if (!userId || !tokenStore.get()) {
      setSyncVersion((v) => v + 1);
      return;
    }

    if (hydratedUserRef.current !== userId) {
      return;
    }

    if (currentHash === lastSyncedHashRef.current) {
      return;
    }

    let cancelled = false;
    setIsSyncing(true);

    api
      .syncCart(items)
      .then(() => {
        if (!cancelled) {
          lastSyncedHashRef.current = currentHash;
          setSyncVersion((v) => v + 1);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsSyncing(false);
      });

    return () => {
      cancelled = true;
      setIsSyncing(false);
    };
  }, [items, userId, storageKey, authLoading]);

  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(null), 2800);
    return () => clearTimeout(id);
  }, [notice]);

  const addItem = useCallback((product, qty = 1) => {
    dispatch({ type: 'ADD', product, qty });
    setNotice({ title: product.title, at: Date.now() });
  }, []);

  const setQty = useCallback((id, qty) => dispatch({ type: 'SET_QTY', id, qty }), []);
  const removeItem = useCallback((id) => dispatch({ type: 'REMOVE', id }), []);
  const clearCart = useCallback(() => {
    dispatch({ type: 'CLEAR' });
    if (userId && tokenStore.get()) {
      setIsSyncing(true);
      api
        .syncCart([])
        .then(() => {
          lastSyncedHashRef.current = cartFingerprint([]);
        })
        .catch(() => {})
        .finally(() => {
          setIsSyncing(false);
          setSyncVersion((v) => v + 1);
        });
    }
  }, [userId]);
  const dismissNotice = useCallback(() => setNotice(null), []);

  const totals = useMemo(() => {
    const itemsPrice = items.reduce((sum, i) => sum + i.price * i.qty, 0);
    const shippingPrice = itemsPrice === 0 || itemsPrice >= FREE_SHIPPING_THRESHOLD ? 0 : FLAT_SHIPPING;
    const taxPrice = Math.round(itemsPrice * TAX_RATE);
    const totalPrice = itemsPrice + shippingPrice + taxPrice;

    return {
      itemsPrice,
      shippingPrice,
      taxPrice,
      totalPrice,
      freeShippingGap: Math.max(0, FREE_SHIPPING_THRESHOLD - itemsPrice),
    };
  }, [items]);

  const count = useMemo(() => items.reduce((sum, i) => sum + i.qty, 0), [items]);

  const value = useMemo(
    () => ({
      items,
      count,
      totals,
      notice,
      syncVersion,
      isSyncing,
      addItem,
      setQty,
      removeItem,
      clearCart,
      dismissNotice,
      isInCart: (id) => items.some((i) => i._id === id),
    }),
    [items, count, totals, notice, syncVersion, isSyncing, addItem, setQty, removeItem, clearCart, dismissNotice]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside a <CartProvider>');
  return ctx;
}
