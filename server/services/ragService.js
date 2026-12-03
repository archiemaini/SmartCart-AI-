/**
 * =====================================================================
 * Intelligent RAG (Retrieval-Augmented Generation) Pipeline (Feature 3)
 * - Dense Vector Embeddings & Cosine Similarity Vector Retrieval
 * - Access to the complete MongoDB Product Database
 * - Google Gemini LLM API integration with Fallback Reasoning Engine
 * - Natural language queries: budget filters, specs, camera, gaming, and side-by-side comparisons
 * =====================================================================
 */
import { GoogleGenerativeAI } from '@google/generative-ai';
import Product from '../models/Product.js';
import { searchAmazonAndPersist } from './amazonSearchService.js';
import { strictTokenMatch, isValidShoppingQuery } from './catalogClassifier.js';

// Vector dimension for dynamic subword semantic embeddings
const EMBEDDING_DIM = 64;

let catalogVersion = 1;
export function getCatalogVersion() {
  return catalogVersion;
}
export function bumpCatalogVersion() {
  catalogVersion += 1;
  return catalogVersion;
}

/**
 * Generate a normalized dense semantic embedding vector for a piece of text.
 * When GEMINI_API_KEY is available, calls Gemini text-embedding-004;
 * Otherwise uses a dynamic token + bigram + character n-gram vectorizer
 * with zero hardcoded domain keyword lists.
 */
export async function generateEmbedding(text = '') {
  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && apiKey !== 'your_gemini_api_key_here') {
    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const embeddingModel = genAI.getGenerativeModel({ model: 'text-embedding-004' });
      const result = await embeddingModel.embedContent(text.slice(0, 1000));
      if (result.embedding?.values) {
        return normalizeVector(result.embedding.values.slice(0, EMBEDDING_DIM));
      }
    } catch (err) {
      console.warn(`[RAG] Gemini Embedding API warning (${err.message}). Using dynamic n-gram vectorizer.`);
    }
  }

  return createSemanticVector(text);
}

function hashToBucket(str, seed = 0) {
  let hash = 2166136261 ^ seed;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % EMBEDDING_DIM;
}

/**
 * Create a normalized dense float vector from arbitrary text using
 * dynamic word unigrams, word bigrams, and character trigrams (no hardcoded keyword lists)
 */
function createSemanticVector(text) {
  const vec = new Float64Array(EMBEDDING_DIM);
  const normalized = String(text || '').toLowerCase();
  const tokens = normalized.match(/\b[a-z0-9]{2,}\b/g) || [];

  // 1. Word unigram projections (highest weight)
  for (const token of tokens) {
    vec[hashToBucket(token, 11)] += 2.0;
    // Character 3-grams handle compound words & morphological variants dynamically
    if (token.length >= 4) {
      for (let i = 0; i <= token.length - 3; i++) {
        vec[hashToBucket(token.slice(i, i + 3), 37)] += 0.35;
      }
    }
  }

  // 2. Word bigram projections for phrase semantics ("knee cap", "laptop bag", "running shoes")
  for (let i = 0; i < tokens.length - 1; i++) {
    vec[hashToBucket(`${tokens[i]}_${tokens[i + 1]}`, 73)] += 2.5;
  }

  return normalizeVector(Array.from(vec));
}

/**
 * Normalize vector to unit length for exact cosine similarity via dot product
 */
function normalizeVector(vec) {
  let mag = 0;
  for (let i = 0; i < vec.length; i++) {
    mag += vec[i] * vec[i];
  }
  mag = Math.sqrt(mag);
  if (mag === 0) return vec;
  return vec.map((v) => Number((v / mag).toFixed(6)));
}

/**
 * Compute cosine similarity between two unit vectors
 */
export function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
  }
  return dot;
}

/**
 * Extract numerical budget constraint from natural language
 * e.g. "under 50000", "below ₹25,000", "within 60k", "less than 1500"
 */
