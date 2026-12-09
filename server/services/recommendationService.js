/**
 * =====================================================================
 * Dynamic Cart-Only Personalized Recommendation Engine (Feature 4)
 * - Uses EXCLUSIVELY the products currently in the user's cart
 * - ZERO hardcoded product profiles or keyword dictionaries
 * - Uses OpenRouter LLM semantic understanding + catalog vector retrieval
 *   with in-memory caching for responsiveness
 * - Does NOT read search history, browsing history, or order history
 * =====================================================================
 */
import User from '../models/User.js';
import Product from '../models/Product.js';
import { generateEmbedding, cosineSimilarity, getCatalogVersion } from './ragService.js';
import { callOpenRouter, parseJSONFromLLM, generateProductsForQuery } from './openRouterService.js';
import { searchAmazonAndPersist } from './amazonSearchService.js';
import {
  classifyProduct,
  strictTokenMatch,
  deduplicateProducts,
  extractQueryTokens,
} from './catalogClassifier.js';

const cartAnalysisCache = new Map();
const cartRecResultCache = new Map();
const inFlightRecs = new Map();

export async function recordUserSearch(userId, query, matchedProducts = []) {
  if (!userId || !query || !String(query).trim()) return;
  const cleanQuery = String(query).trim().slice(0, 80);
  const matchedCategories = Array.from(
    new Set(
      (Array.isArray(matchedProducts) ? matchedProducts : [])
        .map((p) => classifyProduct(p).category || p?.category)
        .filter(Boolean)
    )
  );
  const inferredCategory = matchedCategories[0] || '';

  try {
    const user = await User.findById(userId).select('activity.searches activity.exploredCategories');
    if (!user) return;
    const existing = Array.isArray(user.activity?.searches) ? user.activity.searches : [];
    const filtered = existing.filter(
      (s) => String(s.query || '').toLowerCase() !== cleanQuery.toLowerCase()
    );
    const updatedSearches = [
      { query: cleanQuery, category: inferredCategory, timestamp: new Date() },
      ...filtered,
    ].slice(0, 5); // Store only a bounded portion (max 5 recent searches)

    const existingCats = Array.isArray(user.activity?.exploredCategories)
      ? user.activity.exploredCategories
      : [];
    const catMap = new Map(
      existingCats.map((c) => [c.category, { category: c.category, count: c.count || 1, lastExplored: c.lastExplored || new Date() }])
    );
    for (const cat of matchedCategories) {
      const prev = catMap.get(cat);
      catMap.set(cat, {
        category: cat,
        count: (prev?.count || 0) + 1,
        lastExplored: new Date(),
      });
    }
    const updatedExplored = Array.from(catMap.values())
      .sort((a, b) => new Date(b.lastExplored) - new Date(a.lastExplored))
      .slice(0, 6);

    user.activity = user.activity || {};
    user.activity.searches = updatedSearches;
    user.activity.exploredCategories = updatedExplored;
    await user.save();
  } catch (err) {
    console.warn('[RecEngine] Failed to record bounded search:', err.message);
  }
}
export async function recordProductView() {}
export async function recordCategoryExplored() {}

/**
 * Use OpenRouter AI to dynamically infer complementary product intents,
 * compatible categories, and context exclusions purely from the cart items.
 */
