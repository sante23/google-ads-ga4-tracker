// ============================================================
// Google Ads & GA4 Tracker v2.3 - Background Service Worker
// Deep parameter analysis, recording mode, POST body parsing
// ============================================================

// --- Open side panel on icon click ---
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  .catch(console.error);

// --- State ---
const tabData = {};
const pendingBodies = {}; // requestId -> body string (for GA4 POST batched events)

function getTabState(tabId) {
  if (!tabData[tabId]) {
    tabData[tabId] = { events: [], recording: false, pageViewTracker: {} };
  }
  return tabData[tabId];
}

// --- Badge ---
function updateBadge(tabId) {
  const state = getTabState(tabId);
  const count = state.events.length;
  const isRec = state.recording;

  chrome.action.setBadgeText({ text: count > 0 ? String(count) : '', tabId });
  chrome.action.setBadgeBackgroundColor({
    color: isRec ? '#e53935' : '#4285f4',
    tabId
  });
}

// ============================================================
// URL PATTERN MATCHING & TRANSPORT DETECTION
// ============================================================

// Standard Google domains — requests here = browser-side direct
const GOOGLE_STANDARD_DOMAINS = new Set([
  'www.googleadservices.com',
  'googleads.g.doubleclick.net',
  'www.google.com',
  'pagead2.googlesyndication.com',
  'www.google-analytics.com',
  'ssl.google-analytics.com',
  'analytics.google.com',
  'region1.google-analytics.com',
  'region2.google-analytics.com',
  'region3.google-analytics.com',
  'stats.g.doubleclick.net',
  'td.doubleclick.net'
]);

const PATTERNS = {
  GADS_CONVERSION: [
    '/pagead/conversion/'
  ],
  GADS_REMARKETING: [
    '/pagead/viewthroughconversion/'
  ],
  GA4: [
    '/g/collect',
    '/j/collect'
  ],
  DOUBLECLICK: [
    'stats.g.doubleclick.net/',
    'td.doubleclick.net/'
  ]
};

function classifyUrl(url) {
  if (url.includes('/viewthroughconversion/')) return 'gads_remarketing';
  if (PATTERNS.GADS_CONVERSION.some(p => url.includes(p))) return 'gads_conversion';
  if (PATTERNS.GADS_REMARKETING.some(p => url.includes(p))) return 'gads_remarketing';
  if (PATTERNS.GA4.some(p => url.includes(p))) return 'ga4';
  if (PATTERNS.DOUBLECLICK.some(p => url.includes(p))) return 'doubleclick';
  return null;
}

// Detect transport: 'browser' (direct to Google) or 'server' (via sGTM/custom domain)
function detectTransport(url, params) {
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch (e) { return { mode: 'browser', label: 'Browser', domain: '' }; }

  // Check if it's a Google domain or a known GA subdomain pattern
  const isGoogleDomain = GOOGLE_STANDARD_DOMAINS.has(hostname)
    || hostname.endsWith('.google-analytics.com')
    || hostname.endsWith('.analytics.google.com')
    || hostname.endsWith('.google.com')
    || hostname.endsWith('.doubleclick.net')
    || hostname.endsWith('.googlesyndication.com')
    || hostname.endsWith('.googleadservices.com');

  // CAPI detection (conversion API server-side)
  const capi = params ? params.get('capi') : null;

  if (!isGoogleDomain) {
    // Request goes to a non-Google domain — it's going through sGTM
    return {
      mode: 'server',
      label: 'Server (sGTM)',
      domain: hostname,
      capi: capi === '1'
    };
  }

  // It's a standard Google domain
  return {
    mode: 'browser',
    label: capi === '1' ? 'Browser + CAPI' : 'Browser',
    domain: hostname,
    capi: capi === '1'
  };
}

// ============================================================
// CONSENT MODE DECODER (FIXED)
// ============================================================

function decodeGcs(gcs) {
  if (!gcs) return null;
  // gcs = G[version][ad_storage][analytics_storage]
  // 0=denied, 1=granted
  const result = {};
  if (gcs.length >= 4) {
    const map = { '0': 'denied', '1': 'granted' };
    result.ad_storage = map[gcs[2]] || 'not_set';
    result.analytics_storage = map[gcs[3]] || 'not_set';
  }
  return result;
}

function decodeGcd(gcd) {
  if (!gcd) return null;
  // gcd format: "13" + pairs of [source_letter][state_digit]
  // Source: p=platform, l=default, e=explicit, v=visitor, n=none
  // State digit (3-bit encoding):
  //   bit 0: consent requirement active
  //   bit 1: consent state (0=positive, 1=negative)
  //   bit 2: explicitly set by user
  //
  // Common values:
  //   1 = granted (default)
  //   3 = granted (explicit/updated)
  //   5 = denied (default)
  //   7 = denied (explicit/updated)
  //
  // Less common:
  //   0 = not required / not set
  //   2 = not required (negative default)
  //   4 = not required (user set)
  //   6 = not required (user set, negative) — often treated as granted in context

  const result = {};
  const sourceMap = {
    'p': 'platform',
    'l': 'default (not set)',
    'e': 'explicit (CMP)',
    'v': 'visitor_set (user granted)',
    'n': 'none'
  };

  // Decode state: odd low-bit + low second-bit = granted
  // Practical mapping based on real-world data:
  const stateMap = {
    '0': 'not_required',
    '1': 'granted',
    '2': 'not_required',
    '3': 'granted',
    '4': 'not_required',
    '5': 'denied',
    '6': 'not_required',
    '7': 'denied',
    '8': 'not_set',
    '9': 'granted'
  };

  const consentTypes = [
    'ad_storage',
    'analytics_storage',
    'ad_user_data',
    'ad_personalization',
    'functionality_storage',
    'personalization_storage',
    'security_storage'
  ];

  // Skip version prefix "13"
  const str = gcd.substring(2);
  let idx = 0;
  let typeIdx = 0;

  while (idx < str.length && typeIdx < consentTypes.length) {
    const source = str[idx];
    const value = str[idx + 1];

    // For a more accurate interpretation, cross-reference with gcs
    // If gcs says granted and value is even (not_required), treat as granted
    let state = stateMap[value] || 'unknown (' + value + ')';

    result[consentTypes[typeIdx]] = {
      state: state,
      source: sourceMap[source] || source || 'unknown',
      raw: (source || '') + (value || '')
    };
    idx += 2;
    typeIdx++;
  }
  return result;
}