export function extractPriceConstraint(queryText) {
  // Strip commas so ₹50,000 becomes 50000
  const text = queryText.toLowerCase().replace(/,/g, '');

  // Pattern: "under 50k" or "within 60k"
  const kMatch = text.match(/(?:under|below|less than|within|around|budget of)?\s*(?:₹|rs\.?|inr)?\s*(\d{1,4})\s*k\b/i);
  if (kMatch) {
    return Number(kMatch[1]) * 1000;
  }

  const numMatch = text.match(/(?:under|below|less than|within|around|budget of|max)\s*(?:₹|rs\.?|inr)?\s*(\d{2,7})/i);
  if (numMatch) {
    return Number(numMatch[1]);
  }

  const rawRupee = text.match(/(?:₹|rs\.?)\s*(\d{2,7})/i);
  if (rawRupee && (text.includes('under') || text.includes('below') || text.includes('less') || text.includes('budget') || text.includes('within'))) {
    return Number(rawRupee[1]);
  }

  return null;
}

const CHAT_FILLER_WORDS = new Set([
  'show', 'me', 'find', 'search', 'for', 'looking', 'want', 'need', 'buy', 'get',
  'suggest', 'recommend', 'recommendations', 'best', 'good', 'top', 'cheap',
  'affordable', 'budget', 'nice', 'some', 'any', 'please', 'can', 'you', 'give',
  'under', 'below', 'less', 'than', 'above', 'over', 'around', 'within', 'rs',
  'inr', 'rupees', 'price', 'do', 'have', 'carry', 'sell', 'is', 'are', 'there',
  'a', 'an', 'the', 'of', 'in', 'with', 'to', 'on', 'i', 'im',
]);

