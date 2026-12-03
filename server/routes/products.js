/**
 * =====================================================================
 * Product Routes: Public Browsing, Search, Filters,
 * Real API Sync, and Admin Role-Based Management (Feature 2 & 5)
 * =====================================================================
 */
import express from 'express';
import Product from '../models/Product.js';
import { protect, adminOnly, optionalAuth } from '../middleware/auth.js';
import { upload } from '../middleware/upload.js';
import { syncRealProductsIntoDB } from '../services/productIngestionService.js';
import { generateEmbedding, cosineSimilarity, bumpCatalogVersion } from '../services/ragService.js';
import { generateProductsForQuery, judgeSearchCandidates } from '../services/openRouterService.js';
import { searchAmazonAndPersist } from '../services/amazonSearchService.js';
import { recordUserSearch } from '../services/recommendationService.js';
import {
  extractQueryTokens,
  strictTokenMatch,
  deduplicateProducts,
  classifyProduct,
  isValidShoppingQuery,
} from '../services/catalogClassifier.js';

const router = express.Router();

/**
 * @route   GET /api/products
 * @desc    Fetch products with AI Semantic Dense Vector Search, category filters, and sorting
 * @access  Public
 */
router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const {
      search = '',
      category = '',
      minPrice,
      maxPrice,
      page,
      limit,
      sort = search.trim() ? 'relevance' : 'oldest',
    } = req.query;

    const filter = {
      category: { $nin: ['Toys & Games', 'toys & games', 'Toys and Games'] },
    };

    // Category Filter
    if (category.trim()) {
      const catList = category.split(',').map((c) => c.trim()).filter(Boolean);
      if (catList.length === 1) {
        filter.category = catList[0];
      } else if (catList.length > 1) {
        filter.category = { $in: catList };
      }
    }

    // Price Bounds in INR (₹)
    if (minPrice !== undefined || maxPrice !== undefined) {
      filter.price = {};
      if (minPrice !== undefined && minPrice !== '') filter.price.$gte = Number(minPrice);
      if (maxPrice !== undefined && maxPrice !== '') filter.price.$lte = Number(maxPrice);
    }

    let products = [];
    let total = 0;

    // Dynamic Context-Aware Semantic Search (zero hardcoded keyword rules)
    if (search.trim()) {
      const qClean = search
        .trim()
        .replace(/[.,;!?]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (!isValidShoppingQuery(qClean)) {
        products = [];
        total = 0;
      } else {
        // Primary: Live Amazon India Top-10 Search + Dynamic MongoDB Catalog Expansion
        const amazonResult = await searchAmazonAndPersist(qClean, 10);
        if (amazonResult && Array.isArray(amazonResult.products) && amazonResult.products.length > 0) {
          let filteredAmazon = amazonResult.products;
          if (filter.category) {
            const allowedCats = filter.category.$in || [filter.category];
            const catFiltered = filteredAmazon.filter((p) => allowedCats.includes(p.category));
            if (catFiltered.length > 0) filteredAmazon = catFiltered;
          }
          if (filter.price?.$gte !== undefined) {
            filteredAmazon = filteredAmazon.filter((p) => p.price >= filter.price.$gte);
          }
          if (filter.price?.$lte !== undefined) {
            filteredAmazon = filteredAmazon.filter((p) => p.price <= filter.price.$lte);
          }
          products = filteredAmazon.slice(0, 10);
          if (sort === 'price-asc') {
            products.sort((a, b) => a.price - b.price);
          } else if (sort === 'price-desc') {
            products.sort((a, b) => b.price - a.price);
          } else if (sort === 'rating') {
            products.sort((a, b) => (b.rating || 0) - (a.rating || 0));
          } else if (sort === 'newest') {
            products.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
          } else if (sort === 'oldest') {
            products.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
          }
          total = products.length;
        } else {
          const tokens = extractQueryTokens(qClean);
        const compactQuery = qClean.toLowerCase().replace(/\s+/g, '');
        const queryEmbedding = await generateEmbedding(qClean);

        const allInFilter = await Product.find(filter).select('+embedding').lean();

        // Step 1: Gather pre-candidates matching tokens or compound word in title/brand/tags/category
        const preCandidates = [];
        for (const p of allInFilter) {
          const title = String(p.title || '');
          const meta = `${title} ${p.brand || ''} ${p.category || ''} ${(p.tags || []).join(' ')}`;
          const compactMeta = meta.toLowerCase().replace(/\s+/g, '');

          let lexicalScore = 0;
          if (compactQuery.length >= 4 && compactMeta.includes(compactQuery)) {
            lexicalScore += 8;
          }
          for (const t of tokens) {
            const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const reg = new RegExp(`\\b${esc}(s|es)?\\b`, 'i');
            if (reg.test(title)) lexicalScore += 4;
            else if (reg.test(meta)) lexicalScore += 1.5;
          }

          if (lexicalScore > 0) {
            const sim = p.embedding?.length === 64 ? cosineSimilarity(queryEmbedding, p.embedding) : 0;
            preCandidates.push({ product: p, score: lexicalScore + sim });
          }
        }

        preCandidates.sort((a, b) => b.score - a.score);
        let candidateSlice = deduplicateProducts(
          preCandidates.map((c) => c.product),
          { maxPerCategoryVariant: 5 }
        ).slice(0, 40);

        // Step 2: Dynamic AI Semantic Judge disambiguates intent & validates real product query
        let judgment = await judgeSearchCandidates(qClean, candidateSlice);

        if (!judgment.isValidProductIntent) {
          products = [];
        } else {
          let matchedMap = new Map(candidateSlice.map((p) => [String(p._id), p]));
          let matched = judgment.matchingIds.map((id) => matchedMap.get(id)).filter(Boolean);

          // Step 3: Expand catalog dynamically via OpenRouter if valid query has < 4 true matches
          if (
            matched.length < 4 &&
            (judgment.shouldExpandCatalog || matched.length < 4) &&
            !category.trim() &&
            process.env.OPENROUTER_API_KEY
          ) {
            try {
              const generated = await generateProductsForQuery(qClean, 10, {
                contextHint: judgment.expansionHint || '',
                skipTokenCheck: Boolean(judgment.expansionHint),
              });
              if (generated && generated.length > 0) {
                const plainGenerated = generated.map((g) => (g.toObject ? g.toObject() : g));
                const combinedPool = deduplicateProducts([...matched, ...plainGenerated, ...candidateSlice], {
                  maxPerCategoryVariant: 5,
                }).slice(0, 40);
                judgment = await judgeSearchCandidates(qClean, combinedPool);
                matchedMap = new Map(combinedPool.map((p) => [String(p._id), p]));
                const judgedMatched = judgment.isValidProductIntent
                  ? judgment.matchingIds.map((id) => matchedMap.get(id)).filter(Boolean)
                  : [];
                matched = judgedMatched.length >= matched.length
                  ? judgedMatched
                  : deduplicateProducts([...matched, ...plainGenerated], { maxPerCategoryVariant: 5 });
              }
            } catch (err) {
              console.warn(`[OpenRouter Catalog Auto-Fetch] Error: ${err.message}`);
            }
          }

          products = deduplicateProducts(matched, { maxPerCategoryVariant: 4 });

          if (sort === 'price-asc') {
            products.sort((a, b) => a.price - b.price);
          } else if (sort === 'price-desc') {
            products.sort((a, b) => b.price - a.price);
          } else if (sort === 'rating') {
            products.sort((a, b) => (b.rating || 0) - (a.rating || 0));
          } else if (sort === 'newest') {
            products.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
          } else if (sort === 'oldest') {
            products.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
          }
        }

        total = products.length;
        }
      }
    } else {
      // Standard browsing / category filter
      let sortOptions = { createdAt: 1 };
      if (sort === 'oldest') sortOptions = { createdAt: 1 };
      if (sort === 'newest') sortOptions = { createdAt: -1 };
      if (sort === 'price-asc') sortOptions = { price: 1 };
      if (sort === 'price-desc') sortOptions = { price: -1 };
      if (sort === 'rating') sortOptions = { rating: -1, numReviews: -1 };

      const allMatched = await Product.find(filter).sort(sortOptions).lean();
      products = allMatched;
      total = allMatched.length;
    }

    // Optional pagination support without breaking full-catalog callers
    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Number(limit) > 0 ? Math.min(100, Number(limit)) : null;
    let paginatedProducts = products;
    if (limitNum) {
      const start = (pageNum - 1) * limitNum;
      paginatedProducts = products.slice(start, start + limitNum);
    }

    if (search.trim() && req.user?._id && products.length > 0) {
      await recordUserSearch(req.user._id, search.trim(), products.slice(0, 2)).catch(() => {});
    }

    res.json({
      products: paginatedProducts,
      total,
      count: paginatedProducts.length,
      page: pageNum,
      pages: limitNum ? Math.max(1, Math.ceil(total / limitNum)) : 1,
      hasMore: limitNum ? pageNum * limitNum < total : false,
      isSemanticSearch: Boolean(search.trim()),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/products/filters
 * @desc    Get aggregated categories with product counts and INR price bounds
 * @access  Public
 */
router.get('/filters', async (req, res, next) => {
  try {
    const [categories, priceBounds] = await Promise.all([
      Product.aggregate([
        { $match: { category: { $nin: ['Toys & Games', 'toys & games', 'Toys and Games', 'toys and games'] } } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $project: { _id: 0, name: '$_id', count: 1 } },
        { $sort: { name: 1 } },
      ]),
      Product.aggregate([
        { $group: { _id: null, min: { $min: '$price' }, max: { $max: '$price' } } },
      ]),
    ]);

    res.json({
      categories,
      priceRange: priceBounds[0] ? { min: priceBounds[0].min, max: priceBounds[0].max } : { min: 0, max: 150000 },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/products/sync-real (and /sync-public)
 * @desc    Fetch and sync real products from public APIs in INR into MongoDB (Feature 2)
 * @access  Admin Only (or first-time seed)
 */
router.post(['/sync-real', '/sync-public'], optionalAuth, async (req, res, next) => {
  try {
    // Check if products already exist; if so, require admin permissions
    const count = await Product.countDocuments();
    if (count > 0 && (!req.user || req.user.role !== 'admin')) {
      return res.status(403).json({ message: 'Administrative access required to sync product catalog.' });
    }

    const inserted = await syncRealProductsIntoDB();

    res.json({
      message: `Successfully ingested and synced ${inserted.length} real products from Amazon Berkeley Objects dataset into MongoDB!`,
      count: inserted.length,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/products/:id
 * @desc    Fetch single product by ID and record user view for recommendations
 * @access  Public
 */
router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const related = await Product.find({
      category: product.category,
      _id: { $ne: product._id },
    }).limit(4);

    res.json({ product, related });
  } catch (error) {
    next(error);
  }
});

// ─────────────────────────────────────────────────────────────
// Admin-Restricted Product Management APIs (Feature 5)
// ─────────────────────────────────────────────────────────────

/**
 * @route   POST /api/products
 * @desc    Add a new product with file upload or image URL
 * @access  Private (Admin Only)
 */
router.post('/', protect, adminOnly, upload.single('image'), async (req, res, next) => {
  try {
    const { title, brand, category, price, mrp, description, countInStock, imageUrl, tags } = req.body;

    let image = imageUrl;
    if (req.file) {
      image = `/uploads/${req.file.filename}`;
    }

    if (!image) {
      return res.status(400).json({ message: 'Product image is required (upload file or provide imageUrl)' });
    }

    if (!title || !price || !category) {
      return res.status(400).json({ message: 'Title, category, and price in INR are required' });
    }

    // Generate vector embedding for RAG
    const embedding = await generateEmbedding(`${title} ${brand || ''} ${category} ${description || ''}`);

    const newProduct = await Product.create({
      title: title.trim(),
      brand: (brand || 'Generic').trim(),
      category: category.trim(),
      price: Number(price),
      mrp: mrp ? Number(mrp) : Math.round(Number(price) * 1.25),
      description: (description || '').trim(),
      image,
      countInStock: countInStock !== undefined ? Number(countInStock) : 10,
      tags: tags ? (Array.isArray(tags) ? tags : String(tags).split(',').map((t) => t.trim())) : [],
      embedding,
    });
    bumpCatalogVersion();

    res.status(201).json({
      message: 'Product created successfully by Administrator',
      product: newProduct,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   PUT /api/products/:id
 * @desc    Update an existing product
 * @access  Private (Admin Only)
 */
router.put('/:id', protect, adminOnly, upload.single('image'), async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const { title, brand, category, price, mrp, description, countInStock, imageUrl, tags } = req.body;

    if (title) product.title = title.trim();
    if (brand) product.brand = brand.trim();
    if (category) product.category = category.trim();
    if (price !== undefined) product.price = Number(price);
    if (mrp !== undefined) product.mrp = Number(mrp);
    if (description !== undefined) product.description = description.trim();
    if (countInStock !== undefined) product.countInStock = Number(countInStock);
    if (tags) {
      product.tags = Array.isArray(tags) ? tags : String(tags).split(',').map((t) => t.trim());
    }

    if (req.file) {
      product.image = `/uploads/${req.file.filename}`;
    } else if (imageUrl) {
      product.image = imageUrl;
    }

    // Refresh RAG embedding
    product.embedding = await generateEmbedding(`${product.title} ${product.brand} ${product.category} ${product.description}`);

    const updatedProduct = await product.save();
    bumpCatalogVersion();

    res.json({
      message: 'Product updated successfully by Administrator',
      product: updatedProduct,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   PATCH /api/products/:id/stock
 * @desc    Manage product availability and stock count
 * @access  Private (Admin Only)
 */
router.patch('/:id/stock', protect, adminOnly, async (req, res, next) => {
  try {
    const { countInStock } = req.body;
    if (countInStock === undefined || Number(countInStock) < 0) {
      return res.status(400).json({ message: 'Valid stock count is required' });
    }

    const product = await Product.findByIdAndUpdate(
      req.params.id,
      { countInStock: Number(countInStock) },
      { new: true }
    );

    if (!product) return res.status(404).json({ message: 'Product not found' });

    res.json({
      message: `Stock updated to ${product.countInStock}`,
      product,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   DELETE /api/products/:id
 * @desc    Delete a product from the catalog
 * @access  Private (Admin Only)
 */
router.delete('/:id', protect, adminOnly, async (req, res, next) => {
  try {
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }
    bumpCatalogVersion();

    res.json({
      message: 'Product removed from catalog successfully by Administrator',
      id: req.params.id,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