// Cross-reference gcd with gcs for more accurate states
function refineConsentWithGcs(consent) {
  if (!consent || !consent.gcs || !consent.gcd) return;
  const gcs = consent.gcs;
  const gcd = consent.gcd;

  // If gcs says ad_storage is granted, and gcd shows 'not_required', upgrade to 'granted'
  if (gcs.ad_storage === 'granted' && gcd.ad_storage && gcd.ad_storage.state === 'not_required') {
    gcd.ad_storage.state = 'granted';
  }
  if (gcs.analytics_storage === 'granted' && gcd.analytics_storage && gcd.analytics_storage.state === 'not_required') {
    gcd.analytics_storage.state = 'granted';
  }

  // For ad_user_data and ad_personalization, if source is 'v' (visitor) and value is even,
  // and gcs shows all granted, likely these are also granted
  for (const key of ['ad_user_data', 'ad_personalization']) {
    if (gcd[key] && gcd[key].state === 'not_required') {
      const src = gcd[key].source;
      if (src && (src.includes('visitor') || src.includes('explicit'))) {
        gcd[key].state = 'granted';
      }
    }
  }
}

// ============================================================
// GOOGLE ADS CONVERSION PARSER
// ============================================================

function parseGadsConversion(params, url) {
  const analysis = {
    type: 'Google Ads Conversion',
    icon: 'conversion',
    summary: {},
    good: [],
    warnings: [],
    info: [],
    params: {}
  };

  // Conversion ID from URL path
  const convMatch = url.match(/conversion\/(\d+)\//);
  if (convMatch) {
    analysis.summary.conversion_id = convMatch[1];
    analysis.params.conversion_id = convMatch[1];
  }

  // Label
  const label = params.get('label') || params.get('l');
  if (label) {
    analysis.summary.label = label;
    analysis.params.label = label;
    analysis.good.push(`Label presente: ${label} — binding tra questo hit e la conversione configurata in Google Ads`);
  } else {
    analysis.warnings.push('Label mancante — senza label Google Ads non può attribuire la conversione');
  }

  // Value + Currency
  const value = params.get('value') || params.get('v');
  const currency = params.get('currency_code') || params.get('c');
  analysis.params.value = value || '(not set)';
  analysis.params.currency_code = currency || '(not set)';
  if (value === '0' || value === '0.00') {
    analysis.warnings.push(`value=${value} + currency_code=${currency || 'N/A'} — Se questa conversione è un'azione primaria in Google Ads, il valore 0 diluisce il ROAS reported. Assicurati che sia configurata come azione secondaria (per osservazione) se non passi valore`);
  } else if (value && parseFloat(value) > 0) {
    analysis.good.push(`Valore conversione: ${value} ${currency || ''} — Smart Bidding può ottimizzare per ROAS`);
  }

  // Transaction ID
  const orderId = params.get('order_id') || params.get('oid');
  if (orderId) {
    analysis.params.transaction_id = orderId;
    analysis.good.push(`Transaction ID: ${orderId} — deduplicazione conversioni attiva`);
  } else {
    analysis.info.push('Nessun transaction ID — consigliato per deduplicazione, specialmente con CAPI attivo');
  }

  // CAPI
  const capi = params.get('capi');
  analysis.params.capi = capi || '(not set)';
  if (capi === '1') {
    analysis.good.push('CAPI attivo (capi=1) — Conversion API server-side configurata. Invio browser + server, massimizza match rate');
  }

  // Enhanced Conversions
  const eitems = params.get('eitems');
  const cid = params.get('cid');
  if (eitems || cid) {
    analysis.params.enhanced_conversions = 'active';
    if (eitems) analysis.params.eitems = eitems;
    if (cid) analysis.params.cid = cid;
    analysis.good.push('Enhanced Conversions attive — Google può fare match click ↔ conversione con dati first-party');
  }

  // View-through
  const isVtc = params.get('is_vtc');
  analysis.params.is_vtc = isVtc || '(not set)';
  if (isVtc === '1') {
    analysis.info.push('is_vtc=1 — View-through conversion: utente ha visto un annuncio ma non ci ha cliccato. Attribuita solo se la conversione include VTC');
  } else if (isVtc === '0') {
    analysis.good.push('is_vtc=0 — Click-through conversion: utente ha cliccato sull\'annuncio');
  }

  // Cookie
  const ctCookie = params.get('ct_cookie_present');
  analysis.params.ct_cookie_present = ctCookie || '(not set)';
  if (ctCookie === 'false' || ctCookie === '0') {
    analysis.warnings.push('ct_cookie_present=false — Cookie _gcl_aw assente. Se aspettavi click-through, il conversion linker potrebbe non settare il cookie o il consenso non era attivo al click');
  } else if (ctCookie === 'true' || ctCookie === '1') {
    analysis.good.push('ct_cookie_present=true — Cookie di conversion tracking presente, attribuzione click-through OK');
  }

  // Product data
  const tiba = params.get('tiba');
  if (tiba) {
    try { analysis.params.tiba = decodeURIComponent(tiba); } catch (e) { analysis.params.tiba = tiba; }
    analysis.info.push(`Titolo prodotto: ${analysis.params.tiba}`);
  }

  // Frame (sandbox)
  const frm = params.get('frm');
  analysis.params.frm = frm || '(not set)';
  if (frm === '2') {
    analysis.info.push('frm=2 — Tag spara dall\'iframe sandbox (Shopify Custom Pixel). Tag Assistant non lo vede, ma funziona');
    analysis.sandbox = true;
  } else if (frm === '0') {
    analysis.info.push('frm=0 — Tag dalla pagina principale');
  }

  // Event name
  const en = params.get('en');
  if (en) {
    analysis.params.event_name = en;
  }

  // Consent
  parseConsentParams(params, analysis);

  // Remaining params
  extractRemainingParams(params, analysis, [
    'label', 'l', 'value', 'v', 'currency_code', 'c', 'order_id', 'oid',
    'capi', 'eitems', 'cid', 'is_vtc', 'ct_cookie_present', 'tiba', 'frm',
    'en', 'gcs', 'gcd', 'dma', 'dma_cps', 'tag_exp', 'npa', 'random', 'z', '_'
  ]);

  // Summary line
  const parts = [];
  if (analysis.summary.conversion_id) parts.push(`ID:${analysis.summary.conversion_id}`);
  if (analysis.summary.label) parts.push(analysis.summary.label);
  if (value && value !== '(not set)' && value !== '0') parts.push(`${value} ${currency || ''}`);
  analysis.summaryLine = `Conversion ${parts.join(' — ')}`;

  return analysis;
}

// ============================================================
// GOOGLE ADS REMARKETING PARSER
// ============================================================

function parseGadsRemarketing(params, url) {
  const analysis = {
    type: 'Google Ads Remarketing',
    icon: 'remarketing',
    summary: {},
    good: [],
    warnings: [],
    info: [],
    params: {}
  };

  const convMatch = url.match(/viewthroughconversion\/(\d+)\//);
  if (convMatch) {
    analysis.summary.conversion_id = convMatch[1];
    analysis.params.conversion_id = convMatch[1];
  }

  // --- Parse the 'data' parameter (modern gtag/Shopify format) ---
  // Format: "event=view_item;ads_data_redaction=false;google_business_vertical=retail;id=shopify_IT_xxx"
  const dataParam = params.get('data');
  const dataFields = {};
  if (dataParam) {
    const pairs = dataParam.split(';');
    for (const pair of pairs) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx > 0) {
        dataFields[pair.substring(0, eqIdx)] = pair.substring(eqIdx + 1);
      }
    }
    analysis.params._data_parsed = dataFields;
  }

  // Dynamic remarketing params — check BOTH legacy (ecomm_*) and modern (data.id) formats
  const ecommProdid = params.get('ecomm_prodid') || params.get('data.ecomm_prodid') || dataFields['id'];
  const ecommPagetype = params.get('ecomm_pagetype') || params.get('data.ecomm_pagetype') || dataFields['event'];
  const ecommTotalvalue = params.get('ecomm_totalvalue') || params.get('data.ecomm_totalvalue') || dataFields['value'];
  const ecommCategory = params.get('ecomm_category') || params.get('data.ecomm_category');
  const businessVertical = dataFields['google_business_vertical'];
  const adsDataRedaction = dataFields['ads_data_redaction'];

  if (ecommProdid) {
    analysis.params.product_id = ecommProdid;
    // Detect format
    const isModernFormat = !params.get('ecomm_prodid') && dataFields['id'];
    if (isModernFormat) {
      analysis.good.push(`Product ID (formato moderno): ${ecommProdid} — dal parametro data.id. Verifica corrispondenza con Google Merchant Center feed`);
    } else {
      analysis.good.push(`ecomm_prodid=${ecommProdid} — Verifica corrispondenza con Google Merchant Center feed`);
    }
  } else {
    analysis.warnings.push('Product ID assente (né ecomm_prodid né data.id) — essenziale per dynamic remarketing');
  }

  if (ecommPagetype) {
    analysis.params.event_type = ecommPagetype;
    analysis.good.push(`Evento: ${ecommPagetype} — Segmentazione audience (home/category/product/cart/purchase)`);
  }

  if (ecommTotalvalue) {
    analysis.params.value = ecommTotalvalue;
    analysis.good.push(`Valore: ${ecommTotalvalue} — per bid optimization`);
  }

  if (businessVertical) {
    analysis.params.google_business_vertical = businessVertical;
    analysis.good.push(`Business vertical: ${businessVertical} — Google usa questo per selezionare il feed corretto (retail/education/flights/hotels/jobs/local/real_estate/custom)`);
  }

  if (ecommCategory) {
    analysis.params.ecomm_category = ecommCategory;
    analysis.info.push(`Categoria: ${ecommCategory}`);
  }

  if (adsDataRedaction !== undefined) {
    analysis.params.ads_data_redaction = adsDataRedaction;
    if (adsDataRedaction === 'true') {
      analysis.info.push('ads_data_redaction=true — Dati ads redatti (consent mode restrittivo)');
    }
  }

  const tiba = params.get('tiba');
  if (tiba) {
    try { analysis.params.tiba = decodeURIComponent(tiba); } catch (e) { analysis.params.tiba = tiba; }
    analysis.info.push(`Titolo: ${analysis.params.tiba}`);
  }

  const frm = params.get('frm');
  analysis.params.frm = frm || '(not set)';
  if (frm === '2') {
    analysis.sandbox = true;
    analysis.info.push('frm=2 — Iframe sandbox Shopify');
  }

  parseConsentParams(params, analysis);

  extractRemainingParams(params, analysis, [
    'ecomm_prodid', 'data.ecomm_prodid', 'ecomm_pagetype', 'data.ecomm_pagetype',
    'ecomm_totalvalue', 'data.ecomm_totalvalue', 'ecomm_category', 'data.ecomm_category',
    'tiba', 'frm', 'gcs', 'gcd', 'dma', 'dma_cps', 'npa', 'random', 'z', '_', 'data'
  ]);

  analysis.summaryLine = `Remarketing ${analysis.summary.conversion_id || ''} ${ecommPagetype ? '(' + ecommPagetype + ')' : ''}`;
  return analysis;
}

