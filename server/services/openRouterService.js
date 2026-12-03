/**
 * =====================================================================
 * OpenRouter AI Integration Service
 * - Dynamic product synthesis for search queries with 0 catalog results
 * - AI Shopping Assistant Chatbot powered by OpenRouter LLM (DeepSeek / Gemini / Llama)
 * - Automatic persistence into MongoDB with dense vector embeddings
 * =====================================================================
 */
import Product from '../models/Product.js';
import { generateEmbedding, bumpCatalogVersion, getCatalogVersion } from './ragService.js';
import {
  classifyProduct,
  strictTokenMatch,
  isValidShoppingQuery,
} from './catalogClassifier.js';

const inFlightGenerations = new Map();
const searchJudgeCache = new Map();

const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

/**
 * Curated high-resolution Unsplash images mapped to product domains
 */
const TSHIRT_IMAGES = [
  'https://images.unsplash.com/photo-1521572267360-ee0c2909d518?auto=format&fit=crop&w=800&q=80',
  'https://images.unsplash.com/photo-1503342217505-b0a15ec3261c?auto=format&fit=crop&w=800&q=80',
  'https://images.unsplash.com/photo-1586363104862-3a5e2ab60d99?auto=format&fit=crop&w=800&q=80',
  'https://images.unsplash.com/photo-1576566588028-4147f3842f27?auto=format&fit=crop&w=800&q=80',
  'https://images.unsplash.com/photo-1618354691373-d851c5c3a990?auto=format&fit=crop&w=800&q=80',
  'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=800&q=80',
  'https://images.unsplash.com/photo-1503341455253-b2e723bb3dbb?auto=format&fit=crop&w=800&q=80',
  'https://images.unsplash.com/photo-1562157873-818bc0726f68?auto=format&fit=crop&w=800&q=80',
];

