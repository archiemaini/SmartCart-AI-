
import Product from '../models/Product.js';
import { generateEmbedding } from './ragService.js';
import { classifyProduct } from './catalogClassifier.js';

const RAINFOREST_URL = 'https://api.rainforestapi.com/request';

// Product categories to fetch from Amazon India
const SEARCH_TERMS = [
  'laptops',
  'smartphones',
  'wireless headphones',
  'smart watches',
  'gaming accessories'
];

// Standardize categories for our storefront
function normalizeCategory(rawCat, product = {}) {
  return classifyProduct({
    ...product,
    category: rawCat
  }).category;
}

// Convert Rainforest price into a number
function getPrice(price) {
  if (typeof price?.value === 'number') {
    return price.value;
  }

  return Number(price?.value) || 0;
}

// Fetch products directly from Rainforest API
export async function fetchExternalRealProducts() {
  const apiKey = process.env.RAINFOREST_API_KEY;

  if (!apiKey) {
    throw new Error('RAINFOREST_API_KEY is missing from .env');
  }

  const allProducts = [];
  const seenASINs = new Set();

  for (const searchTerm of SEARCH_TERMS) {
    console.log(`[Ingestion] Fetching: ${searchTerm}`);

    const params = new URLSearchParams({
      api_key: apiKey,
      type: 'search',
      amazon_domain: 'amazon.in',
      search_term: searchTerm,
      number_of_results: '10',
      exclude_sponsored: 'true'
    });

    const response = await fetch(
      `${RAINFOREST_URL}?${params.toString()}`
    );

    if (!response.ok) {
      throw new Error(
        `Rainforest API request failed: ${response.status}`
      );
    }

    const data = await response.json();

    if (data.request_info?.success === false) {
      throw new Error(
        data.request_info.message || 'Rainforest API request failed'
      );
    }

    const searchResults = data.search_results || [];

    for (const item of searchResults) {
      // ASIN is Amazon's unique product identifier
      if (!item.asin || seenASINs.has(item.asin)) {
        continue;
      }

      seenASINs.add(item.asin);

      const productData = {
        title: item.title || 'Unknown Product',
        brand: item.brand || 'Unknown',
        category: normalizeCategory(searchTerm, item),

        price: getPrice(item.price),
        description: item.title || '',

        image: item.image || '',
        images: item.image ? [item.image] : [],

        rating: item.rating || 0,
        numReviews: item.ratings_total || 0,

        // Demo inventory, not Amazon's actual stock
        countInStock: 10,

        tags: [
          searchTerm,
          item.brand || 'Unknown'
        ],

        specifications: {},
        reviews: []
      };

      allProducts.push(productData);
    }

    console.log(
      `[Ingestion] Received ${searchResults.length} results for ${searchTerm}`
    );
  }

  console.log(
    `[Ingestion] Total unique products fetched: ${allProducts.length}`
  );

  return allProducts;
}

// Generate embeddings and synchronize products into MongoDB
export async function syncRealProductsIntoDB() {
  console.log('[Ingestion] Starting Rainforest product synchronization...');

  const realProducts = await fetchExternalRealProducts();

  const productsWithEmbeddings = [];

  for (const product of realProducts) {
    const embeddingText = `
      ${product.title}
      ${product.brand}
      ${product.category}
      ${product.description}
      ${(product.tags || []).join(' ')}
    `;

    const embedding = await generateEmbedding(embeddingText);

    productsWithEmbeddings.push({
      ...product,
      embedding
    });
  }

  await Product.deleteMany({});

  const inserted = await Product.insertMany(productsWithEmbeddings);

  console.log(
    `[Ingestion] Successfully inserted ${inserted.length} products into MongoDB`
  );

  return inserted;
}