// ============================================================
// GA4 PARSER (FIXED — handles POST body batched events)
// ============================================================

function parseGA4(params, url, bodyLines) {
  const analysis = {
    type: 'GA4 Event',
    icon: 'ga4',
    summary: {},
    good: [],
    warnings: [],
    info: [],
    params: {},
    ga4Events: []
  };

  // Measurement ID — PROMINENTLY
  const tid = params.get('tid');
  if (tid) {
    analysis.summary.measurement_id = tid;
    analysis.params.tid = tid;
  }

  // Client ID
  const cid = params.get('cid');
  if (cid) analysis.params.cid = cid;

  // Session
  const sid = params.get('sid');
  if (sid) analysis.params.sid = sid;
  const sct = params.get('sct');
  if (sct) analysis.params.session_count = sct;
  const seg = params.get('seg');
  if (seg) analysis.params.session_engaged = seg;

  // Debug mode
  const dbg = params.get('_dbg');
  if (dbg === '1') {
    analysis.info.push('Debug mode attivo (_dbg=1) — eventi visibili nel DebugView GA4');
  }

  // ---- Parse primary event from URL params ----
  const en = params.get('en');
  if (en) {
    analysis.summary.events = [en];
    const eventAnalysis = analyzeGA4Event(en, params);
    analysis.ga4Events.push(eventAnalysis);
  }

  // ---- Parse additional batched events from POST body ----
  if (bodyLines && bodyLines.length > 0) {
    for (const line of bodyLines) {
      if (!line.trim()) continue;
      const lineParams = new URLSearchParams(line.trim());
      const lineEn = lineParams.get('en');
      if (lineEn) {
        // Merge parent params (tid, cid, sid, etc.) with line-specific params
        // Line params override parent params
        const mergedParams = new URLSearchParams(params.toString());
        for (const [k, v] of lineParams.entries()) {
          mergedParams.set(k, v);
        }
        const eventAnalysis = analyzeGA4Event(lineEn, mergedParams);
        analysis.ga4Events.push(eventAnalysis);
        if (!analysis.summary.events) analysis.summary.events = [];
        analysis.summary.events.push(lineEn);
      }
    }
  }

  // User properties
  const userProps = {};
  for (const [key, val] of params.entries()) {
    if (key.startsWith('up.')) {
      userProps[key.substring(3)] = val;
    }
  }
  if (Object.keys(userProps).length > 0) {
    analysis.params.user_properties = userProps;
  }

  // Consent
  parseConsentParams(params, analysis);

  // Non-interaction
  if (params.get('_ni') === '1') {
    analysis.info.push('Non-interaction hit (_ni=1) — non influenza bounce rate');
  }

  // Frame/sandbox
  const frm = params.get('frm');
  if (frm === '2') {
    analysis.sandbox = true;
    analysis.info.push('frm=2 — Hit dall\'iframe sandbox Shopify');
  }

  // Server container detection
  try {
    const u = new URL(url);
    const standardDomains = [
      'www.google-analytics.com', 'ssl.google-analytics.com',
      'analytics.google.com',
      'region1.google-analytics.com', 'region2.google-analytics.com', 'region3.google-analytics.com'
    ];
    if (!standardDomains.includes(u.hostname) && (u.pathname.includes('/g/collect') || u.pathname.includes('/j/collect'))) {
      analysis.good.push(`Server-side tagging rilevato (${u.hostname}) — dati passano dal tuo server container`);
      analysis.params.server_container = u.hostname;
    }
  } catch (e) {}

  // Summary line: show measurement ID + event names
  const eventNames = (analysis.summary.events || []).join(', ');
  analysis.summaryLine = `${tid || 'GA4'} — ${eventNames || 'hit'}`;

  return analysis;
}