export function extractProductSearchPhrase(query = '') {
  const cleaned = String(query || '')
    .toLowerCase()
    .replace(/₹\s*\d+(?:,\d+)*(?:\.\d+)?/g, ' ')
    .replace(/\b(?:under|below|less\s+than|above|over|around|within|rs\.?|inr)\s*\d+(?:,\d+)*k?\b/gi, ' ')
    .replace(/[^\w\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !CHAT_FILLER_WORDS.has(w) && !/^\d+k?$/.test(w))
    .join(' ')
    .trim();
  return cleaned || String(query || '').trim();
}

/**
 * RAG Vector Retrieval: Retrieve top matching products from MongoDB
 * using vector embeddings + structured metadata constraints
 */
export async function retrieveProductsRAG(queryText, limit = 4) {
  const maxPrice = extractPriceConstraint(queryText);
  const queryEmbedding = await generateEmbedding(queryText);
  const qLower = queryText.toLowerCase();

  // Initial MongoDB filter
  const filter = {};
  if (maxPrice) {
    filter.price = { $lte: maxPrice };
  }

  // Dynamic query token extraction without hardcoded category keyword branches
  const STOPWORDS = new Set([
    'suggest', 'show', 'find', 'best', 'good', 'cheap', 'budget', 'under', 'below', 'less', 'than',
    'within', 'around', 'price', 'product', 'products', 'item', 'items', 'with', 'for', 'the', 'and',
    'a', 'an', 'in', 'on', 'at', 'to', 'of', 'me', 'some', 'give', 'can', 'you', 'i', 'want', 'need', 'buy', 'looking', 'rs', 'inr'
  ]);
  const contentWords = qLower
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^\d+k?$/.test(w));

  if (contentWords.length > 0) {
    const wordRegexes = contentWords.map((w) => new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
    filter.$or = [
      { title: { $in: wordRegexes } },
      { category: { $in: wordRegexes } },
      { brand: { $in: wordRegexes } },
      { tags: { $in: wordRegexes } },
    ];
  }

  // Fetch candidates from MongoDB
  let candidates = await Product.find(filter)
    .select('+embedding')
    .limit(80)
    .lean();

  if (candidates.length === 0) {
    return [];
  }

  // Filter candidates by strict token match first so partial overlap (e.g. "wireless" matching mouse for earbuds) is excluded
  const searchPhrase = extractProductSearchPhrase(queryText);
  const strictCandidates = candidates.filter((p) => strictTokenMatch(p, searchPhrase).matched);
  const pool = strictCandidates;
  if (pool.length === 0) {
    return [];
  }

  // Compute dynamic Cosine Similarity + whole-word metadata match score
  const scored = pool.map((p) => {
    const pVec =
      p.embedding && p.embedding.length === EMBEDDING_DIM
        ? p.embedding
        : createSemanticVector(`${p.title} ${p.brand} ${p.category} ${p.description} ${(p.tags || []).join(' ')}`);

    const similarity = cosineSimilarity(queryEmbedding, pVec);

    let termBoost = 0;
    const titleLower = (p.title || '').toLowerCase();
    const metaLower = `${p.brand || ''} ${p.category || ''} ${(p.tags || []).join(' ')}`.toLowerCase();
    for (const w of contentWords) {
      const reg = new RegExp(`\\b${w}(s|es)?\\b`, 'i');
      if (reg.test(titleLower)) termBoost += 0.35;
      else if (reg.test(metaLower)) termBoost += 0.15;
    }

    return {
      product: p,
      score: similarity + termBoost + (p.rating ? p.rating * 0.03 : 0),
    };
  });

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((s) => s.product);
}

/**
 * Handle Product Comparison Query
 * e.g. "Compare these two products", "Compare Lenovo and Asus", "Compare Google Pixel and Samsung"
 */
export async function handleProductComparison(queryText, sessionProducts = []) {
  const queryLower = queryText.toLowerCase();
  let productsToCompare = [];

  // Check if session has previous products to compare
  if (sessionProducts.length >= 2 && (queryLower.includes('compare these') || queryLower.includes('compare both') || queryLower.includes('which one is better'))) {
    productsToCompare = sessionProducts.slice(0, 2);
  } else {
    // Search for named products in the query
    const words = queryText.replace(/[^\w\s]/g, '').split(' ').filter((w) => w.length > 3 && !['compare', 'these', 'between', 'which', 'better', 'versus'].includes(w.toLowerCase()));
    
    if (words.length >= 2) {
      const p1 = await Product.findOne({ $text: { $search: words[0] } }).lean();
      const p2 = await Product.findOne({ $text: { $search: words[1] } }).lean();
      if (p1 && p2 && String(p1._id) !== String(p2._id)) {
        productsToCompare = [p1, p2];
      }
    }

    if (productsToCompare.length < 2) {
      // Fallback: pick top 2 relevant products
      productsToCompare = await retrieveProductsRAG(queryText, 2);
    }
  }

  if (productsToCompare.length < 2) {
    return null;
  }

  const [a, b] = productsToCompare;
  const priceDiff = Math.abs(a.price - b.price);
  const cheaper = a.price < b.price ? a : b;

  const comparisonMarkdown = `
### ⚖️ Side-by-Side Product Comparison

| Feature | **${a.title}** | **${b.title}** |
| :--- | :--- | :--- |
| **Brand** | ${a.brand} | ${b.brand} |
| **Category** | ${a.category} | ${b.category} |
| **Price** | **₹${a.price.toLocaleString('en-IN')}** | **₹${b.price.toLocaleString('en-IN')}** |
| **MRP (Savings)** | ₹${a.mrp.toLocaleString('en-IN')} (${Math.round(((a.mrp - a.price) / a.mrp) * 100)}% off) | ₹${b.mrp.toLocaleString('en-IN')} (${Math.round(((b.mrp - b.price) / b.mrp) * 100)}% off) |
| **Rating** | ⭐ ${a.rating} / 5 (${a.numReviews} reviews) | ⭐ ${b.rating} / 5 (${b.numReviews} reviews) |
| **Stock** | ${a.countInStock > 0 ? `${a.countInStock} units in stock` : 'Out of stock'} | ${b.countInStock > 0 ? `${b.countInStock} units in stock` : 'Out of stock'} |

#### 💡 Expert Verdict:
• **Value Pick:** **${cheaper.title}** is more affordable by **₹${priceDiff.toLocaleString('en-IN')}**.
• **Performance & Quality:** **${a.rating >= b.rating ? a.title : b.title}** carries higher customer ratings.
• You can add either item to your cart directly below or click **Buy Now** to proceed straight to checkout!
  `.trim();

  return {
    reply: comparisonMarkdown,
    products: productsToCompare,
    isComparison: true,
  };
}

/**
 * Intelligent Shopping Assistant LLM Pipeline
 * Retrieves RAG products, passes context into LLM, and formats rich response
 */
export async function processChatQuery(userMessage, conversationHistory = []) {
  const query = userMessage.trim();

  // 1. Check for product comparison intent
  if (query.toLowerCase().includes('compare') || query.toLowerCase().includes('vs ') || query.toLowerCase().includes('difference between')) {
    const comparisonResult = await handleProductComparison(query, conversationHistory);
    if (comparisonResult) {
      return comparisonResult;
    }
  }

  // 2. Extract clean product intent and retrieve strictly matching RAG products
  const cleanPhrase = extractProductSearchPhrase(query);
  const maxPrice = extractPriceConstraint(query);
  let retrievedProducts = await retrieveProductsRAG(cleanPhrase, 5);

  // If fewer than 3 true matches in MongoDB, fetch real Amazon India products via Rainforest API
  if (retrievedProducts.length < 3 && isValidShoppingQuery(cleanPhrase)) {
    try {
      const amazonRes = await searchAmazonAndPersist(cleanPhrase, 5);
      if (amazonRes?.products?.length > 0) {
        const budgetFiltered = maxPrice
          ? amazonRes.products.filter((p) => Number(p.price) <= maxPrice)
          : amazonRes.products;
        retrievedProducts = (budgetFiltered.length > 0 ? budgetFiltered : amazonRes.products).slice(0, 5);
      }
    } catch (gErr) {
      console.warn(`[RAG] Rainforest product lookup warning: ${gErr.message}`);
    }
  }

  // 3. Generate Response via Gemini (if configured) or Local RAG Engine (no OpenRouter dependency)
  let reply = '';

  // Fallback to Gemini if OpenRouter didn't produce a reply
  const apiKey = process.env.GEMINI_API_KEY;
  if (!reply && apiKey && apiKey !== 'your_gemini_api_key_here' && retrievedProducts.length > 0) {
    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: process.env.GEMINI_MODEL || 'gemini-1.5-flash',
      });

      const productContext = retrievedProducts.map((p, idx) => `
Product ${idx + 1}:
- Title: ${p.title}
- Brand: ${p.brand}
- Category: ${p.category}
- Price: ₹${p.price.toLocaleString('en-IN')} (MRP: ₹${p.mrp.toLocaleString('en-IN')})
- Rating: ${p.rating}/5 (${p.numReviews} reviews)
- Stock: ${p.countInStock}
- Description: ${p.description}
- Key Specs: ${JSON.stringify(p.specifications || {})}
      `).join('\n\n');

      const prompt = `
You are SmartCart's expert AI Shopping Consultant in India.
User Query: "${query}"

Here are the top retrieved products from our MongoDB product catalog matching the user's criteria:
${productContext}

Instructions:
1. Address the user's specific request warmly and directly.
2. Highlight why these specific models are great picks (e.g. processor, camera quality, gaming audio, budget savings in ₹).
3. Mention key specifications clearly using bullet points.
4. Keep your tone professional, concise, and helpful. All prices must be quoted in Indian Rupees (₹).
      `;

      const result = await model.generateContent(prompt);
      reply = result.response.text();
    } catch (err) {
      console.warn(`[RAG] Gemini generation failed (${err.message}). Using local reasoning response.`);
    }
  }

  // Generic data-driven fallback if external LLMs did not produce a reply
  if (!reply) {
    if (retrievedProducts.length > 0) {
      const topSummary = retrievedProducts
        .slice(0, 3)
        .map((p) => `• **${p.title}** (${p.category}) — **₹${Number(p.price || 0).toLocaleString('en-IN')}** (⭐ ${p.rating || 4.5}/5)`)
        .join('\n');
      reply = maxPrice
        ? `Here are top matching products under **₹${maxPrice.toLocaleString('en-IN')}** from our store catalog:\n\n${topSummary}`
        : `Here are the top matching products from our store catalog:\n\n${topSummary}`;
    } else {
      reply = `I couldn't find matching products for "${query}" in our catalog right now. Try describing the exact product type or budget you're looking for.`;
    }
  }

  return {
    reply,
    products: retrievedProducts,
    maxPrice,
  };
}
