/**
 * =====================================================================
 * Cart-Only Personalized Product Recommendations Page (Feature 4)
 * Curated exclusively from the products currently in the user's cart.
 * Updates dynamically whenever cart items or user session changes.
 * =====================================================================
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles,
  ShoppingBag,
  ShoppingCart,
  ArrowRight,
  RefreshCw,
  AlertCircle,
  Layers,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import ProductCard from '../components/ProductCard';

function getBoundedSearchItems() {
  try {
    const raw = localStorage.getItem('smartcart_recent_search_items');
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, 5) : [];
  } catch {
    return [];
  }
}

export default function Recommendations() {
  const { isAuthenticated, user, loading: authLoading } = useAuth();
  const { items: cartItems, syncVersion, isSyncing } = useCart();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedCategory, setSelectedCategory] = useState('All');
  const requestSeqRef = useRef(0);

  const fetchRecommendations = useCallback(async () => {
    const reqId = ++requestSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const res =
        isAuthenticated && cartItems.length > 0
          ? await api.getRecommendations()
          : await api.getCartRecommendations(cartItems, getBoundedSearchItems(), {
              cartEmpty: cartItems.length === 0,
            });
      if (reqId === requestSeqRef.current) {
        setData(res);
      }
    } catch (err) {
      if (reqId === requestSeqRef.current) {
        setError(err.message || 'Failed to load recommendations');
      }
    } finally {
      if (reqId === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [isAuthenticated, cartItems]);

  const cartSignature = cartItems.map((i) => `${i._id}:${i.qty}`).join('|');

  useEffect(() => {
    if (authLoading || isSyncing) return;
    fetchRecommendations();
  }, [user?._id, cartSignature, syncVersion, authLoading, isSyncing, fetchRecommendations]);

  const firstName = user?.name ? user.name.split(' ')[0] : 'Shopper';
  const {
    hasCartItems = false,
    hasSearchSignals = false,
    cartCategories = [],
    cartSummary = [],
    topPicks = [],
    complementaryGroups = [],
    categoryGroups = [],
  } = data || {};
  const hasAnySignal = hasCartItems || hasSearchSignals;
  const availableCategories = categoryGroups.length > 0 ? categoryGroups.map((g) => g.category) : cartCategories;
  const visibleCategoryGroups =
    selectedCategory === 'All'
      ? categoryGroups
      : categoryGroups.filter((g) => g.category === selectedCategory);

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 space-y-10">
      {/* Page Header Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-linear-to-r from-emerald-950 via-emerald-900 to-teal-900 p-6 sm:p-8 text-white shadow-xl">
        <div className="relative z-10 max-w-3xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-200 text-xs font-semibold border border-emerald-400/30 mb-3">
            <Sparkles size={14} /> AI Cart Recommendation Engine
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            Personalized For You, {firstName}
          </h1>
          <p className="mt-2 text-xs sm:text-sm text-emerald-100/90 leading-relaxed">
            {hasCartItems
              ? 'Curated exclusively from the products in your cart to discover what matches your interests.'
              : hasSearchSignals
                ? 'Curated from a portion of your recent searches so you always have relevant picks ready.'
                : 'Curated from your cart items and a portion of your recent searches to discover what matches your interests.'}
          </p>

          {/* Active Cart / Search Signals Summary + Category Filter */}
          {hasAnySignal && availableCategories.length > 0 && (
            <div className="mt-5 flex flex-wrap items-center gap-2 pt-4 border-t border-emerald-800/80 text-xs">
              <span className="text-emerald-200 font-medium">
                {hasCartItems ? 'Active Cart Interests:' : 'Searched Categories:'}
              </span>
              <button
                type="button"
                onClick={() => setSelectedCategory('All')}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition ${
                  selectedCategory === 'All'
                    ? 'bg-white text-emerald-950 border-white'
                    : 'bg-emerald-800/75 border-emerald-600/60 text-white hover:bg-emerald-700/80'
                }`}
              >
                All Categories
              </button>
              {availableCategories.map((cat) => (
                <button
                  type="button"
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition ${
                    selectedCategory === cat
                      ? 'bg-white text-emerald-950 border-white'
                      : 'bg-emerald-800/75 border-emerald-600/60 text-white hover:bg-emerald-700/80'
                  }`}
                >
                  {cat}
                </button>
              ))}
              <span className="ml-auto text-emerald-200/90 text-[11px] font-medium">
                {cartSummary.length} {hasCartItems ? (cartSummary.length === 1 ? 'product in cart' : 'products in cart') : 'recent search picks'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Loading State */}
      {(loading || authLoading || isSyncing) && (
        <div className="py-20 flex flex-col items-center justify-center text-neutral-500 gap-3">
          <Sparkles className="w-8 h-8 animate-spin text-emerald-600" />
          <p className="text-sm font-semibold">Analyzing your cart items to curate recommendations...</p>
        </div>
      )}

      {/* Error State */}
      {!loading && error && (
        <div className="p-6 rounded-2xl bg-red-50 border border-red-200 text-center max-w-md mx-auto my-12">
          <AlertCircle className="w-8 h-8 text-red-600 mx-auto mb-2" />
          <p className="text-xs text-red-700 font-medium">{error}</p>
          <button
            onClick={fetchRecommendations}
            className="mt-3 px-4 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      )}

      {/* Empty State (no cart items and no recent searches yet) */}
      {!loading && !authLoading && !isSyncing && !error && !hasAnySignal && (
        <section className="rounded-3xl border border-neutral-200 bg-white p-8 sm:p-12 text-center shadow-xs max-w-2xl mx-auto">
          <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-emerald-50 text-emerald-700 border border-emerald-200/80">
            <ShoppingCart size={26} />
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-neutral-900">
            {isAuthenticated || cartItems.length === 0
              ? 'Your cart is empty'
              : 'Sign in to sync your cart recommendations'}
          </h2>
          <p className="mt-2 text-xs sm:text-sm text-neutral-600 max-w-md mx-auto leading-relaxed">
            {isAuthenticated
              ? 'Add products to your shopping cart to unlock personalized recommendations tailored exclusively to the items you are considering.'
              : 'Sign in to your SmartCart account and add products to your cart so we can recommend matching accessories and products tailored to your cart.'}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/"
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-800 px-5 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700 transition"
            >
              Browse Products <ArrowRight size={14} />
            </Link>
            {!isAuthenticated && (
              <Link
                to="/login"
                className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 bg-white px-5 py-2.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 transition"
              >
                Sign In
              </Link>
            )}
          </div>
        </section>
      )}

      {/* Rail 1: Top Picks */}
      {!loading && !authLoading && !isSyncing && !error && hasAnySignal && topPicks.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-100 text-emerald-800">
                <ShoppingBag size={18} />
              </div>
              <div>
                <h2 className="text-lg font-bold text-neutral-900">
                  {hasCartItems ? 'Top Recommended Picks For Your Cart' : 'Recommended From Your Recent Searches'}
                </h2>
                <p className="text-xs text-neutral-500">
                  {hasCartItems
                    ? `${topPicks.length} context-matched products complementing items currently in your cart`
                    : `${topPicks.length} tailored products inspired by a portion of your recent searches`}
                </p>
              </div>
            </div>
            <button
              onClick={fetchRecommendations}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-neutral-200 bg-white text-xs font-medium text-neutral-600 hover:text-emerald-700 hover:border-emerald-300 transition"
            >
              <RefreshCw size={13} /> Refresh
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5">
            {topPicks.map((product) => (
              <ProductCard key={product._id} product={product} />
            ))}
          </div>
        </section>
      )}

      {/* Complementary Interest Groups */}
      {!loading &&
        !authLoading &&
        !isSyncing &&
        !error &&
        hasAnySignal &&
        complementaryGroups.map((group) => (
          <section key={group.id} className="space-y-4 pt-6 border-t border-neutral-200">
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-teal-50 text-teal-800 border border-teal-200/70">
                <Layers size={17} />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-neutral-900">{group.title}</h2>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                    {hasCartItems ? 'Cart Match' : 'Search Match'}
                  </span>
                </div>
                <p className="text-xs text-neutral-500">{group.subtitle}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5">
              {group.products.map((product) => (
                <ProductCard key={`${group.id}-${product._id}`} product={product} />
              ))}
            </div>
          </section>
        ))}

      {/* Category-Grouped Recommendations for Searched & Cart Products */}
      {!loading &&
        !authLoading &&
        !isSyncing &&
        !error &&
        hasAnySignal &&
        visibleCategoryGroups.map((cg) => (
          <section key={`cat-${cg.category}`} className="space-y-4 pt-6 border-t border-neutral-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200/70">
                  <Layers size={17} />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold text-neutral-900">{cg.category}</h2>
                    <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[10px] font-bold text-neutral-700">
                      {cg.products.length} {cg.products.length === 1 ? 'product' : 'products'}
                    </span>
                  </div>
                  <p className="text-xs text-neutral-500">
                    Recommended items in {cg.category} based on your {hasCartItems ? 'cart' : 'searched products'}
                  </p>
                </div>
              </div>
              {selectedCategory !== 'All' && (
                <button
                  type="button"
                  onClick={() => setSelectedCategory('All')}
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  Show all categories
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5">
              {cg.products.map((product) => (
                <ProductCard key={`cat-${cg.category}-${product._id}`} product={product} />
              ))}
            </div>
          </section>
        ))}

      {/* Empty Results Fallback */}
      {!loading && !authLoading && !isSyncing && !error && hasAnySignal && topPicks.length === 0 && (
        <section className="rounded-2xl border border-neutral-200 bg-white p-8 text-center">
          <p className="text-sm font-semibold text-neutral-800">
            No additional complementary items found right now for your current cart.
          </p>
          <p className="text-xs text-neutral-500 mt-1">
            Try adding more items or explore the full catalog.
          </p>
          <Link
            to="/"
            className="mt-4 inline-flex items-center gap-2 rounded-xl bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition"
          >
            Explore Catalog <ArrowRight size={14} />
          </Link>
        </section>
      )}
    </div>
  );
}