function analyzeGA4Event(eventName, params) {
  const event = {
    name: eventName,
    params: {},
    good: [],
    warnings: [],
    info: []
  };

  // Extract event-level string params (ep.xxx)
  for (const [key, val] of params.entries()) {
    if (key.startsWith('ep.')) {
      event.params[key.substring(3)] = val;
    }
    if (key.startsWith('epn.')) {
      event.params[key.substring(4)] = val;
    }
  }

  // Parse product parameters
  // GA4 has TWO formats:
  //   1. Separate params: pr1id=xxx&pr1nm=yyy&pr1pr=zzz  (older/some implementations)
  //   2. Compact tilde format: pr1=idXXX~nmYYY~prZZZ~brAAA~qt1  (modern GA4)
  const products = [];
  for (let i = 1; i <= 50; i++) {
    const compactVal = params.get(`pr${i}`);
    if (compactVal && compactVal.includes('~')) {
      // --- Compact tilde format ---
      // Format: key1value1~key2value2~...
      // Known keys: id, nm, br, ca, va, pr, qt, ls, lp, cp, ds, k0..kN, v0..vN
      const product = {};
      const parts = compactVal.split('~');
      for (const part of parts) {
        // Each part starts with a 2-char key code followed by the value
        // But some keys can be longer (like "k0", "v0" for custom dimensions)
        if (part.startsWith('id')) product.id = part.substring(2);
        else if (part.startsWith('nm')) product.name = part.substring(2);
        else if (part.startsWith('br')) product.brand = part.substring(2);
        else if (part.startsWith('ca')) product.category = part.substring(2);
        else if (part.startsWith('c2')) product.category2 = part.substring(2);
        else if (part.startsWith('c3')) product.category3 = part.substring(2);
        else if (part.startsWith('c4')) product.category4 = part.substring(2);
        else if (part.startsWith('c5')) product.category5 = part.substring(2);
        else if (part.startsWith('va')) product.variant = part.substring(2);
        else if (part.startsWith('pr')) product.price = part.substring(2);
        else if (part.startsWith('qt')) product.quantity = part.substring(2);
        else if (part.startsWith('cp')) product.coupon = part.substring(2);
        else if (part.startsWith('ds')) product.discount = part.substring(2);
        else if (part.startsWith('lp')) product.list_position = part.substring(2);
        else if (part.startsWith('ls')) product.list_name = part.substring(2);
        else if (part.startsWith('af')) product.affiliation = part.substring(2);
        else if (part.startsWith('lo')) product.location_id = part.substring(2);
        // Custom dimensions: k0=key_name, v0=value  (custom item params)
        else if (part.match(/^k\d/)) {
          if (!product._custom_keys) product._custom_keys = {};
          const idx = part.match(/^k(\d+)/)[1];
          product._custom_keys[idx] = part.substring(2 + idx.length);
        }
        else if (part.match(/^v\d/)) {
          if (!product._custom_vals) product._custom_vals = {};
          const idx = part.match(/^v(\d+)/)[1];
          product._custom_vals[idx] = part.substring(2 + idx.length);
        }
      }
      // Merge custom keys/vals into readable params
      if (product._custom_keys && product._custom_vals) {
        for (const idx of Object.keys(product._custom_keys)) {
          const key = product._custom_keys[idx];
          const val = product._custom_vals[idx] || '';
          product[key] = val;
        }
      }
      delete product._custom_keys;
      delete product._custom_vals;
      products.push(product);
    } else {
      // --- Separate params format ---
      const prefix = `pr${i}`;
      const pid = params.get(`${prefix}id`);
      const pnm = params.get(`${prefix}nm`);
      if (!pid && !pnm && !compactVal) break; // No more products
      const product = {};
      if (compactVal && !compactVal.includes('~')) {
        // Single value without tilde — might be just an ID
        product.id = compactVal;
      }
      if (pid) product.id = pid;
      if (pnm) product.name = pnm;
      const ppr = params.get(`${prefix}pr`);
      if (ppr) product.price = ppr;
      const pqt = params.get(`${prefix}qt`);
      if (pqt) product.quantity = pqt;
      const pbr = params.get(`${prefix}br`);
      if (pbr) product.brand = pbr;
      const pca = params.get(`${prefix}ca`);
      if (pca) product.category = pca;
      const pva = params.get(`${prefix}va`);
      if (pva) product.variant = pva;
      const pls = params.get(`${prefix}ls`);
      if (pls) product.list_name = pls;
      const plp = params.get(`${prefix}lp`);
      if (plp) product.list_position = plp;
      const pco = params.get(`${prefix}cp`);
      if (pco) product.coupon = pco;
      const pds = params.get(`${prefix}ds`);
      if (pds) product.discount = pds;
      if (Object.keys(product).length > 0) products.push(product);
      else break;
    }
  }
  if (products.length > 0) {
    event.params.products = products;
    event.good.push(`${products.length} prodotto/i rilevato/i nel hit`);
  }

  // Currency & value
  let value = params.get('epn.value') || params.get('ep.value');
  let currency = params.get('ep.currency') || params.get('cu');
  // Also try to get currency from product custom params if not set at event level
  if (!currency && products.length > 0 && products[0].currency) {
    currency = products[0].currency;
  }
  if (value) event.params.value = value;
  if (currency) event.params.currency = currency;

  // Analyze by event type
  switch (eventName) {
    case 'purchase': {
      const txId = params.get('ep.transaction_id') || params.get('tr');
      if (txId) {
        event.params.transaction_id = txId;
        event.good.push(`Transaction ID: ${txId} — deduplicazione attiva`);
      } else {
        event.warnings.push('Transaction ID mancante nel purchase — rischio conversioni duplicate');
      }
      if (value && parseFloat(value) > 0) {
        event.good.push(`Revenue: ${value} ${currency || ''}`);
      } else {
        event.warnings.push('Valore purchase = 0 o mancante — revenue reporting vuoto in GA4');
      }
      const tax = params.get('epn.tax') || params.get('tt');
      const shipping = params.get('epn.shipping') || params.get('ts');
      const coupon = params.get('ep.coupon');
      if (tax) event.params.tax = tax;
      if (shipping) event.params.shipping = shipping;
      if (coupon) { event.params.coupon = coupon; event.info.push(`Coupon: ${coupon}`); }
      event.info.push('Evento purchase — azione ecommerce finale');
      break;
    }
    case 'add_to_cart': {
      if (value && parseFloat(value) > 0) {
        event.good.push(`Valore add_to_cart: ${value} ${currency || ''}`);
      }
      if (!products.length) {
        event.warnings.push('Nessun dato prodotto — senza items[] GA4 non fa product-level reporting');
      }
      event.info.push('Evento add_to_cart — step funnel ecommerce');
      break;
    }
    case 'remove_from_cart': {
      event.info.push('Evento remove_from_cart — prodotto rimosso dal carrello');
      break;
    }
    case 'begin_checkout': {
      if (!products.length) {
        event.warnings.push('Nessun prodotto nel begin_checkout — consigliato items[] per analisi funnel');
      }
      if (value && parseFloat(value) > 0) {
        event.good.push(`Valore checkout: ${value} ${currency || ''}`);
      }
      event.info.push('Evento begin_checkout — inizio flusso checkout');
      event._checkoutStep = 'begin_checkout';
      break;
    }
    case 'view_item': {
      if (products.length) {
        event.good.push('Dati prodotto presenti nel view_item');
      } else {
        event.info.push('Nessun dato prodotto — consigliato per product-level reporting');
      }
      event.info.push('Evento view_item — visualizzazione pagina prodotto');
      break;
    }
    case 'view_item_list': {
      event.info.push('Evento view_item_list — impressions lista prodotti');
      break;
    }
    case 'select_item': {
      event.info.push('Evento select_item — utente ha cliccato su un prodotto nella lista');
      break;
    }
    case 'add_payment_info': {
      const paymentType = params.get('ep.payment_type');
      if (paymentType) { event.params.payment_type = paymentType; event.info.push(`Metodo pagamento: ${paymentType}`); }
      if (value && parseFloat(value) > 0) event.good.push(`Valore: ${value} ${currency || ''}`);
      event.info.push('Evento add_payment_info — step avanzato nel funnel checkout');
      event._checkoutStep = 'add_payment_info';
      break;
    }
    case 'add_shipping_info': {
      const shippingTier = params.get('ep.shipping_tier');
      if (shippingTier) { event.params.shipping_tier = shippingTier; event.info.push(`Metodo spedizione: ${shippingTier}`); }
      if (value && parseFloat(value) > 0) event.good.push(`Valore: ${value} ${currency || ''}`);
      event.info.push('Evento add_shipping_info — informazioni spedizione aggiunte');
      event._checkoutStep = 'add_shipping_info';
      break;
    }
    case 'page_view': {
      const pageTitle = params.get('ep.page_title') || params.get('dt');
      const pageLocation = params.get('ep.page_location') || params.get('dl');
      if (pageTitle) event.params.page_title = pageTitle;
      if (pageLocation) event.params.page_location = pageLocation;
      event.info.push('Page view standard GA4');
      // Duplicate detection flag — will be checked after adding to events
      event._pageLocation = pageLocation || '';
      event._isDuplicateCandidate = true;
      break;
    }
    case 'scroll': {
      event.info.push('Scroll event (enhanced measurement) — utente ha scrollato ≥90% della pagina');
      break;
    }
    case 'click': {
      const linkUrl = params.get('ep.link_url');
      if (linkUrl) event.params.link_url = linkUrl;
      event.info.push('Click event (enhanced measurement)');
      break;
    }
    case 'view_search_results': {
      const searchTerm = params.get('ep.search_term');
      if (searchTerm) event.params.search_term = searchTerm;
      event.info.push('Ricerca interna al sito');
      break;
    }
    case 'view_promotion': {
      event.info.push('Evento view_promotion — impressione promo/banner');
      break;
    }
    case 'select_promotion': {
      event.info.push('Evento select_promotion — click su promo/banner');
      break;
    }
    case 'conversion': {
      event.good.push('en=conversion — Hit di conversione Google Ads via GA4');
      break;
    }
    case 'user_engagement': {
      event.info.push('user_engagement — segnale di sessione attiva');
      break;
    }
    case 'session_start': {
      event.info.push('session_start — nuova sessione GA4');
      break;
    }
    case 'first_visit': {
      event.info.push('first_visit — primo accesso di questo utente');
      break;
    }
    default: {
      if (eventName.startsWith('_')) {
        event.info.push(`Evento di sistema Google: ${eventName}`);
      } else {
        event.info.push(`Evento custom: ${eventName}`);
      }
    }
  }

  return event;
}