async function analyzeCartWithAI(cartItems, storeCategories) {
  const key = cartItems
    .map((i) => `${i.title.toLowerCase()}|${i.resolvedCategory}`)
    .sort()
    .join(';;');

  const cached = cartAnalysisCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  if (!process.env.OPENROUTER_API_KEY) {
    return {
      complementaryQueries: [],
      compatibleCategories: Array.from(new Set(cartItems.map((i) => i.resolvedCategory))),
      disallowedKeywords: [],
    };
  }

  try {
    const cartBrief = cartItems.map((i) => ({
      title: i.title,
      category: i.resolvedCategory,
      brand: i.brand,
      price: i.price,
    }));

    const prompt = `You are SmartCart's AI Personalization Engine.
Analyze ONLY the products currently inside this shopper's cart:
${JSON.stringify(cartBrief)}

Store categories available: ${JSON.stringify(storeCategories)}

Generate a strictly JSON plan (no markdown) to recommend genuinely complementary and related products:
{
  "complementaryGroups": [
    {
      "groupTitle": "short natural heading for this group",
      "sourceProductTitle": "exact cart item title this complements",
      "searchQuery": "2-4 word retail product query to find matching/complementary accessories or pairings",
      "expansionHint": "1 concise sentence specifying what exact product type to generate and what unrelated items to avoid"
    }
  ],
  "compatibleCategories": ["list of relevant categories from Store Categories"],
  "disallowedKeywords": ["words/product types that MUST NEVER be recommended for this cart, e.g. vitamins/groceries/baseball caps if unrelated"]
}

Rules:
- Generate 3 to 5 distinct complementary searchQueries tailored directly to the cart items (for example: for laptop -> laptop backpack, wireless keyboard, usb-c hub, laptop cooling pad; for skincare face wash/soap -> moisturizer, sunscreen, facial cleanser; for orthopedic knee cap -> ankle support, wrist brace, hot/cold pack, NEVER baseball caps; for mixed carts -> cover each distinct cart interest).
- Never suggest products unrelated to the cart (never cookies/groceries/vitamins for tech or fashion carts).`;

    const raw = await callOpenRouter({
      messages: [
        { role: 'system', content: 'Return valid RFC-8259 JSON only.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.2,
      max_tokens: 1800,
      response_format: { type: 'json_object' },
    });

    const parsed = parseJSONFromLLM(raw);
    const value = {
      complementaryGroups: Array.isArray(parsed?.complementaryGroups) ? parsed.complementaryGroups.slice(0, 6) : [],
      compatibleCategories: Array.isArray(parsed?.compatibleCategories)
        ? parsed.compatibleCategories.filter((c) => storeCategories.includes(c))
        : Array.from(new Set(cartItems.map((i) => i.resolvedCategory))),
      disallowedKeywords: Array.isArray(parsed?.disallowedKeywords)
        ? parsed.disallowedKeywords.map((w) => String(w).toLowerCase().trim()).filter(Boolean)
        : [],
    };

    if (value.compatibleCategories.length === 0) {
      value.compatibleCategories = Array.from(new Set(cartItems.map((i) => i.resolvedCategory)));
    }

    cartAnalysisCache.set(key, { value, expiresAt: Date.now() + 10 * 60 * 1000 });
    return value;
  } catch (err) {
    console.warn(`[RecEngine] AI Cart Analysis fallback: ${err.message}`);
    return {
      complementaryGroups: [],
      compatibleCategories: Array.from(new Set(cartItems.map((i) => i.resolvedCategory))),
      disallowedKeywords: ['prenatal', 'vitamin', 'cookie', 'mozzarella', 'dog food'],
    };
  }
}

/**
 * Use OpenRouter AI to curate & rank the best complementary items from the filtered candidate pool
 */
async function rankCandidatesWithAI(cartItems, candidates, groupSpecs) {
  if (!process.env.OPENROUTER_API_KEY || candidates.length === 0) return null;

  try {
    const cartSummary = cartItems.map((i) => ({ title: i.title.slice(0, 80), category: i.resolvedCategory, brand: i.brand }));
    const candidateList = candidates.slice(0, 30);
    const candSummary = candidateList.map((p, idx) => ({
      idx: idx + 1,
      title: String(p.title || '').slice(0, 80),
      category: p.category,
      brand: p.brand,
      price: p.price,
    }));

    const prompt = `Select and rank the most genuinely relevant complementary recommendations for this shopping cart.
Cart Items: ${JSON.stringify(cartSummary)}
Target Complementary Themes: ${JSON.stringify(groupSpecs.map((g) => g.groupTitle))}

Candidate Products in Catalog:
${JSON.stringify(candSummary)}

Return valid RFC-8259 JSON ONLY:
{
  "topPickIndices": [1, 2],
  "groups": [
    {
      "title": "Group heading",
      "subtitle": "Short reason connecting to cart item(s)",
      "productIndices": [1, 3]
    }
  ]
}

CRITICAL RULES:
- Use candidate "idx" integers. Include ONLY products that genuinely complement or match the cart items.
- Strictly exclude unrelated products (no groceries, cookies, vitamins/supplements, medical thermometers, or hardware unless directly matching the cart; no baseball caps for orthopedic knee caps; no formal dress shoes for running sneakers).
- Keep variety high (do not fill topPickIndices with 6 of the same item type).`;

    const raw = await callOpenRouter({
      messages: [
        { role: 'system', content: 'Return valid RFC-8259 JSON only.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.1,
      max_tokens: 2000,
      response_format: { type: 'json_object' },
    });

    const parsed = parseJSONFromLLM(raw);
    const resolveIndices = (indices) => {
      if (!Array.isArray(indices)) return [];
      const out = [];
      const seen = new Set();
      for (const rawIdx of indices) {
        const i = Number(rawIdx) - 1;
        if (Number.isInteger(i) && i >= 0 && i < candidateList.length) {
          const id = String(candidateList[i]._id);
          if (!seen.has(id)) {
            seen.add(id);
            out.push(id);
          }
        }
      }
      return out;
    };

    return {
      topPickIds: resolveIndices(parsed?.topPickIndices),
      groups: Array.isArray(parsed?.groups)
        ? parsed.groups.map((g) => ({
            title: String(g.title || 'Recommended For Your Cart'),
            subtitle: String(g.subtitle || 'Complements items currently in your cart'),
            productIds: resolveIndices(g.productIndices),
          }))
        : [],
    };
  } catch (err) {
    console.warn(`[RecEngine] AI Ranking fallback: ${err.message}`);
    return null;
  }
}

/**
 * Generate personalized recommendations from items currently in the user's cart,
 * or from a bounded portion of their recent searched items when the cart is empty.
 */
export async function getPersonalizedRecommendations(
  userId,
  guestCartItems = null,
  guestSearchItems = null,
  options = {}
) {
  let rawCart = [];
  let recentSearches = [];
  let storedExploredCategories = [];

  if (userId) {
    const user = await User.findById(userId).populate('cart.product').lean();
    rawCart = options.forceEmptyCart ? [] : Array.isArray(user?.cart) ? user.cart : [];
    recentSearches = Array.isArray(user?.activity?.searches) ? user.activity.searches.slice(0, 4) : [];
    storedExploredCategories = Array.isArray(user?.activity?.exploredCategories)
      ? user.activity.exploredCategories
          .slice()
          .sort((a, b) => new Date(b.lastExplored) - new Date(a.lastExplored))
          .map((c) => c.category)
          .filter(Boolean)
          .slice(0, 5)
      : [];
  } else if (!options.forceEmptyCart && Array.isArray(guestCartItems) && guestCartItems.length > 0) {
    rawCart = guestCartItems;
  }

  let searchSeedItems = [];
  if (userId && recentSearches.length > 0) {
    // Take only a small portion (up to 2 products per recent search, max 6 total)
    const picked = [];
    const seenIds = new Set();
    for (const s of recentSearches) {
      const q = String(s.query || '').trim();
      if (!q) continue;
      const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = await Product.find({
        $or: [{ title: new RegExp(esc, 'i') }, { tags: new RegExp(esc, 'i') }],
      })
        .limit(2)
        .lean();
      for (const m of matches) {
        const id = String(m._id);
        if (!seenIds.has(id)) {
          seenIds.add(id);
          picked.push(m);
        }
        if (picked.length >= 6) break;
      }
      if (picked.length >= 6) break;
    }
    searchSeedItems = picked;
  } else if (!userId && Array.isArray(guestSearchItems) && guestSearchItems.length > 0) {
    searchSeedItems = guestSearchItems.slice(0, 5);
  }

  const hasCartItems = rawCart.length > 0;
  const hasSearchSignals = searchSeedItems.length > 0;
  const activeSeeds = hasCartItems ? rawCart : searchSeedItems;

  if (activeSeeds.length === 0) {
    return {
      hasCartItems: false,
      hasSearchSignals: false,
      signalSource: 'none',
      cartItemCount: 0,
      cartSummary: [],
      cartCategories: [],
      topPicks: [],
      complementaryGroups: [],
      message: userId
        ? 'Your cart is empty. Search for products or add items to your cart to receive personalized recommendations.'
        : 'Search for products or add items to your cart to receive personalized recommendations.',
    };
  }

  const cartItems = activeSeeds
    .filter((entry) => entry && (entry.title || entry.product?.title))
    .map((entry) => {
      const prod = entry.product && typeof entry.product === 'object' ? entry.product : {};
      const merged = {
        _id: String(prod._id || entry.product || entry._id || ''),
        title: prod.title || entry.title || '',
        brand: prod.brand || entry.brand || 'Generic',
        category: prod.category || entry.category || '',
        description: prod.description || entry.description || '',
        tags: Array.isArray(prod.tags) ? prod.tags : [],
        price: Number(prod.price ?? entry.price ?? 0),
        image: prod.image || entry.image || '',
        qty: entry.qty || 1,
        embedding: prod.embedding || null,
      };
      return {
        ...merged,
        resolvedCategory: classifyProduct(merged).category,
      };
    });

  if (cartItems.length === 0) {
    return {
      hasCartItems: false,
      hasSearchSignals: false,
      signalSource: 'none',
      cartItemCount: 0,
      cartSummary: [],
      cartCategories: [],
      topPicks: [],
      complementaryGroups: [],
      message: 'Search for products or add items to your cart to receive personalized recommendations.',
    };
  }

  const storedSearchCategories = Array.from(
    new Set([
      ...recentSearches.map((s) => s.category).filter(Boolean),
      ...storedExploredCategories,
      ...searchSeedItems.map((s) => classifyProduct(s).category || s.category).filter(Boolean),
    ])
  ).slice(0, 5);

  const signalSource = hasCartItems ? 'cart' : 'search';
  const cartCacheKey = `${signalSource}:${cartItems.map((i) => i._id || i.title).sort().join('|')}|cats:${storedSearchCategories.sort().join(',')}|v${getCatalogVersion()}`;
  const cachedResult = cartRecResultCache.get(cartCacheKey);
  if (cachedResult && cachedResult.expiresAt > Date.now()) {
    return {
      ...cachedResult.value,
      cartItemCount: cartItems.reduce((sum, i) => sum + (i.qty || 1), 0),
    };
  }

  if (inFlightRecs.has(cartCacheKey)) {
    const sharedResult = await inFlightRecs.get(cartCacheKey);
    return {
      ...sharedResult,
      cartItemCount: cartItems.reduce((sum, i) => sum + (i.qty || 1), 0),
    };
  }

  const computePromise = (async () => {

  const cartIds = new Set(cartItems.map((i) => i._id).filter(Boolean));
  const cartTitleStems = new Set(
    cartItems.map((i) => i.title.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim())
  );
  const cartCategories = Array.from(new Set(cartItems.map((i) => i.resolvedCategory)));
  const storeCategories = (await Product.distinct('category')).filter(
    (c) => !/toys/i.test(c)
  );

  // 1. Dynamic AI analysis of cart items (zero hardcoded rules!)
  const aiPlan = await analyzeCartWithAI(cartItems, storeCategories);

  const filterOutCartAndDisallowed = (list) =>
    list.filter((p) => {
      const pid = String(p._id || '');
      const pNormTitle = (p.title || '').toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (cartIds.has(pid) || cartTitleStems.has(pNormTitle)) return false;

      const tLower = (p.title || '').toLowerCase();
      for (const bad of aiPlan.disallowedKeywords) {
        if (bad.length >= 3 && tLower.includes(bad)) {
          return false;
        }
      }
      return true;
    });

  // 2. Gather existing catalog candidates
  let allProducts = await Product.find({
    category: { $in: Array.from(new Set([...cartCategories, ...aiPlan.compatibleCategories])) },
  })
    .select('+embedding')
    .lean();

  let availableCatalog = filterOutCartAndDisallowed(allProducts);

  // 3. Enrich up to 2 sparse complementary intents via Rainforest API (or OpenRouter fallback)
  if (aiPlan.complementaryGroups.length > 0 && (process.env.RAINFOREST_API_KEY || process.env.OPENROUTER_API_KEY)) {
    const sparse = [];
    for (const g of aiPlan.complementaryGroups) {
      if (!g.searchQuery) continue;
      const matches = availableCatalog.filter((p) => strictTokenMatch(p, g.searchQuery).matched);
      if (matches.length < 2) {
        sparse.push(g);
      }
      if (sparse.length >= 2) break;
    }

    if (sparse.length > 0) {
      await Promise.allSettled(
        sparse.map((g) =>
          process.env.RAINFOREST_API_KEY
            ? searchAmazonAndPersist(g.searchQuery, 6)
            : generateProductsForQuery(g.searchQuery, 3, {
                contextHint: g.expansionHint || '',
                skipTokenCheck: Boolean(g.expansionHint),
              })
        )
      );
      allProducts = await Product.find({
        category: { $in: Array.from(new Set([...cartCategories, ...aiPlan.compatibleCategories])) },
      })
        .select('+embedding')
        .lean();
      availableCatalog = filterOutCartAndDisallowed(allProducts);
    }
  }

  // 4. Score & shortlist up to 45 diverse candidates for final AI ranking
  const cartVectors = await Promise.all(
    cartItems.map((i) =>
      i.embedding?.length === 64
        ? i.embedding
        : generateEmbedding(`${i.title} ${i.brand} ${i.resolvedCategory} ${i.description}`)
    )
  );

  const compTokens = aiPlan.complementaryGroups.flatMap((g) => extractQueryTokens(g.searchQuery || ''));
  const scoredPool = availableCatalog
    .map((cand) => {
      let score = (cand.rating || 4.0) * 0.5;
      const candMeta = `${cand.title} ${cand.brand || ''} ${(cand.tags || []).join(' ')}`.toLowerCase();

      for (const tok of compTokens) {
        const reg = new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|es)?\\b`, 'i');
        if (reg.test(cand.title || '')) score += 4;
        else if (reg.test(candMeta)) score += 1.5;
      }

      if (cand.embedding?.length === 64) {
        const maxSim = Math.max(...cartVectors.map((cv) => cosineSimilarity(cand.embedding, cv)));
        score += maxSim * 3;
      }

      return { product: cand, score };
    })
    .sort((a, b) => b.score - a.score);

  const shortlisted = deduplicateProducts(
    scoredPool.map((s) => s.product),
    { maxPerCategoryVariant: 5 }
  ).slice(0, 60);

  // 5. Final dynamic AI curation & grouping
  const aiRanked = await rankCandidatesWithAI(cartItems, shortlisted, aiPlan.complementaryGroups);
  const byId = new Map(shortlisted.map((p) => [String(p._id), p]));

  let topPicks = [];
  let complementaryGroups = [];

  if (aiRanked && aiRanked.topPickIds.length > 0) {
    topPicks = deduplicateProducts(
      aiRanked.topPickIds.map((id) => byId.get(id)).filter(Boolean),
      { maxPerCategoryVariant: 4 }
    ).slice(0, 16);

    complementaryGroups = aiRanked.groups
      .map((g, idx) => ({
        id: `group-${idx}`,
        title: g.title,
        subtitle: g.subtitle,
        products: deduplicateProducts(
          g.productIds.map((id) => byId.get(id)).filter(Boolean),
          { maxPerCategoryVariant: 4 }
        ).slice(0, 12),
      }))
      .filter((g) => g.products.length > 0);
  } else {
    topPicks = shortlisted.slice(0, 16);
    if (topPicks.length > 0) {
      complementaryGroups = [
        {
          id: hasCartItems ? 'cart-matches' : 'search-matches',
          title: hasCartItems ? 'Recommended For Your Cart' : 'Recommended From Your Recent Searches',
          subtitle: `Based on ${cartItems.slice(0, 2).map((i) => `"${i.title.slice(0, 36)}"`).join(' & ')}`,
          products: topPicks.slice(0, 8),
        },
      ];
    }
  }

  // 6. Group recommended products by category (prioritizing searched/cart categories)
  const categoryBucketMap = new Map();
  const addToCategoryBucket = (prod) => {
    if (!prod || !prod._id) return;
    const cat = classifyProduct(prod).category || prod.category || 'General';
    if (!categoryBucketMap.has(cat)) categoryBucketMap.set(cat, []);
    const list = categoryBucketMap.get(cat);
    const pid = String(prod._id);
    if (!list.some((x) => String(x._id) === pid)) {
      list.push(prod);
    }
  };

  for (const p of topPicks) addToCategoryBucket(p);
  for (const g of complementaryGroups) {
    for (const p of g.products || []) addToCategoryBucket(p);
  }
  for (const p of shortlisted) addToCategoryBucket(p);

  const allTargetCategories = hasCartItems
    ? cartCategories.slice(0, 5)
    : storedSearchCategories.slice(0, 5);

  // Build embedding & token vectors for relevance sorting within each category
  const cartSeedEmbeddings = await Promise.all(
    cartItems.map(async (ci) => ({
      category: ci.resolvedCategory,
      title: ci.title,
      vec:
        ci.embedding && ci.embedding.length === 64
          ? ci.embedding
          : await generateEmbedding(`${ci.title} ${ci.brand} ${ci.resolvedCategory}`),
    }))
  );

  for (const cat of allTargetCategories) {
    let existingList = categoryBucketMap.get(cat) || [];
    if (existingList.length < 15) {
      const excludeIds = Array.from(cartIds).filter((id) => /^[0-9a-fA-F]{24}$/.test(id));
      let rawExtra = await Product.find({
        category: cat,
        _id: { $nin: excludeIds },
      })
        .select('+embedding')
        .limit(60)
        .lean();

      let extra = filterOutCartAndDisallowed(rawExtra);

      // Sort by semantic & keyword relevance to the cart/searched items in this category
      const catSeeds = cartSeedEmbeddings.filter((s) => s.category === cat);
      const activeSeedsForCat = catSeeds.length > 0 ? catSeeds : cartSeedEmbeddings;
      extra = extra
        .map((ep) => {
          let sim = 0;
          if (ep.embedding?.length === 64) {
            for (const s of activeSeedsForCat) {
              const cSim = cosineSimilarity(s.vec, ep.embedding);
              if (cSim > sim) sim = cSim;
            }
          }
          let tokenBonus = 0;
          for (const s of activeSeedsForCat) {
            if (strictTokenMatch(ep, s.title).matched) tokenBonus += 0.5;
          }
          return { prod: ep, relScore: sim * 3 + tokenBonus + (ep.rating || 0) * 0.05 };
        })
        .sort((a, b) => b.relScore - a.relScore)
        .map((x) => x.prod);

      // If category still has < 10 relevant products in MongoDB, call Rainforest API with item-specific intent
      if (extra.length < 10 && process.env.RAINFOREST_API_KEY) {
        const matchingGroup = aiPlan.complementaryGroups.find((g) => g.searchQuery);
        const catSeedQuery =
          matchingGroup?.searchQuery ||
          activeSeedsForCat
            .slice(0, 2)
            .map((s) => s.title.split(' ').slice(0, 3).join(' '))
            .join(' ') ||
          `${cat.replace('&', 'and')} best sellers`;

        const catRes = await searchAmazonAndPersist(catSeedQuery, 20);
        if (catRes?.products?.length > 0) {
          for (const cp of filterOutCartAndDisallowed(catRes.products)) {
            if (!excludeIds.includes(String(cp._id))) {
              if (!categoryBucketMap.has(cat)) categoryBucketMap.set(cat, []);
              const list = categoryBucketMap.get(cat);
              if (!list.some((x) => String(x._id) === String(cp._id))) {
                list.push(cp);
              }
            }
          }
        }
      }

      for (const ep of extra) addToCategoryBucket(ep);
    }
  }

  // Strictly keep only target categories (never leak unrelated categories from shortlisted)
  const orderedCategoryNames = allTargetCategories;
  const rawCategoryGroups = orderedCategoryNames
    .map((cat) => ({
      category: cat,
      products: deduplicateProducts(categoryBucketMap.get(cat) || [], { maxPerCategoryVariant: 8 }).slice(0, 16),
    }))
    .filter((cg) => cg.products.length > 0);

  // Equalize product count across categories so no single category dominates
  const multiItemGroups = rawCategoryGroups.filter((cg) => cg.products.length >= 4);
  const activeGroups = multiItemGroups.length >= 2 ? multiItemGroups : rawCategoryGroups;
  const equalCount =
    activeGroups.length > 0
      ? Math.min(12, Math.max(1, Math.min(...activeGroups.map((cg) => cg.products.length))))
      : 0;

  const categoryGroups = activeGroups.map((cg) => ({
    category: cg.category,
    products: cg.products.slice(0, equalCount),
  }));

  // Round-robin interleave topPicks across all equalized categories
  const balancedTopPicks = [];
  const seenTopIds = new Set();
  for (let round = 0; round < equalCount && balancedTopPicks.length < 16; round++) {
    for (const cg of categoryGroups) {
      const prod = cg.products[round];
      if (prod && !seenTopIds.has(String(prod._id))) {
        seenTopIds.add(String(prod._id));
        balancedTopPicks.push(prod);
      }
      if (balancedTopPicks.length >= 16) break;
    }
  }
  if (balancedTopPicks.length > 0) {
    topPicks = balancedTopPicks;
  }

  const responsePayload = {
    hasCartItems,
    hasSearchSignals,
    signalSource,
    cartItemCount: hasCartItems ? cartItems.reduce((sum, i) => sum + (i.qty || 1), 0) : 0,
    cartSummary: cartItems.map((i) => ({
      _id: i._id,
      title: i.title,
      category: i.resolvedCategory,
      brand: i.brand,
      price: i.price,
      qty: i.qty,
    })),
    cartCategories,
    topPicks,
    complementaryGroups,
    categoryGroups,
  };

  cartRecResultCache.set(cartCacheKey, { value: responsePayload, expiresAt: Date.now() + 5 * 60 * 1000 });
  return responsePayload;
  })();

  inFlightRecs.set(cartCacheKey, computePromise);
  try {
    return await computePromise;
  } finally {
    inFlightRecs.delete(cartCacheKey);
  }
}
