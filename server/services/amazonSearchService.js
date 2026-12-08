/**
 * =====================================================================
 * Real-Time Amazon India Search & Dynamic Catalog Expansion Service
 * - Uses Rainforest API (amazon_domain=amazon.in) to fetch top 10
 *   authentic Amazon India listings with real INR prices & images
 * - Persists/upserts results into MongoDB so every search dynamically
 *   expands the SmartCart catalog
 * =====================================================================
 */
import Product from '../models/Product.js';
import { generateEmbedding, bumpCatalogVersion } from './ragService.js';
import { classifyProduct, isValidShoppingQuery } from './catalogClassifier.js';

const amazonSearchCache = new Map();
const inFlightAmazonSearches = new Map();

function inferBrandFromTitle(title = '') {
  const cleaned = String(title).trim();
  if (!cleaned) return 'Amazon Select';
  const firstWord = cleaned.split(/\s+/)[0].replace(/[^a-zA-Z0-9&'-]/g, '');
  if (firstWord && firstWord.length >= 2) return firstWord;
  return 'Amazon Select';
}

function parsePriceNumber(val, fallback = 0) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return Math.round(val);
  if (typeof val === 'string') {
    const num = Number(val.replace(/[^\d.]/g, ''));
    if (Number.isFinite(num) && num > 0) return Math.round(num);
  }
  return fallback;
}

function normalizeRainforestResults(searchResults = []) {
  return searchResults
    .filter((item) => item && item.title && item.image && String(item.image).startsWith('https://'))
    .map((item) => {
      const price = parsePriceNumber(
        item.price?.value ?? item.price?.raw ?? item.prices?.[0]?.value ?? item.prices?.[0]?.raw,
        0
      );
      const rrpItem = Array.isArray(item.prices) ? item.prices.find((p) => p.is_rrp) : null;
      const mrp = parsePriceNumber(
        rrpItem?.value ?? item.price?.list_price ?? rrpItem?.raw,
        0
      );
      return {
        title: String(item.title).trim(),
        asin: item.asin || '',
        image: String(item.image).trim(),
        price,
        mrp,
        rating: Number(item.rating) > 0 ? Math.min(5, Number(item.rating)) : 4.3,
        numReviews: Number(item.ratings_total) > 0 ? Math.round(Number(item.ratings_total)) : 42,
        isSponsored: Boolean(item.sponsored),
        deliveryNote: item.delivery?.tagline || '',
      };
    })
    .filter((item) => item.price > 0);
}

/**
 * Search Amazon India via Rainforest API, persist up to `limit` (10)
 * products into MongoDB, and return the persisted Product documents.
 */
export async function searchAmazonAndPersist(rawQuery, limit = 10) {
  const rainforestKey = (process.env.RAINFOREST_API_KEY || '').trim();
  const cleanQuery = String(rawQuery || '')
    .replace(/[.,;!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!rainforestKey || !cleanQuery || !isValidShoppingQuery(cleanQuery)) {
    return null;
  }

  const cacheKey = `${cleanQuery.toLowerCase()}|${limit}`;
  const cached = amazonSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  if (inFlightAmazonSearches.has(cacheKey)) {
    return inFlightAmazonSearches.get(cacheKey);
  }

  const runPromise = (async () => {
    try {
      const url = `https://api.rainforestapi.com/request?api_key=${encodeURIComponent(
        rainforestKey
      )}&type=search&amazon_domain=amazon.in&search_term=${encodeURIComponent(cleanQuery)}`;

      const res = await fetch(url);
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn(`[Rainforest] HTTP ${res.status}: ${errText.slice(0, 150)}`);
        return null;
      }

      const data = await res.json();
      if (data?.request_info?.success === false) {
        console.warn(`[Rainforest] API Error:`, data.request_info?.message || 'Unknown error');
        return null;
      }

      const normalized = normalizeRainforestResults(data?.search_results || []);
      if (normalized.length === 0) {
        return { products: [], newlyAddedCount: 0 };
      }

      // Prefer organic non-sponsored listings first, then sponsored if needed to reach 10
      const nonSponsored = normalized.filter((i) => !i.isSponsored);
      const sponsored = normalized.filter((i) => i.isSponsored);
      const ordered = [...nonSponsored, ...sponsored].slice(0, limit);

      const persistedProducts = [];
      let newlyAddedCount = 0;
      const seenTitles = new Set();

      for (const item of ordered) {
        const normKey = item.title.toLowerCase();
        if (seenTitles.has(normKey)) continue;
        seenTitles.add(normKey);

        const price = item.price;
        const mrp = item.mrp > price ? item.mrp : Math.round(price * 1.25);
        const brand = inferBrandFromTitle(item.title);
        const description = [item.title, item.deliveryNote].filter(Boolean).join(' — ');
        const tags = Array.from(
          new Set([
            cleanQuery.toLowerCase(),
            ...cleanQuery
              .toLowerCase()
              .split(/\s+/)
              .filter((w) => w.length >= 2),
          ])
        ).slice(0, 6);

        const classified = classifyProduct({ title: item.title, brand, category: '', tags, description });
        const category = classified.category;

        const existing = await Product.findOne({
          title: new RegExp(`^${item.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });

        if (existing) {
          existing.image = item.image;
          existing.images = [item.image];
          existing.price = price;
          existing.mrp = mrp;
          existing.rating = item.rating;
          existing.numReviews = item.numReviews;
          await existing.save();
          persistedProducts.push(existing.toObject());
        } else {
          const embedding = await generateEmbedding(
            `${item.title} ${brand} ${category} ${description} ${tags.join(' ')}`
          );
          const created = await Product.create({
            title: item.title,
            brand,
            category,
            price,
            mrp,
            description,
            image: item.image,
            images: [item.image],
            rating: item.rating,
            numReviews: item.numReviews,
            countInStock: 20,
            tags,
            specifications: item.asin ? { ASIN: item.asin, Source: 'Amazon.in' } : { Source: 'Amazon.in' },
            embedding,
          });
          persistedProducts.push(created.toObject());
          newlyAddedCount++;
        }
      }

      if (newlyAddedCount > 0) {
        bumpCatalogVersion();
        console.log(
          `[Rainforest] Query "${cleanQuery}" -> returned ${persistedProducts.length} Amazon results (+${newlyAddedCount} added to MongoDB)`
        );
      }

      const result = { products: persistedProducts, newlyAddedCount };
      amazonSearchCache.set(cacheKey, { value: result, expiresAt: Date.now() + 15 * 60 * 1000 });
      return result;
    } catch (err) {
      console.warn(`[Rainforest] Failed for "${cleanQuery}":`, err.message);
      return null;
    }
  })();

  inFlightAmazonSearches.set(cacheKey, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightAmazonSearches.delete(cacheKey);
  }
}

/**
 * Remove legacy non-Amazon products (which had mismatched/scraped images)
 * and seed a clean baseline catalog from Rainforest API if empty.
 */
export async function ensureCleanAmazonCatalog() {
  const rainforestKey = (process.env.RAINFOREST_API_KEY || '').trim();
  if (!rainforestKey) return;

  try {
    const delRes = await Product.deleteMany({ 'specifications.Source': { $ne: 'Amazon.in' } });
    if (delRes.deletedCount > 0) {
      bumpCatalogVersion();
      console.log(`[Catalog Reset] Removed ${delRes.deletedCount} legacy non-Amazon products.`);
    }

    const remaining = await Product.countDocuments();
    if (remaining === 0) {
      console.log('[Catalog Reset] Seeding clean Amazon.in catalog via Rainforest API...');
      const seedQueries = ['laptop', 'headphones', 'running shoes', 'books', 'backpack'];
      for (const q of seedQueries) {
        await searchAmazonAndPersist(q, 10);
      }
      const afterCount = await Product.countDocuments();
      console.log(`[Catalog Reset] Seeded ${afterCount} clean Amazon.in products.`);
    } else {
      // Re-classify existing products so items like combs/books/brushes are never stuck in Electronics
      const allProds = await Product.find({}).select('_id title brand category tags description').lean();
      let reclassified = 0;
      for (const p of allProds) {
        const nextCat = classifyProduct({
          title: p.title,
          brand: p.brand,
          category: '',
          tags: p.tags,
          description: p.description,
        }).category;
        if (nextCat && nextCat !== p.category) {
          await Product.updateOne({ _id: p._id }, { $set: { category: nextCat } });
          reclassified++;
        }
      }
      if (reclassified > 0) {
        bumpCatalogVersion();
        console.log(`[Catalog Reset] Re-classified ${reclassified} products into accurate categories.`);
      }
    }
  } catch (err) {
    console.warn(`[Catalog Reset] Error: ${err.message}`);
  }
}