// ============================================================
// SHARED HELPERS
// ============================================================

function parseConsentParams(params, analysis) {
  const gcs = params.get('gcs');
  const gcd = params.get('gcd');
  const dma = params.get('dma');
  const dmaCps = params.get('dma_cps');
  const npa = params.get('npa');

  analysis.consent = {};

  if (gcs) {
    analysis.params.gcs = gcs;
    analysis.consent.gcs = decodeGcs(gcs);
    const decoded = analysis.consent.gcs;
    if (decoded) {
      const adOk = decoded.ad_storage === 'granted';
      const analyticsOk = decoded.analytics_storage === 'granted';
      if (adOk && analyticsOk) {
        analysis.good.push(`Consent Mode OK — gcs=${gcs}: ad_storage=granted, analytics_storage=granted`);
      } else {
        const parts = [];
        if (!adOk) parts.push(`ad_storage=${decoded.ad_storage}`);
        if (!analyticsOk) parts.push(`analytics_storage=${decoded.analytics_storage}`);
        analysis.warnings.push(`Consent Mode: gcs=${gcs} → ${parts.join(', ')}. Tracciamento potrebbe essere limitato`);
      }
    }
  }

  if (gcd) {
    analysis.params.gcd = gcd;
    analysis.consent.gcd = decodeGcd(gcd);
    // Refine with gcs data
    refineConsentWithGcs(analysis.consent);

    // --- Consent mismatch diagnostics ---
    const gcdData = analysis.consent.gcd;
    if (gcdData) {
      // Detect CMP mapping issue: ad_storage/ad_user_data granted but ad_personalization denied
      const adStorageOk = gcdData.ad_storage && (gcdData.ad_storage.state === 'granted' || gcdData.ad_storage.state === 'not_required');
      const adUserDataOk = gcdData.ad_user_data && (gcdData.ad_user_data.state === 'granted' || gcdData.ad_user_data.state === 'not_required');
      const adPersDenied = gcdData.ad_personalization && gcdData.ad_personalization.state === 'denied';

      if (adStorageOk && adUserDataOk && adPersDenied) {
        analysis.warnings.push(
          'ad_personalization=denied ma ad_storage e ad_user_data sono granted — ' +
          'Probabile errore di mappatura CMP → Google Consent Mode. Il cookie del CMP potrebbe dire "granted" ' +
          'ma il comando gtag(\'consent\',\'update\',{...}) probabilmente non include ad_personalization:\'granted\'. ' +
          'Verifica la configurazione del CMP (es. iubenda/Cookiebot) e assicurati che mappi correttamente ad_personalization.'
        );
      }

      // Detect all denied — likely consent not configured or user denied everything
      const allDenied = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'].every(
        k => gcdData[k] && gcdData[k].state === 'denied'
      );
      if (allDenied) {
        analysis.warnings.push(
          'Tutti i consensi ads/analytics sono denied — tracking fortemente limitato. ' +
          'Se l\'utente ha accettato i cookie, verifica che il CMP invii correttamente il consent update a Google.'
        );
      }

      // Detect default consent not updated (all source='default (not set)')
      const allDefault = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'].every(
        k => gcdData[k] && gcdData[k].source === 'default (not set)'
      );
      if (allDefault && !allDenied) {
        analysis.info.push(
          'Tutti i consensi hanno source "default" — il CMP potrebbe non aver ancora inviato il consent update ' +
          'al momento del firing del tag. Verifica il timing del consent update vs il firing dei tag.'
        );
      }
    }
  }

  if (dma) {
    analysis.params.dma = dma;
    if (dma === '1') {
      analysis.info.push('DMA flag attivo (dma=1) — Utente in area EEA, Digital Markets Act applicabile');
    }
  }

  if (dmaCps) analysis.params.dma_cps = dmaCps;

  if (npa) {
    analysis.params.npa = npa;
    if (npa === '1') {
      analysis.warnings.push('npa=1 — Non-personalized ads. Remarketing potrebbe non funzionare per questo utente');
    }
  }
}

