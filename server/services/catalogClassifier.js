/**
 * =====================================================================
 * Catalog Category Normalizer, Dynamic Token Matcher & Deduplicator
 * - Maps heterogeneous ABO/external categories into clean retail buckets
 * - Provides dynamic token-level matching without hardcoded per-query lists
 * - Deduplicates identical or templated variant floods
 * =====================================================================
 */

export const CANONICAL_CATEGORIES = [
  'Computers & Accessories',
  'Smartphones & Tablets',
  'Mobile Accessories',
  'Audio & Wearables',
  'Gaming & Accessories',
  'Electronics',
  'Fashion & Apparel',
  'Sports & Fitness',
  'Home & Kitchen',
  'Health & Personal Care',
  'Grocery & Gourmet',
  'Office & School Supplies',
];

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'of', 'with', 'in', 'on', 'to', 'by',
  'best', 'good', 'buy', 'cheap', 'top', 'new', 'latest', 'online', 'india', 'under', 'above',
]);

/**
 * Normalize a product into clean retail categories based on authoritative title & metadata.
 */
export function classifyProduct(product = {}) {
  const title = String(product.title || '').trim();
  const rawCat = String(product.category || '').trim();
  const tags = Array.isArray(product.tags) ? product.tags.join(' ') : '';
  const desc = String(product.description || '').slice(0, 350);

  const tLower = title.toLowerCase();
  const cLower = rawCat.toLowerCase();
  const fullLower = `${tLower} ${tags.toLowerCase()} ${desc.toLowerCase()}`;

  // Mobile covers & cables
  if (
    /\b(mobile cover|back case|back cover|phone case|phone cover|screen protector|tempered glass|bumper case|flip cover)\b/i.test(tLower) ||
    (/\b(hard back|soft back|uv printed)\b/i.test(tLower) && /\b(for\s+(apple|iphone|samsung|xiaomi|redmi|vivo|oppo|lg|nokia|motorola|honor|sony|micromax|lyf|comio))\b/i.test(tLower))
  ) {
    return { category: 'Mobile Accessories' };
  }
  if (/\b(usb-?c\s*cables?|type-?c\s*cables?|usb\s*cables?|lightning\s*cables?|charging\s*cables?|data\s*cables?|micro\s*usb\s*cables?|power bank|wall charger|travel adapter|charging adapter|magsafe charger)\b/i.test(tLower)) {
    return { category: 'Mobile Accessories' };
  }

  // Health & Personal Care (including combs, hair brushes, grooming, skincare, supplements, orthopedic)
  if (/\b(kneecaps?|knee\s*caps?|knee\s*braces?|knee\s*supports?|patella|compression\s*sleeves?|ankle\s*supports?|wrist\s*braces?|elbow\s*supports?|orthopedic|thermometer|oximeter|glucometer|bp monitor|stethoscope)\b/i.test(tLower)) {
    return { category: 'Health & Personal Care' };
  }
  if (/\b(prenatal|vitamins?|probiotics?|supplements?|caplets?|capsules?|tablets?\b.*\bmg|protein|creatine|omega|biotin|calcium|magnesium|zinc)\b/i.test(tLower)) {
    return { category: 'Health & Personal Care' };
  }
  if (/\b(combs?|wooden comb|neem comb|hair\s*brush(es)?|detangl(ing|er)|hairbrush|toothbrush|toothpaste|mouthwash|dental floss|lip balm|hair oil|massage oil|razors?|cartridges?|shaving|beard oil|aftershave|face wash|soap|body wash|shower gel|shampoo|conditioner|serum|cleanser|blemish|acne|moisturizer|sunscreen|facial mask|face mask|toner|scrub|lotion|cream|fragrance|perfume|cologne|deodorant|belei|himalaya|fiama|dove|pond'?s|minimalist|cetaphil|nivea|medimix|nat habit|mamaearth|beardo)\b/i.test(fullLower)) {
    return { category: 'Health & Personal Care' };
  }

  // Grocery & Gourmet
  if (/\b(cookies?|cheese|mozzarella|cashews?|almonds?|walnuts?|dry fruits?|nut mix|assorted nuts|trail mix|salad|steak|quinoa|chips|chocolate|coffee beans|green tea|espresso|snacks?|oatmeal|pasta|sauce|spice|dog food|cat food|pet food|365 everyday value|happy belly|amazon kitchen)\b/i.test(tLower)) {
    return { category: 'Grocery & Gourmet' };
  }

  // Books & Stationery (check title + tags like "books")
  if (
    /\b(books?|paperback|hardcover|edition\b|ruskin bond|laxmikanth|ikigai|alchemist|dopamine detox|deep work|psychology of money|novel|textbooks?|fiction|non-fiction|thriller|short stories|logic puzzles?|self.?improvement|markers?|copier paper|a4.*paper|divider strips?|stationery|pen set|highlighters?|notebooks?|diary|journal|planner|sticky notes?|folders?|binders?|pencil)\b/i.test(tLower) ||
    /\b(books?|novel|stationery)\b/i.test(tags.toLowerCase())
  ) {
    return { category: 'Office & School Supplies' };
  }

  // Home & Kitchen
  if (/\b(dustbins?|pedal bins?|sensor bins?|waste bins?|camphor|aromatherapy|incense|dining chair cover|chair protector|slipcovers?|toilet paper holder|blouse hangers?|hangers?|moving box(es)?|packing cubes?|wall art|photo.*hanger|wood hanger|oak hanger|recliner|ottoman|cat condo|rollo blind|window blind|tealight|candles?|anti-fatigue mat|ceiling fan|table fan|pedestal fan|exhaust fan|air fryer|cooker|kadai|tawa|pan|blender|mixer|kettle|cookware|bedsheets?|duvet|pillows?|pillowcases?|curtains?|towels?|kitchen|sofa|desk lamp|table lamp|study lamp|lamp|lunch box|tiffin|storage container|mop|broom)\b/i.test(tLower)) {
    return { category: 'Home & Kitchen' };
  }

  // Computers & Laptops & Accessories
  if (/\b(laptop|macbook|notebook|ideapad|vivobook|chromebook|thinkpad|ultrabook|cooling pad|laptop cooler|laptop stand|notebook stand|riser|usb hub|usb-c hub|type-c hub|docking station|multiport adapter|mouse|trackpad|mouse pad|mousepad|desk mat|keyboard|usb.*flash drive|flash drive|ssd|hard drive|external drive|monitor|webcam|router|audio extension cable)\b/i.test(tLower) ||
      /\b(laptop bag|laptop backpack|laptop sleeve|macbook sleeve|laptop messenger|notebook bag|laptop briefcase)\b/i.test(fullLower)) {
    return { category: 'Computers & Accessories' };
  }

  // Fashion, Footwear, Caps, Bags, Watches, Eyewear, Winterwear, Innerwear
  if (/\b(baseball caps?|snapbacks?|trucker caps?|sports caps?|cotton caps?|sun caps?|golf caps?|running caps?|unisex.*cap|men'?s.*cap|women'?s.*cap|beanies?|bucket hats?|fedora|sun hats?|headwear)\b/i.test(tLower) ||
      (/\bcaps?\b/i.test(tLower) && !/\b(usb|flash drive|marker|keycap|lens|caplet|capsule|bottle|bottle cap|shower|knee|kneecap)\b/i.test(tLower))) {
    return { category: 'Fashion & Apparel' };
  }
  if (/\b(backpack|daypack|rucksack|sports backpack|travel backpack|hiking backpack|gym bag|duffel|clutch|handbags?|tote bags?|purse|crossbody|shoulder bag|wallets?|sling bag|shoes?|sneakers?|trainers?|boots?|sandals?|slippers?|loafers?|heels|t-?shirts?|tees?\b|polo|henley|shirts?|hoodies?|sweatshirts?|jackets?|waistcoats?|vests?|blazers?|jeans|trousers|pants|shorts|socks|gloves|mittens|belts?|briefs?|boxers?|trunks|panty|innerwear|dress(es)?|kurti|kurta|saree|scarf|scarves|hairbands?|bandanas?|balaclava|earrings?|rings?|necklaces?|bracelets?|jewelry|sunglasses?|aviators?|wayfarers?|analog watch|digital watch|wristwatch|fleece.*accessories|cold weather accessories)\b/i.test(tLower)) {
    return { category: 'Fashion & Apparel' };
  }

  // Sports & Fitness
  if (/\b(water bottle|sipper|flask|thermos|hydration bottle|insulated bottle|steel bottle|badminton|racket|racquet|yoga mat|yoga|resistance band|skipping rope|jump rope|foam roller|dumbbell|kettlebell|treadmill|cricket|football|basketball|gym|fitness|workout|exercise|sports)\b/i.test(tLower)) {
    return { category: 'Sports & Fitness' };
  }

  // Gaming
  if (/\b(gaming headset|gaming mouse|gaming keyboard|mechanical gaming|playstation|ps5|xbox|controller|joystick|esports)\b/i.test(tLower)) {
    return { category: 'Gaming & Accessories' };
  }

  // Audio & Wearables
  if (/\b(headphones?|earbuds?|earphones?|ear\s*buds|airpods|tws|speakers?|soundbars?|speaker stand|smartwatch(es)?|fitness band)\b/i.test(tLower)) {
    return { category: 'Audio & Wearables' };
  }

  // Smartphones & Tablets
  if (/\b(smartphones?|iphones?|pixel\s*\d+\w*|galaxy\s*[sa]\d+\w*|oneplus|redmi note|ipad|android tablet)\b/i.test(tLower)) {
    return { category: 'Smartphones & Tablets' };
  }

  // Normalize legacy fragmented category labels
  if (cLower === 'fashion' || cLower === 'fashion accessories' || cLower === 'sportswear' || cLower === 'apparel') {
    return { category: 'Fashion & Apparel' };
  }
  if (cLower === 'gaming') {
    return { category: 'Gaming & Accessories' };
  }

  if (CANONICAL_CATEGORIES.includes(rawCat)) {
    return { category: rawCat };
  }

  // Only assign Electronics when there is an actual electronics/tech/appliance signal
  if (/\b(electronic|led|usb|hdmi|watt|volt|amp|adapter|charger|battery|bluetooth|wireless|smart|digital|camera|dslr|drone|projector|tv|television|printer|scanner|router|modem|extension board|power strip|stabilizer|inverter|ups|trimmer|hair dryer|straightener|iron)\b/i.test(fullLower)) {
    return { category: 'Electronics' };
  }

  return { category: 'General' };
}

/**
 * Extract normalized search tokens (excluding stopwords)
 */
export function extractQueryTokens(query = '') {
  return String(query || '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

/**
 * Strict data-driven metadata match (title, brand, tags, category — never loose prose descriptions)
 */
export function strictTokenMatch(product, query) {
  const tokens = extractQueryTokens(query);
  if (tokens.length === 0) return { matched: false, score: 0 };

  const title = String(product.title || '');
  const tags = Array.isArray(product.tags) ? product.tags.join(' ') : '';
  const brand = String(product.brand || '');
  const category = String(product.category || '');

  const compactQuery = query.toLowerCase().replace(/\s+/g, '');
  const compactTitle = title.toLowerCase().replace(/\s+/g, '');

  // Exact compound match boost (e.g. "kneecap" <-> "knee cap")
  const compoundBoost = compactQuery.length >= 4 && compactTitle.includes(compactQuery) ? 6 : 0;

  let titleHits = 0;
  let metaHits = 0;

  for (const t of tokens) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const reg = new RegExp(`\\b${esc}(s|es)?\\b`, 'i');
    if (reg.test(title)) {
      titleHits++;
    } else if (reg.test(tags) || reg.test(brand) || reg.test(category)) {
      metaHits++;
    }
  }

  if (compoundBoost > 0) {
    return { matched: true, score: compoundBoost + titleHits * 4 + metaHits * 2 };
  }

  // Require all query terms across title/brand/tags/category and at least one in title for multi-word queries
  if (tokens.length >= 2) {
    if (titleHits + metaHits < tokens.length || titleHits === 0) {
      return { matched: false, score: 0 };
    }
  } else if (titleHits === 0 && !new RegExp(`\\b${tokens[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|es)?\\b`, 'i').test(tags)) {
    return { matched: false, score: 0 };
  }

  return { matched: true, score: titleHits * 5 + metaHits * 2 };
}

/**
 * Lightweight structural filter rejecting obvious non-shopping gibberish before invoking LLM
 */
export function isValidShoppingQuery(query = '') {
  const q = String(query || '').trim();
  if (q.length < 2 || q.length > 80) return false;
  if (/^\d+$/.test(q)) return false;
  if (/[a-z]{4,}\d{2,}$/i.test(q) || /^[bcdfghjklmnpqrstvwxyz]{5,}$/i.test(q)) return false;
  if (/(.)\1{3,}/i.test(q)) return false;
  return true;
}

/**
 * Deduplicate products by _id and normalized title stem, capping templated variant flooding
 */
export function deduplicateProducts(products = [], { maxPerCategoryVariant = 4 } = {}) {
  const seenIds = new Set();
  const seenTitles = new Set();
  const variantCounts = new Map();
  const result = [];

  for (const p of products) {
    if (!p || !p.title) continue;
    const id = String(p._id || p.id || '');
    if (id && seenIds.has(id)) continue;

    const normTitle = p.title
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (seenTitles.has(normTitle)) continue;

    const isTemplatedMobileCase = /solimo designer.*mobile cover/i.test(p.title);
    if (isTemplatedMobileCase) {
      const count = variantCounts.get('solimo_mobile_case') || 0;
      if (count >= maxPerCategoryVariant) continue;
      variantCounts.set('solimo_mobile_case', count + 1);
    }

    if (id) seenIds.add(id);
    seenTitles.add(normTitle);
    result.push(p);
  }

  return result;
}
