/**
 * =====================================================================
 * Real-Time Amazon India Search & Dynamic Catalog Expansion Service
 * - Fetches top 10 best matching Amazon India products via SearchAPI.io
 * - Persists/upserts results into MongoDB so every search dynamically
 *   expands the SmartCart catalog with authentic INR prices & images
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

/**
 * Search Amazon India via SearchAPI.io, persist up to `limit` (10) products
 * into MongoDB, and return the persisted Product documents.
 */
export async function searchAmazonAndPersist(rawQuery, limit = 10) {
  const apiKey = (process.env.SEARCHAPI_KEY || process.env.SERPAPI_KEY || '').trim();
  const cleanQuery = String(rawQuery || '')
    .replace(/[.,;!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!apiKey || !cleanQuery || !isValidShoppingQuery(cleanQuery)) {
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
      const url = `https://www.searchapi.io/api/v1/search?engine=amazon_search&amazon_domain=amazon.in&q=${encodeURIComponent(
        cleanQuery
      )}&api_key=${encodeURIComponent(apiKey)}`;

      const res = await fetch(url);
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn(`[AmazonSearch] HTTP ${res.status}: ${errText.slice(0, 150)}`);
        return null;
      }

      const data = await res.json();
      const organic = Array.isArray(data?.organic_results) ? data.organic_results : [];
      if (organic.length === 0) {
        return { products: [], newlyAddedCount: 0 };
      }

      // Prefer non-sponsored results first, then sponsored if needed to reach `limit`
      const validRaw = organic.filter(
        (item) =>
          item &&
          item.title &&
          item.thumbnail &&
          String(item.thumbnail).startsWith('https://') &&
          parsePriceNumber(item.extracted_price ?? item.price, 0) > 0
      );

      const nonSponsored = validRaw.filter((i) => !i.is_sponsored);
      const sponsored = validRaw.filter((i) => i.is_sponsored);
      const ordered = [...nonSponsored, ...sponsored].slice(0, limit);

      const persistedProducts = [];
      let newlyAddedCount = 0;
      const seenTitles = new Set();

      for (const item of ordered) {
        const title = String(item.title).trim();
        const normKey = title.toLowerCase();
        if (seenTitles.has(normKey)) continue;
        seenTitles.add(normKey);

        const price = parsePriceNumber(item.extracted_price ?? item.price, 999);
        const parsedMrp = parsePriceNumber(item.extracted_original_price ?? item.original_price, 0);
        const mrp = parsedMrp > price ? parsedMrp : Math.round(price * 1.25);
        const brand = inferBrandFromTitle(title);
        const image = String(item.thumbnail).trim();
        const rating = Number(item.rating) > 0 ? Math.min(5, Number(item.rating)) : 4.3;
        const numReviews = Number(item.reviews) > 0 ? Math.round(Number(item.reviews)) : 42;
        const deliveryNote = item.fulfillment?.standard_delivery?.text || '';
        const description = [title, deliveryNote].filter(Boolean).join(' — ');
        const tags = Array.from(
          new Set([
            cleanQuery.toLowerCase(),
            ...cleanQuery
              .toLowerCase()
              .split(/\s+/)
              .filter((w) => w.length >= 2),
          ])
        ).slice(0, 6);

        const classified = classifyProduct({ title, brand, category: '', tags, description });
        const category = classified.category;

        const existing = await Product.findOne({
          title: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });

        if (existing) {
          // Keep existing product fresh with Amazon image/price
          existing.image = image;
          existing.images = [image];
          existing.price = price;
          existing.mrp = mrp;
          existing.rating = rating;
          existing.numReviews = numReviews;
          await existing.save();
          persistedProducts.push(existing.toObject());
        } else {
          const embedding = await generateEmbedding(`${title} ${brand} ${category} ${description} ${tags.join(' ')}`);
          const created = await Product.create({
            title,
            brand,
            category,
            price,
            mrp,
            description,
            image,
            images: [image],
            rating,
            numReviews,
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
          `[AmazonSearch] Query "${cleanQuery}" -> returned ${persistedProducts.length} Amazon results (+${newlyAddedCount} added to MongoDB)`
        );
      }

      const result = { products: persistedProducts, newlyAddedCount };
      amazonSearchCache.set(cacheKey, { value: result, expiresAt: Date.now() + 10 * 60 * 1000 });
      return result;
    } catch (err) {
      console.warn(`[AmazonSearch] Failed for "${cleanQuery}":`, err.message);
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