function extractRemainingParams(params, analysis, excludeKeys) {
  const exclude = new Set(excludeKeys);
  const remaining = {};
  for (const [key, val] of params.entries()) {
    if (!exclude.has(key)) {
      remaining[key] = val;
    }
  }
  if (Object.keys(remaining).length > 0) {
    analysis.params._other = remaining;
  }
}

// ============================================================
// REQUEST INTERCEPTION
// ============================================================

// Intercept request body BEFORE the request (for GA4 POST batched events)
// <all_urls> needed to catch sGTM on custom domains
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const { tabId, requestId, url } = details;
    if (tabId < 0) return;
    const state = getTabState(tabId);
    if (!state.recording) return;

    // Only store body for URLs that look like tracking requests
    if (!classifyUrl(url)) return;

    if (details.requestBody && details.requestBody.raw && details.requestBody.raw.length > 0) {
      try {
        const decoder = new TextDecoder();
        let fullBody = '';
        for (const chunk of details.requestBody.raw) {
          if (chunk.bytes) {
            fullBody += decoder.decode(chunk.bytes, { stream: true });
          }
        }
        if (fullBody.trim()) {
          pendingBodies[requestId] = fullBody;
          setTimeout(() => { delete pendingBodies[requestId]; }, 10000);
        }
      } catch (e) {}
    }
  },
  { urls: ['<all_urls>'] },
  ['requestBody']
);