const CATEGORY_IMAGE_MAP = [
  // Prioritize specific apparel & t-shirts first to prevent shoes/footwear from intercepting
  { match: /\b(t-?shirt|tee|polo|henley)\b/i, urls: TSHIRT_IMAGES },
  { match: /\b(shirt|button-down|oxford|formal shirt|casual shirt)\b/i, url: 'https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(hoodie|sweatshirt|jacket|sweater|coat)\b/i, url: 'https://images.unsplash.com/photo-1556905055-8f358a7a47b2?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(jeans|denim|trousers|pants)\b/i, url: 'https://images.unsplash.com/photo-1541099649105-f69ad21f3246?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(dress|kurti|saree|ethnic)\b/i, url: 'https://images.unsplash.com/photo-1515372039744-b8f02a3ae446?auto=format&fit=crop&w=800&q=80' },

  // Tech & Electronics
  { match: /keyboard|keycap/i, url: 'https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=800&q=80' },
  { match: /mouse|mousepad/i, url: 'https://images.unsplash.com/photo-1615663245857-ac93bb7c39e7?auto=format&fit=crop&w=800&q=80' },
  { match: /headphone|earbud|audio|headset|earphone/i, url: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=800&q=80' },
  { match: /laptop|notebook|macbook|computer|pc/i, url: 'https://images.unsplash.com/photo-1496181133206-80ce9b88a853?auto=format&fit=crop&w=800&q=80' },
  { match: /phone|smartphone|mobile|android|iphone/i, url: 'https://images.unsplash.com/photo-1511707171634-5f897ff02aa9?auto=format&fit=crop&w=800&q=80' },
  { match: /watch|smartwatch|band/i, url: 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=800&q=80' },
  { match: /camera|dslr|lens/i, url: 'https://images.unsplash.com/photo-1516035069371-29a1b244cc32?auto=format&fit=crop&w=800&q=80' },
  { match: /drone|quadcopter/i, url: 'https://images.unsplash.com/photo-1507582020474-9a35b7d455d9?auto=format&fit=crop&w=800&q=80' },

  // Footwear strictly matched only when explicitly footwear
  { match: /\b(shoe|sneaker|footwear|boot|sandal|loafer|brogue|clogs|slippers)\b/i, url: 'https://images.unsplash.com/photo-1542291026-7eec264c27ff?auto=format&fit=crop&w=800&q=80' },

  // Hats & Caps
  { match: /\b(cap|hat|beanie|snapback|baseball cap|beret)\b/i, url: 'https://images.unsplash.com/photo-1588850561407-ed78c282e89b?auto=format&fit=crop&w=800&q=80' },

  // Fans & Appliances
  { match: /\b(ceiling fan|fan|exhaust fan|table fan|pedestal fan|cooler)\b/i, url: 'https://images.unsplash.com/photo-1585338107529-13afc5f02586?auto=format&fit=crop&w=800&q=80' },

  // General Goods
  { match: /bag|backpack|luggage|suitcase/i, url: 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=800&q=80' },
  { match: /coffee|espresso|cafe/i, url: 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=800&q=80' },
  { match: /tea|green tea|chai/i, url: 'https://images.unsplash.com/photo-1576092768241-dec231879fc3?auto=format&fit=crop&w=800&q=80' },
  { match: /protein|supplement|creatine|fitness|gym/i, url: 'https://images.unsplash.com/photo-1517838277536-f5f99be501cd?auto=format&fit=crop&w=800&q=80' },
  { match: /perfume|cologne|fragrance/i, url: 'https://images.unsplash.com/photo-1523293182086-7651a899d37f?auto=format&fit=crop&w=800&q=80' },
  { match: /skincare|serum|cream|cosmetics|beauty/i, url: 'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=800&q=80' },
  { match: /chair|table|desk|furniture|decor/i, url: 'https://images.unsplash.com/photo-1580481077195-c9f225bf0267?auto=format&fit=crop&w=800&q=80' },
  { match: /kitchen|blender|cookware|pan|knife/i, url: 'https://images.unsplash.com/photo-1556911220-e15b29be8c8f?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(vest|waistcoat|nehru jacket)\b/i, url: 'https://images.unsplash.com/photo-1507679799987-c73779587ccf?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(underwear|brief|boxer|trunks|innerwear|lingerie|panty)\b/i, url: 'https://images.unsplash.com/photo-1489987707025-afc232f7ea0f?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(sunglass|eyewear|goggle|aviator|wayfarer)\b/i, url: 'https://images.unsplash.com/photo-1511499767150-a48a237f0083?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(bottle|flask|thermos|tumbler)\b/i, url: 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(speaker|soundbar|bluetooth speaker)\b/i, url: 'https://images.unsplash.com/photo-1608043152269-423dbba4e7e1?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(chocolate|cocoa|candy|truffle)\b/i, url: 'https://images.unsplash.com/photo-1549007994-cb92caebd54b?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(oil|olive oil|cooking oil|hair oil)\b/i, url: 'https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(glove|mitten|thermal)\b/i, url: 'https://images.unsplash.com/photo-1542840410-3092f99611a3?auto=format&fit=crop&w=800&q=80' },
  { match: /\b(book|novel|notebook)\b/i, url: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=800&q=80' },
];

let tshirtIndex = 0;

/**
 * Map product details to a verified high-resolution photo URL
 */
export function getCuratedProductImage(title = '', category = '', tags = []) {
  const combined = `${title} ${category} ${tags.join(' ')}`.toLowerCase();
  for (const item of CATEGORY_IMAGE_MAP) {
    if (item.match.test(combined)) {
      if (item.urls) {
        const url = item.urls[tshirtIndex % item.urls.length];
        tshirtIndex++;
        return url;
      }
      return item.url;
    }
  }
  return 'https://images.unsplash.com/photo-1472851294608-062f824d29cc?auto=format&fit=crop&w=800&q=80';
}

/**
 * Fetch authentic online product images directly from retail & manufacturer CDNs
 */
const BLOCKED_IMAGE_HOSTS = [
  'lookaside.',
  'instagram.com',
  'facebook.com',
  'fbsbx.com',
  'tiktok.com',
  'pinterest.',
  'wixstatic.com',
  'bigbasket.com',
  'grofers.com',
  'ozbargain.com',
  'dreamstime.com',
  'shutterstock.com',
  'istockphoto.com',
  'alamy.com',
  '123rf.com',
  'depositphotos.com',
  'vecteezy.com',
  'wikimedia.org',
  'wikipedia.org',
  'aplus-media',
  '/images/s/al-',
  '_cr0,0,3000',
  '1x1',
  'pixel',
  'favicon',
];

const PREFERRED_IMAGE_HOSTS = [
  'm.media-amazon.com/images/i/',
  'images-na.ssl-images-amazon.com/images/i/',
  'rukminim',
  'images.unsplash.com',
];

export async function isImageUrlReachable(imgUrl, timeoutMs = 3000) {
  if (!imgUrl || typeof imgUrl !== 'string' || !imgUrl.startsWith('https://')) return false;
  const lower = imgUrl.toLowerCase();
  if (BLOCKED_IMAGE_HOSTS.some((h) => lower.includes(h))) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res = await fetch(imgUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });
    if (res.status === 405 || res.status === 403) {
      res = await fetch(imgUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          Range: 'bytes=0-1024',
        },
      });
    }
    if (!res.ok) return false;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    return ct.startsWith('image/');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRealOnlineProductImages(title = '', brand = '', category = '') {
  const cleanTitle = String(title || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 7)
    .join(' ');
  const cleanBrand = brand && brand.toLowerCase() !== 'generic' && brand.toLowerCase() !== 'smartcart select' ? brand : '';
  const searchQuery = `${cleanBrand} ${cleanTitle}`.replace(/\s+/g, ' ').trim();
  const queryTokens = `${cleanBrand} ${cleanTitle}`
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  try {
    const url = `https://www.bing.com/images/search?q=${encodeURIComponent(searchQuery)}&FORM=HDRSC2`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
      },
    });
    const html = await res.text();
    const metaRegex = /m="(\{[^"]+murl[^"]+?\})"/g;
    let match;
    const scoredCandidates = [];
    const seenUrls = new Set();
    let rank = 0;

    while ((match = metaRegex.exec(html)) !== null) {
      let obj;
      try {
        obj = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
      } catch {
        continue;
      }
      const imgUrl = String(obj?.murl || '').trim();
      if (!imgUrl.startsWith('https://') || seenUrls.has(imgUrl)) continue;
      const lower = imgUrl.toLowerCase();
      if (BLOCKED_IMAGE_HOSTS.some((h) => lower.includes(h))) continue;

      const imgTitle = String(obj?.t || '').toLowerCase();
      const haystack = `${imgTitle} ${lower}`;
      let tokenHits = 0;
      for (const tok of queryTokens) {
        if (haystack.includes(tok)) tokenHits++;
      }
      // Reject candidates whose Bing title is unrelated to the product
      const minRequiredHits = queryTokens.length >= 3 ? 2 : 1;
      if (imgTitle && queryTokens.length >= 1 && tokenHits < minRequiredHits) continue;

      seenUrls.add(imgUrl);
      const isPreferredCdn = PREFERRED_IMAGE_HOSTS.some((h) => lower.includes(h)) ? 1.5 : 0;
      const score = tokenHits * 3 + isPreferredCdn - rank * 0.25;
      scoredCandidates.push({ imgUrl, score });
      rank++;
      if (scoredCandidates.length >= 14) break;
    }

    scoredCandidates.sort((a, b) => b.score - a.score);
    const rawCandidates = scoredCandidates.map((c) => c.imgUrl);

    const verified = [];
    const checks = await Promise.all(
      rawCandidates.slice(0, 8).map(async (u) => ((await isImageUrlReachable(u, 3000)) ? u : null))
    );
    for (const u of checks) {
      if (u) verified.push(u);
    }
    if (verified.length > 0) {
      return verified;
    }
  } catch (err) {
    console.warn(`[Image Fetch] Could not fetch real image for "${title}":`, err.message);
  }
  return [];
}

/**
 * Execute raw OpenRouter Chat Completion API call with automatic resilient fallback
 */
export async function callOpenRouter({
  messages,
  model = process.env.OPENROUTER_MODEL || 'openrouter/auto',
  temperature = 0.7,
  max_tokens = 1500,
  response_format,
}) {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not configured in server/.env');
  }

  const sendRequest = async (targetModel, includeResponseFormat = true) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    const bodyObj = {
      model: targetModel,
      messages,
      temperature,
      max_tokens,
    };
    if (includeResponseFormat && response_format) {
      bodyObj.response_format = response_format;
    }
    try {
      return await fetch(OPENROUTER_ENDPOINT, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'HTTP-Referer': 'http://localhost:5173',
          'X-Title': 'SmartCart India Storefront',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(bodyObj),
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await sendRequest(model, true);

  // Retry without response_format if the routed model rejects json_object
  if (!response.ok && response_format && response.status === 400) {
    response = await sendRequest(model, false);
  }

  // If primary model fails with 404 (BYOK constraint) or 400/429 and isn't openrouter/auto, try openrouter/auto
  if (!response.ok && model !== 'openrouter/auto') {
    console.warn(`[OpenRouter] Model "${model}" returned status ${response.status}. Falling back to "openrouter/auto"...`);
    response = await sendRequest('openrouter/auto', false);
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenRouter API error (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content || '';
  return content;
}

/**
 * Parse JSON safely from an LLM completion response
 */
export function parseJSONFromLLM(rawContent = '') {
  let jsonStr = String(rawContent || '').trim();
  if (jsonStr.startsWith('```json')) jsonStr = jsonStr.slice(7);
  else if (jsonStr.startsWith('```')) jsonStr = jsonStr.slice(3);
  if (jsonStr.endsWith('```')) jsonStr = jsonStr.slice(0, -3);
  jsonStr = jsonStr.trim();

  // Strip raw control characters other than \n, \r, \t that break JSON.parse
  jsonStr = jsonStr.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');

  const firstArr = jsonStr.indexOf('[');
  const lastArr = jsonStr.lastIndexOf(']');
  const firstObj = jsonStr.indexOf('{');
  const lastObj = jsonStr.lastIndexOf('}');

  let sliceStr = jsonStr;
  if (firstObj !== -1 && lastObj > firstObj && (firstArr === -1 || firstObj < firstArr)) {
    sliceStr = jsonStr.slice(firstObj, lastObj + 1);
  } else if (firstArr !== -1 && lastArr > firstArr) {
    sliceStr = jsonStr.slice(firstArr, lastArr + 1);
  }

  return JSON.parse(sliceStr);
}

/**
 * Dynamic AI Semantic Search Judge & Disambiguator (with TTL cache)
 * Uses short 1-based numeric candidate indices so LLM responses are compact and reliable.
 */
export async function judgeSearchCandidates(query, candidates = []) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || !isValidShoppingQuery(cleanQuery)) {
    return { isValidProductIntent: false, matchingIds: [], shouldExpandCatalog: false, expansionHint: '' };
  }

  const candidateList = candidates.slice(0, 40);
  const candidateSummary = candidateList.map((p, idx) => ({
    idx: idx + 1,
    title: p.title,
    category: p.category,
    brand: p.brand,
  }));

  const cacheKey = `${cleanQuery.toLowerCase()}|v${getCatalogVersion()}|${candidateList.map((c) => c._id).join(',')}`;
  const cached = searchJudgeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  if (!process.env.OPENROUTER_API_KEY) {
    const fallbackIds = candidateList
      .filter((p) => strictTokenMatch(p, cleanQuery).matched)
      .map((p) => String(p._id));
    return {
      isValidProductIntent: true,
      matchingIds: fallbackIds,
      shouldExpandCatalog: fallbackIds.length < 3,
      expansionHint: '',
    };
  }

  try {
    const prompt = `You are a precision e-commerce search relevance judge.
User Query: "${cleanQuery}"

Candidate Products in Store:
${JSON.stringify(candidateSummary)}

Evaluate strictly and output ONLY valid JSON:
{
  "isValidProductIntent": true,
  "matchingIndices": [1, 2],
  "shouldExpandCatalog": false,
  "expansionHint": ""
}

Rules:
1. "isValidProductIntent": true ONLY if "${cleanQuery}" refers to a real consumer product sold on an Indian retail store. Set false for gibberish, random IDs, person names, abstract/unrelated words (like "man", "hello", "ravinder"), or impossible products.
2. "matchingIndices": ordered best match first, include ONLY candidate "idx" numbers that genuinely ARE the product the user intends to buy.
   - Respect compound words & true physical identity: e.g. "kneecap"/"knee cap" = orthopedic knee compression brace (NEVER baseball caps); "cap" = headwear cap (NEVER knee caps, USB flash drives, markers, or capsules); "laptop" = laptop computer (NEVER laptop backpacks, stands, cooling pads, or hubs); "osmo camera" = DJI Osmo camera specifically (NEVER generic smartphones or drones); "usb cable" = charging/data USB cable (NEVER flash drives, hubs, or audio extension cables); "books" = printed books (NEVER backpacks or chairs).
   - If NO candidates truly match, return [].
3. "shouldExpandCatalog": true if isValidProductIntent is true AND fewer than 4 candidates truly match.
4. "expansionHint": short 1-sentence instruction if shouldExpandCatalog is true describing exact product type to generate and what unrelated items to avoid.`;

    const raw = await callOpenRouter({
      messages: [
        { role: 'system', content: 'Return valid RFC-8259 JSON only.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0,
      max_tokens: 500,
      response_format: { type: 'json_object' },
    });

    const parsed = parseJSONFromLLM(raw);
    const matchingIndices = Array.isArray(parsed?.matchingIndices) ? parsed.matchingIndices : [];
    const matchingIds = [];
    const seen = new Set();
    for (const rawIdx of matchingIndices) {
      const idx = Number(rawIdx) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < candidateList.length) {
        const id = String(candidateList[idx]._id);
        if (!seen.has(id)) {
          seen.add(id);
          matchingIds.push(id);
        }
      }
    }

    const result = {
      isValidProductIntent: Boolean(parsed?.isValidProductIntent),
      matchingIds,
      shouldExpandCatalog: Boolean(parsed?.shouldExpandCatalog),
      expansionHint: String(parsed?.expansionHint || '').trim(),
    };

    searchJudgeCache.set(cacheKey, { value: result, expiresAt: Date.now() + 5 * 60 * 1000 });
    return result;
  } catch (err) {
    console.warn(`[OpenRouter Search Judge] Warning: ${err.message}. Falling back to strict token match.`);
    const fallbackIds = candidateList
      .filter((p) => strictTokenMatch(p, cleanQuery).matched)
      .map((p) => String(p._id));
    return {
      isValidProductIntent: true,
      matchingIds: fallbackIds,
      shouldExpandCatalog: fallbackIds.length < 3,
      expansionHint: '',
    };
  }
}

/**
 * Synthesize and persist missing products when user search returns 0 results
 * Returns array of saved MongoDB Product documents
 */
export async function generateProductsForQuery(searchQuery, count = 4, options = {}) {
  if (!searchQuery || !searchQuery.trim()) return [];

  const cleanQuery = searchQuery.trim();
  if (!isValidShoppingQuery(cleanQuery)) {
    console.log(`[OpenRouter] Skipping invalid/non-product query "${cleanQuery}".`);
    return [];
  }

  const lockKey = cleanQuery.toLowerCase();
  if (inFlightGenerations.has(lockKey)) {
    return inFlightGenerations.get(lockKey);
  }

  const runPromise = (async () => {
    const contextHint = options.contextHint ? `\nIMPORTANT CONTEXTUAL CONSTRAINT: ${options.contextHint}` : '';
    console.log(`[OpenRouter] Query "${cleanQuery}" needs catalog results. Requesting ${count} products from OpenRouter...`);

    const systemPrompt = `You are a product database generator for an Indian e-commerce platform.
When given a user search query, generate realistic, authentic e-commerce products sold in the Indian market across varied trusted brands and price tiers.
CRITICAL RULE: If the query is gibberish, a random string, a person's name, an impossible/non-existent product, or NOT a real physical retail product commonly sold in India, output ONLY [] (an empty JSON array) and DO NOT invent fake products.
All prices must be in Indian Rupees (₹ INR).
Output ONLY a valid JSON array of ${count} distinct products (or [] if not a valid retail product). Do not include markdown codeblocks, explanation, or backticks.
Keep descriptions concise (1-2 sentences). NEVER put unescaped double quotes inside JSON string values (write 15.6-inch instead of 15.6").
Each object in the array MUST have:
- "title": Descriptive Indian product title (string)
- "brand": Authentic brand name (string)
- "category": Must be one of: "Computers & Accessories", "Smartphones & Tablets", "Mobile Accessories", "Audio & Wearables", "Gaming & Accessories", "Electronics", "Fashion & Apparel", "Sports & Fitness", "Home & Kitchen", "Health & Personal Care", "Office & School Supplies" (string)
- "price": Selling price in INR (integer, e.g. 799, 1999, 4499, 29990)
- "mrp": Original MRP in INR (integer, strictly greater than price)
- "description": Concise 1-2 sentence description matching the exact product type and intended use (string)
- "rating": Decimal between 4.0 and 4.9 (number)
- "numReviews": Integer review count between 25 and 650 (integer)
- "countInStock": Available warehouse stock between 8 and 35 (integer)
- "tags": Array of 3-5 relevant search keyword tags (array of strings)
- "specifications": Key-value object with 3-4 short specifications (object)${contextHint}
`;

    try {
      const rawContent = await callOpenRouter({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Generate ${count} diverse, realistic products matching user intent: "${cleanQuery}" (or [] if invalid/impossible)` },
        ],
        temperature: 0.45,
        max_tokens: 3000,
      });

      let jsonStr = rawContent.trim();
      if (jsonStr.startsWith('```json')) jsonStr = jsonStr.slice(7);
      else if (jsonStr.startsWith('```')) jsonStr = jsonStr.slice(3);
      if (jsonStr.endsWith('```')) jsonStr = jsonStr.slice(0, -3);
      jsonStr = jsonStr.trim().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');

      const startIdx = jsonStr.indexOf('[');
      const endIdx = jsonStr.lastIndexOf(']');
      const objStartIdx = jsonStr.indexOf('{');
      const objEndIdx = jsonStr.lastIndexOf('}');

      let sliceStr = jsonStr;
      if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
        if (objStartIdx !== -1 && objStartIdx < startIdx && objEndIdx > endIdx) {
          sliceStr = jsonStr.slice(objStartIdx, objEndIdx + 1);
        } else {
          sliceStr = jsonStr.slice(startIdx, endIdx + 1);
        }
      }

      let parsed = [];
      try {
        const rawParsed = JSON.parse(sliceStr);
        if (Array.isArray(rawParsed)) {
          parsed = rawParsed;
        } else if (rawParsed && typeof rawParsed === 'object') {
          parsed = rawParsed.products || rawParsed.items || rawParsed.data || [];
        }
      } catch {
        const recovered = [];
        let depth = 0;
        let objStart = -1;
        let inString = false;
        let escaped = false;
        for (let i = 0; i < sliceStr.length; i++) {
          const ch = sliceStr[i];
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === '\\') {
            escaped = true;
            continue;
          }
          if (ch === '"') {
            inString = !inString;
            continue;
          }
          if (!inString) {
            if (ch === '{') {
              if (depth === 0) objStart = i;
              depth++;
            } else if (ch === '}') {
              depth--;
              if (depth === 0 && objStart !== -1) {
                try {
                  const candidate = JSON.parse(sliceStr.slice(objStart, i + 1));
                  if (candidate && candidate.title) recovered.push(candidate);
                } catch {
                  // skip malformed object
                }
                objStart = -1;
              }
            }
          }
        }
        parsed = recovered;
      }

      if (!Array.isArray(parsed) || parsed.length === 0) {
        console.log(`[OpenRouter] No valid products returned for "${cleanQuery}".`);
        return [];
      }

      // Process and persist into MongoDB
      const createdDocs = [];
      for (const item of parsed) {
        if (!item || !item.title) continue;
        const price = Number(item.price) || 999;
        const mrp = Number(item.mrp) && Number(item.mrp) > price ? Number(item.mrp) : Math.round(price * 1.35);
        const title = String(item.title).trim();
        const brand = String(item.brand || 'SmartCart Select').trim();
        const rawCategory = String(item.category || 'Electronics').trim();
        const description = String(item.description || title).trim();
        const tags = Array.isArray(item.tags) ? item.tags : [cleanQuery.toLowerCase()];

        const classified = classifyProduct({ title, brand, category: rawCategory, tags, description });
        const category = classified.category;

        // Ensure at least one core token from cleanQuery appears in generated title/tags/category unless contextHint broadened query
        if (!options.skipTokenCheck && !strictTokenMatch({ title, brand, category, tags }, cleanQuery).matched) {
          // Check compound/word presence lightly so valid synonyms like "sneakers" for "running shoes" still pass
          const qWords = cleanQuery.toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
          const metaStr = `${title} ${brand} ${category} ${tags.join(' ')}`.toLowerCase();
          const anyWordPresent = qWords.some((w) => metaStr.includes(w));
          if (!anyWordPresent) {
            console.warn(`[OpenRouter] Discarded unrelated item "${title}" for query "${cleanQuery}".`);
            continue;
          }
        }

        const existing = await Product.findOne({
          title: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
        if (existing) {
          createdDocs.push(existing);
          continue;
        }

        const realImages = await fetchRealOnlineProductImages(title, brand, category);
        const image = realImages.length > 0 ? realImages[0] : getCuratedProductImage(title, category, tags);
        const images = realImages.length > 0 ? realImages.slice(0, 4) : [image];

        const embedding = await generateEmbedding(`${title} ${brand} ${category} ${description} ${tags.join(' ')}`);

        const product = await Product.create({
          title,
          brand,
          category,
          price,
          mrp,
          description,
          image,
          images,
          rating: Number(item.rating) || 4.5,
          numReviews: Number(item.numReviews) || 48,
          countInStock: Number(item.countInStock) || 15,
          tags,
          specifications: item.specifications || {},
          embedding,
        });

        createdDocs.push(product);
      }

      if (createdDocs.length > 0) {
        bumpCatalogVersion();
      }
      console.log(`[OpenRouter] Successfully generated & persisted ${createdDocs.length} products in MongoDB for "${cleanQuery}"!`);
      return createdDocs;
    } catch (err) {
      console.error(`[OpenRouter] Failed to generate products for query "${cleanQuery}":`, err.message);
      return [];
    }
  })();

  inFlightGenerations.set(lockKey, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightGenerations.delete(lockKey);
  }
}

/**
 * Background self-heal: find products in MongoDB with generic Unsplash fallbacks,
 * watermarked stock domains, or broken/missing image URLs and refresh them with
 * verified product photos.
 */
export async function repairGenericOrBrokenProductImages(batchLimit = 120) {
  const badRegex = /images\.unsplash\.com|dreamstime\.com|shutterstock\.com|istockphoto\.com|alamy\.com|123rf\.com|depositphotos\.com|vecteezy\.com|lookaside\.|instagram\.com|facebook\.com|fbsbx\.com|wixstatic\.com|aplus-media|\/images\/s\/al-/i;
  try {
    const candidates = await Product.find({
      $or: [
        { image: { $exists: false } },
        { image: '' },
        { image: badRegex },
      ],
    })
      .limit(batchLimit)
      .select('_id title brand category image images')
      .lean();

    if (candidates.length === 0) return { checked: 0, repaired: 0 };

    let repaired = 0;
    for (const p of candidates) {
      let liveUrls = await fetchRealOnlineProductImages(p.title, p.brand || '', p.category || '');
      if (liveUrls.length === 0 && p.brand) {
        liveUrls = await fetchRealOnlineProductImages(p.title, '', p.category || '');
      }
      if (liveUrls.length > 0) {
        await Product.updateOne(
          { _id: p._id },
          { $set: { image: liveUrls[0], images: liveUrls.slice(0, 4) } }
        );
        repaired++;
      }
    }

    if (repaired > 0) {
      bumpCatalogVersion();
      console.log(`[Image Self-Heal] Repaired ${repaired}/${candidates.length} product images in MongoDB.`);
    }
    return { checked: candidates.length, repaired };
  } catch (err) {
    console.warn(`[Image Self-Heal] Error: ${err.message}`);
    return { checked: 0, repaired: 0 };
  }
}