// Intercept completed requests
// <all_urls> to also catch sGTM requests on custom domains (e.g. sgtm.example.com/g/collect)
chrome.webRequest.onCompleted.addListener(
  (details) => {
    const { tabId, url, type, frameId, initiator, requestId } = details;
    if (tabId < 0) return;

    const state = getTabState(tabId);
    if (!state.recording) return;

    const eventType = classifyUrl(url);
    if (!eventType) return;

    // Parse URL params
    let params;
    try {
      const u = new URL(url);
      params = u.searchParams;
    } catch (e) {
      params = new URLSearchParams();
    }

    // Detect transport: browser-side vs server-side (sGTM)
    const transport = detectTransport(url, params);

    // Detect sandbox
    const isSandbox = frameId > 0 || (initiator && initiator.includes('sandbox'));

    // Get POST body if available
    let bodyLines = null;
    if (pendingBodies[requestId]) {
      const body = pendingBodies[requestId];
      delete pendingBodies[requestId];
      bodyLines = body.split('\n').filter(l => l.trim());
    }

    // Parse based on type
    let analysis;
    switch (eventType) {
      case 'gads_conversion':
        analysis = parseGadsConversion(params, url);
        break;
      case 'gads_remarketing':
        analysis = parseGadsRemarketing(params, url);
        break;
      case 'ga4':
        analysis = parseGA4(params, url, bodyLines);
        break;
      case 'doubleclick':
        analysis = {
          type: 'DoubleClick',
          icon: 'doubleclick',
          summaryLine: 'DoubleClick pixel',
          summary: {},
          good: [],
          warnings: [],
          info: ['Hit DoubleClick — tracking pixel per remarketing/floodlight'],
          params: {},
          consent: {}
        };
        parseConsentParams(params, analysis);
        break;
    }

    if (!analysis) return;

    // --- Duplicate conversion detection (Google Ads) ---
    if (eventType === 'gads_conversion' && analysis.summary) {
      const convKey = `${analysis.summary.conversion_id || ''}/${analysis.summary.label || ''}`;
      const prevConversions = state.events.filter(e =>
        e.type === 'Google Ads Conversion' &&
        e.summary &&
        `${e.summary.conversion_id || ''}/${e.summary.label || ''}` === convKey
      );
      if (prevConversions.length > 0) {
        const hasOrderId = analysis.params.transaction_id && analysis.params.transaction_id !== '(not set)';
        if (hasOrderId) {
          // Check if same order ID
          const sameOrderId = prevConversions.some(e =>
            e.params.transaction_id === analysis.params.transaction_id
          );
          if (sameOrderId) {
            analysis.warnings.push(
              `CONVERSIONE DUPLICATA (#${prevConversions.length + 1}) con stesso conversion ID e stesso order_id=${analysis.params.transaction_id}. ` +
              'Google deduplicherà grazie al transaction ID, ma indica un problema di firing multiplo del tag.'
            );
          }
        } else {
          analysis.warnings.push(
            `CONVERSIONE DUPLICATA (#${prevConversions.length + 1}) con stesso conversion ID/label senza transaction ID. ` +
            'RISCHIO: senza order_id Google NON può deduplicare e conterà ogni hit come conversione separata!'
          );
        }
      }
    }

    // --- Checkout funnel analysis ---
    if (analysis.ga4Events) {
      const CHECKOUT_FUNNEL = ['begin_checkout', 'add_shipping_info', 'add_payment_info', 'purchase'];
      for (const ge of analysis.ga4Events) {
        if (ge._checkoutStep || ge.name === 'purchase') {
          const currentStep = ge._checkoutStep || ge.name;
          const currentIdx = CHECKOUT_FUNNEL.indexOf(currentStep);

          // Check what checkout steps we've already seen
          const seenSteps = new Set();
          for (const prevEvent of state.events) {
            if (prevEvent.ga4Events) {
              for (const prevGe of prevEvent.ga4Events) {
                if (CHECKOUT_FUNNEL.includes(prevGe.name)) {
                  seenSteps.add(prevGe.name);
                }
              }
            }
          }

          // Warn about missing prior steps
          if (currentIdx > 0) {
            const missingSteps = [];
            for (let i = 0; i < currentIdx; i++) {
              if (!seenSteps.has(CHECKOUT_FUNNEL[i])) {
                missingSteps.push(CHECKOUT_FUNNEL[i]);
              }
            }
            if (missingSteps.length > 0) {
              ge.warnings.push(
                `Step checkout mancanti prima di ${currentStep}: ${missingSteps.join(', ')}. ` +
                'Il funnel GA4 potrebbe risultare incompleto. Verifica che i tag per questi step siano configurati.'
              );
            } else {
              ge.good.push(`Funnel checkout completo fino a ${currentStep} — tutti gli step precedenti rilevati`);
            }
          }
          delete ge._checkoutStep;
        }
      }
    }

    // --- Duplicate page_view detection ---
    if (analysis.ga4Events) {
      for (const ge of analysis.ga4Events) {
        if (ge._isDuplicateCandidate && ge._pageLocation) {
          const pageUrl = ge._pageLocation;
          const tid = analysis.summary ? analysis.summary.measurement_id || '' : '';
          const trackerKey = `${tid}|${pageUrl}`;

          if (!state.pageViewTracker) state.pageViewTracker = {};

          if (state.pageViewTracker[trackerKey]) {
            const prevTime = state.pageViewTracker[trackerKey].time;
            const count = state.pageViewTracker[trackerKey].count + 1;
            state.pageViewTracker[trackerKey] = { time: Date.now(), count };
            ge.warnings.push(
              `PAGEVIEW DUPLICATA (#${count}) per la stessa URL${tid ? ' e stesso Measurement ID (' + tid + ')' : ''}. ` +
              `Prima page_view registrata ${Math.round((Date.now() - prevTime) / 1000)}s fa senza navigazione. ` +
              'Possibili cause: tag page_view duplicato in GTM, più container GTM che sparano page_view, ' +
              'o SPA che non gestisce correttamente la navigazione.'
            );
          } else {
            state.pageViewTracker[trackerKey] = { time: Date.now(), count: 1 };
          }
          delete ge._isDuplicateCandidate;
          delete ge._pageLocation;
        }
      }
    }

    // --- Transport metadata ---
    analysis.transport = transport;

    if (transport.mode === 'server') {
      analysis.good.push(`Server-side (sGTM) rilevato → ${transport.domain} — Il browser invia i dati al tuo server container, che li forwarda a Google. Maggiore controllo, arricchimento dati lato server, e first-party cookies`);
      if (transport.capi) {
        analysis.good.push('CAPI attivo anche lato server — doppio invio (sGTM + CAPI) per massimo match rate');
      }
    } else {
      // Browser-side
      if (transport.capi) {
        analysis.good.push(`Browser-side + CAPI — Doppio invio: il browser manda direttamente a Google (${transport.domain}), e in parallelo la Conversion API server-side manda lo stesso evento. Massimizza il match rate`);
        analysis.info.push('Il hit server-side CAPI non è visibile qui (va server-to-server). Quello che vedi è solo il lato browser');
      } else {
        analysis.info.push(`Browser-side diretto → ${transport.domain} — Il browser invia direttamente a Google, nessun server container intermedio`);
      }
    }

    // General metadata
    analysis.timestamp = Date.now();
    analysis.url = url;
    analysis.frameId = frameId;
    analysis.requestType = type;
    if (isSandbox && !analysis.sandbox) {
      analysis.sandbox = true;
      // Check if it's specifically Shopify checkout sandbox
      if (initiator && (initiator.includes('shopify') || initiator.includes('checkout'))) {
        analysis.info.push('Richiesta da sandbox Shopify Checkout (Web Pixel) — Tag Assistant non può vederla, ma il tracking funziona correttamente');
      } else {
        analysis.info.push('Richiesta da iframe (possibile sandbox Shopify)');
      }
    }

    // Detect Shopify checkout context from URL
    if (initiator && initiator.includes('web-pixel')) {
      analysis.shopifyWebPixel = true;
      if (!analysis.sandbox) {
        analysis.sandbox = true;
        analysis.info.push('Shopify Web Pixel rilevato — il tag spara dalla sandbox di Shopify');
      }
    }

    state.events.push(analysis);
    updateBadge(tabId);
  },
  { urls: ['<all_urls>'] }
);

// --- Reset pageViewTracker on navigation ---
chrome.webNavigation.onCommitted.addListener((details) => {
  // Only reset for main frame navigations (not iframes)
  if (details.frameId === 0 && details.tabId >= 0) {
    const state = tabData[details.tabId];
    if (state) {
      state.pageViewTracker = {};
    }
  }
});

// --- Tab cleanup ---
chrome.tabs.onRemoved.addListener((tabId) => {
  delete tabData[tabId];
});

// --- Message handler ---
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'getEvents') {
    const state = getTabState(msg.tabId);
    sendResponse({ events: state.events, recording: state.recording });
    return true;
  }

  if (msg.action === 'startRecording') {
    const state = getTabState(msg.tabId);
    state.recording = true;
    updateBadge(msg.tabId);
    sendResponse({ ok: true, recording: true });
    return true;
  }

  if (msg.action === 'stopRecording') {
    const state = getTabState(msg.tabId);
    state.recording = false;
    updateBadge(msg.tabId);
    sendResponse({ ok: true, recording: false });
    return true;
  }

  if (msg.action === 'resetEvents') {
    const state = getTabState(msg.tabId);
    state.events = [];
    state.recording = false;
    updateBadge(msg.tabId);
    sendResponse({ ok: true });
    return true;
  }
});
