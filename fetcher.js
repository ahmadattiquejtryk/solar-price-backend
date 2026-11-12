// fetcher.js - Solar Guide Pakistan live price fetcher
// Fetches each legit public source at most once per run, sequentially,
// with a 1 second gap between sources, a browser User-Agent, and a 20s
// timeout. Respects robots.txt: all sources below allow / for User-Agent *
// except solarrate.pk which disallows /api/ only (we never fetch /api/),
// and the WordPress sites which disallow /wp-admin/ only (we never fetch it).
// No source is fetched more than once per run, no login, no paid API.
// If a fetch or a parse fails, the source is marked failed and its last
// good value is kept by the caller. Prices are NEVER invented, NEVER
// averaged into one fake exact figure. Conflicts are kept as ranges.
//
// Tested 8 Nov 2026 (PKT, Asia/Karachi):
//  solarrate.pk            200, parses cleanly
//  checkprice.pk           200, parses cleanly
//  solarpricepakistan.com.pk 200, parses cleanly (wholesale as of 6 Nov 2026)
//  jbmssolar.pk            200, parses cleanly (page dated 4 Nov 2026)
//  billhub.pk              200, parses cleanly (table labelled Dec 2026)
//  solarpanelmarket.pk     200, parses cleanly
//  nepra.org.pk            200, homepage only, no clear tariff figure on it
//  priceguide.pk           FAILED 3x via curl: TLS handshake completes, then
//                          the server sends an empty reply (curl 52). Also
//                          failed via the text-fetch path. Marked UNRELIABLE.
//                          Do not guess a parser result for it; its parser
//                          below is provisional and only runs if a fetch
//                          ever succeeds, and its result is still labelled
//                          with the fetch time and the page's own date.

const SOURCES = [
  { id: 'solarrate', name: 'SolarRate', url: 'https://solarrate.pk/', kind: 'panels' },
  { id: 'checkprice', name: 'CheckPrice', url: 'https://checkprice.pk/solar-panel-price-in-pakistan-today/', kind: 'panels' },
  { id: 'solarpricepakistan', name: 'Solar Price Pakistan (Karachi)', url: 'https://solarpricepakistan.com.pk/solar-panel-price-in-karachi/', kind: 'panels' },
  { id: 'jbmssolar', name: 'JBMS Solar', url: 'https://jbmssolar.pk/', kind: 'panels' },
  { id: 'billhub', name: 'BillHub', url: 'https://billhub.pk/inverter-price-pakistan', kind: 'inverters' },
  { id: 'solarpanelmarket', name: 'Solar Panel Market (10 kW systems)', url: 'https://solarpanelmarket.pk/10kw-solar-system-price-in-pakistan/', kind: 'systems' },
  { id: 'priceguide', name: 'PriceGuide.pk', url: 'https://priceguide.pk/', kind: 'panels', unreliable: true },
  { id: 'nepra', name: 'NEPRA', url: 'https://nepra.org.pk/', kind: 'rules', rulesOnly: true },
];

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 SolarGuidePakistan-PriceBot/1.0 (+https://solar.ahmadattique.com/)';
const FETCH_TIMEOUT_MS = 20000;
const GAP_MS = 1000;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function num(s) { return s == null ? null : Number(String(s).replace(/,/g, '')); }
function toText(html) {
  let t = String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  t = t.replace(/&nbsp;/g, ' ').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&middot;/g, '·').replace(/&rsquo;/g, "'").replace(/&lsquo;/g, "'").replace(/&rdquo;/g, '"').replace(/&ldquo;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  return t.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
// Rs 1,234 / Rs. 1,234 / Rs 39.5 /W / Rs. 175k – 220k  -> {min,max,raw}
function rangeRs(text, re) {
  const m = text.match(re);
  if (!m) return null;
  return { min: num(m[1]), max: m[2] != null ? num(m[2]) : num(m[1]), raw: m[0].trim() };
}
function kToRs(s) {
  // "175k" -> 175000, "1.08M" -> 1080000
  if (s == null) return null;
  const m = String(s).trim().match(/^([\d.]+)\s*([kM])?$/i);
  if (!m) return num(s);
  const v = Number(m[1]);
  if (m[2] && m[2].toLowerCase() === 'k') return Math.round(v * 1000);
  if (m[2] && m[2].toLowerCase() === 'm') return Math.round(v * 1000000);
  return v;
}
function rangeK(text, re) {
  const m = text.match(re);
  if (!m) return null;
  return { min: kToRs(m[1]), max: m[2] != null ? kToRs(m[2]) : kToRs(m[1]), raw: m[0].trim() };
}

async function fetchOne(source) {
  const started = new Date();
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(source.url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' },
        redirect: 'follow',
      });
    } finally { clearTimeout(t); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    if (!html || html.length < 500) throw new Error('empty reply from server');
    return { html, text: toText(html), httpStatus: res.status, fetchedAt: started.toISOString() };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err), fetchedAt: started.toISOString() };
  }
}

// --- Parsers: each returns { prices, source_date, notes[], conflicts[] }
// A parser must return at least one price to count as ok; otherwise failed.

function parseSolarrate(text) {
  const prices = {}; const notes = []; const conflicts = [];
  const upd = text.match(/Updated (\d+ \w+ \d{4}), (\d+:\d+ [ap]m PKT)/i);
  const source_date = upd ? `${upd[1]} ${upd[2]}` : null;
  const typical = rangeRs(text, /Typical rate today\s*Rs ([\d.]+)\s*\/watt/i) || rangeRs(text, /Typical Rs\/W is Rs ([\d.]+)\/W/i);
  if (typical) prices.typical_per_watt_pkr = typical.min;
  const most = rangeRs(text, /Most listings\s*:\s*Rs ([\d.]+)\s*[–-]\s*([\d.]+)\s*\/W/i);
  if (most) prices.most_listings_per_watt_pkr = most;
  const brands = {};
  for (const b of ['Canadian Solar', 'Longi', 'Jinko Solar', 'JA Solar', 'Astronergy']) {
    const m = text.match(new RegExp(b.replace(' ', '\\s+') + '\\s*→\\s*Rs ([\\d.]+)/W\\s+(\\d+) listings[^R]*Rs ([\\d,]+) – ([\\d,]+) per plate', 'i'));
    if (m) brands[b] = { per_watt_pkr: num(m[1]), listings: Number(m[2]), per_plate_pkr: { min: num(m[3]), max: num(m[4]) } };
  }
  if (Object.keys(brands).length) prices.brand_per_watt = brands;
  const systems = {};
  for (const [key, label] of [['3kw', '3 kW system'], ['5kw', '5 kW system'], ['10kw', '10 kW system'], ['15kw', '15 kW system']]) {
    const r = rangeRs(text, new RegExp(label + '\\s*Rs ([\\d,]+) – Rs ([\\d,]+)', 'i'));
    if (r) systems[key] = { pkr: r, note: 'Panels, inverter and installation, no battery' };
  }
  if (Object.keys(systems).length) prices.system_cost_pkr = systems;
  const plate585 = rangeRs(text, /585 W Rs ([\d,]+) typical Rs ([\d.]+)\/W/i);
  if (plate585) prices.plate_585w_typical_pkr = plate585.min;
  notes.push('Dealer listings across Pakistan; typical is the site’s own typical, not an average of the brands below.');
  if (brands['Longi'] && brands['Jinko']) conflicts.push('Solarrate typical Longi/Jinko ~Rs 41/W vs JBMS Solar table Rs 44-45/W on 4 Nov 2026 - different dealer sets and JBMS adds 17% GST in its panel price formula; shown as separate ranges, not averaged.');
  return { prices, source_date, notes, conflicts, ok: !!typical };
}

function parseCheckprice(text) {
  const prices = {}; const notes = []; const conflicts = [];
  const upd = text.match(/(?:Live Daily Update|Last Updated):\s*(\d+ \w+ \d{4}) – (\d+:\d+ [AP]M)/i);
  const source_date = upd ? `${upd[1]} ${upd[2]} PKT` : null;
  const tier = rangeRs(text, /Tier-1 Per Watt(?: Benchmark)?\s*Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)\s*\/\s*W/i);
  if (tier) prices.tier1_per_watt_pkr = tier;
  const plate = rangeRs(text, /585W Single Plate Top Selling\s*Rs\.?\s*([\d,]+)\s*[–-]\s*([\d,]+)/i) || rangeRs(text, /585 Watt Plate Residential Standard \(Top Selling\) Rs\.?\s*([\d,]+)\s*[–-]\s*([\d,]+)/i);
  if (plate) prices.plate_585w_pkr = plate;
  const longi = rangeRs(text, /Longi Hi-MO 7 Bifacial\s*Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)\s*\/\s*W/i);
  if (longi) prices.longi_himo7_per_watt_pkr = longi;
  const jinko = rangeRs(text, /Jinko Tiger Neo N-Type TOPCon\s*Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)\s*\/\s*W/i);
  if (jinko) prices.jinko_tiger_neo_per_watt_pkr = jinko;
  // Brand table (separate from the hero ranges - keep both, do not merge)
  const table = {};
  const rows = [
    ['Jinko Solar N-Type 585W Tiger Neo', /Jinko Solar N-Type 585W Tiger Neo Bifacial TOPCon Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)/i],
    ['Canadian Solar TOPCon 585W', /Canadian Solar TOPCon 585W BiHiKu7 Dual Glass Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)/i],
    ['Longi Solar Hi-MO 7 610W', /Longi Solar Hi-MO 7 \(610W\) HPBC 2\.0 \/ Bifacial Dual Glass Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)/i],
    ['JA Solar N-Type 590W', /JA Solar N-Type 590W DeepBlue 4\.0 Pro SMBB Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)/i],
    ['Trina Solar Vertex N 620W', /Trina Solar Vertex N \(620W\) 210mm Multi-Busbar N-Type Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)/i],
    ['Astronergy Solar 585W', /Astronergy Solar 585W Astro N5 N-Type TOPCon Rs\.?\s*([\d.]+)\s*[–-]\s*([\d.]+)/i],
  ];
  for (const [name, re] of rows) { const r = rangeRs(text, re); if (r) table[name] = r; }
  if (Object.keys(table).length) prices.brand_table_per_watt_pkr = table;
  notes.push('Hero benchmark and brand table are kept separately - they disagree on this page.');
  if (jinko && table['Jinko Solar N-Type 585W Tiger Neo']) {
    conflicts.push(`CheckPrice itself conflicts on Jinko: hero says Rs ${jinko.min}-${jinko.max}/W, brand table says Rs ${table['Jinko Solar N-Type 585W Tiger Neo'].min}-${table['Jinko Solar N-Type 585W Tiger Neo'].max}/W. Both are shown, neither is averaged.`);
  }
  return { prices, source_date, notes, conflicts, ok: !!tier };
}

function parseSolarPricePakistan(text) {
  const prices = {}; const notes = [];
  const upd = text.match(/Wholesale market rates as of (\d+ \w+ \d{4})/i);
  const source_date = upd ? `${upd[1]} (Karachi wholesale)` : 'November 2026 (page heading)';
  const brands = {};
  for (const b of ['Longi', 'JA Solar', 'Jinko', 'Canadian', 'Trina', 'Astronergy', 'Inverex', 'Crown', 'AIKO']) {
    const m = text.match(new RegExp(b + ' from ([\\d.]+) Rs/W ([\\d.]+) – ([\\d.]+)', 'i'));
    if (m) brands[b] = { per_watt_pkr: { min: num(m[1]), max: num(m[3]) } };
  }
  if (Object.keys(brands).length) prices.brand_per_watt_karachi_pkr = brands;
  notes.push('Karachi dealer prices typically 3-7% above wholesale, per the page itself. Sourced daily from Hall Road Lahore, Saddar Karachi, Raja Bazaar Islamabad.');
  return { prices, source_date, notes, conflicts: [], ok: Object.keys(brands).length >= 3 };
}

function parseJbms(text) {
  const prices = {}; const notes = [];
  const upd = text.match(/Solar Panel Price in Pakistan (\d+(?:st|nd|rd|th)? \w+ \d{4})/i) || text.match(/Solar Panel Price in Pakistan – Daily Updated Rates (\d+(?:st|nd|rd|th)? \w+ \d{4})/i);
  const source_date = upd ? upd[1] : null;
  const models = {};
  const known = [
    ['Jinko N-Type Bifacial 590W', /Jinko N-Type Bifacial, Double Glass, 590W (\d+) ([\d,]+) In Stock/i],
    ['Canadian Solar TopCon Bifacial 585W', /Canadian Solar TopCon, Bifacial Double Glass, 585W (\d+) ([\d,]+) In Stock/i],
    ['Canadian Solar TopCon Bifacial 610W', /Canadian Solar TopCon, Bifacial Double Glass, 610W (\d+) ([\d,]+) In Stock/i],
    ['Jinko N-Type Monofacial 585W', /Jinko N-Type Monofacial, Single Glass, 585W (\d+) ([\d,]+) In Stock/i],
    ['Longi HiMo 10X HPBC 585W', /Longi HiMo 10X HPBC 2\.0, Monofacial Single Glass, 585W (\d+) ([\d,]+) In Stock/i],
    ['Longi HiMo 7 N-Type Bifacial 590W', /Longi HiMo 7 N-Type, Bifacial, 590W (\d+) ([\d,]+) In Stock/i],
    ['JA Solar N-Type 605W', /JA Solar N-Type, A-Grade Documented, 605W (\d+) ([\d,]+) In Stock/i],
    ['JA Solar N-Type 610W', /JA Solar N-Type, A-Grade Documented, 610W (\d+) ([\d,]+) In Stock/i],
    ['Trina N-Type 585W', /Trina N-Type Monocrystalline, Documented, 585W (\d+) ([\d,]+) In Stock/i],
    ['Astro Energy N-Type Bifacial 585W', /Astro Energy N-Type Bifacial, Double Glass 20BB, 585W (\d+) ([\d,]+) In Stock/i],
  ];
  for (const [name, re] of known) { const m = text.match(re); if (m) models[name] = { per_watt_pkr: num(m[1]), per_plate_pkr: num(m[2]) }; }
  if (Object.keys(models).length) prices.models = models;
  notes.push('Page states its formula: Panel Price = Wattage x Rs/Watt x 1.17 (GST). That is why its per-plate prices are higher than wattage x per-watt alone.');
  return { prices, source_date, notes, conflicts: [], ok: Object.keys(models).length >= 5 };
}

function parseBillhub(text) {
  const prices = {}; const notes = [];
  const rows = {};
  const labels = ['3 kW string', '5 kW string', '5 kW hybrid', '7 kW string', '10 kW 3-phase', '15 kW 3-phase', '25 kW commercial', '50 kW commercial'];
  const brands = ['Huawei', 'Growatt', 'Solis', 'Fronius', 'Deye'];
  for (let li = 0; li < labels.length; li++) {
    const label = labels[li];
    const idx = text.indexOf(label);
    if (idx < 0) continue;
    // Segment ends at the next row label, so a row can never bleed into the next row.
    let end = text.length;
    for (let j = li + 1; j < labels.length; j++) { const n = text.indexOf(labels[j], idx + label.length); if (n > 0) { end = n; break; } }
    const seg = text.slice(idx + label.length, end);
    // Columns in order: Huawei, Growatt, Solis, Fronius, Deye.
    // A column is either "Rs. X – Y" or "n/a" - scan tokens in order so
    // n/a columns stay aligned instead of shifting the next brand's price.
    const tokens = [...seg.matchAll(/Rs\.?\s*([\d.]+[kM]?)\s*[–-]\s*([\d.]+[kM]?)|n\/a/gi)];
    if (tokens.length < 3) continue;
    const row = {};
    tokens.slice(0, 5).forEach((m, i) => {
      if (m[1] != null) row[brands[i]] = { min: kToRs(m[1]), max: kToRs(m[2]) };
      else row[brands[i]] = null; // n/a on this page
    });
    rows[label] = row;
  }
  if (Object.keys(rows).length) prices.inverter_pkr = rows;
  notes.push('Ranges reflect wholesale-to-retail spread, per the page. Authorised-dealer pricing sits mid-range. Table on the page is labelled Dec 2026.');
  return { prices, source_date: '2026 (page heading, table labelled Dec 2026)', notes, conflicts: [], ok: Object.keys(rows).length >= 4 };
}

function parseSolarPanelMarket(text) {
  const prices = {}; const notes = [];
  const on = rangeRs(text, /On-Grid ([\d,]+) – ([\d,]+)/i);
  const hy = rangeRs(text, /Hybrid ([\d,]+) – ([\d,]+)/i);
  const off = text.match(/Off-Grid ([\d,]+) – ([\d,]+)\+/i);
  if (on || hy) prices.system_10kw_pkr = {
    on_grid: on || null,
    hybrid: hy || null,
    off_grid: off ? { min: num(off[1]), max: num(off[2]), note: 'plus, larger battery bank' } : null,
  };
  const inv = rangeRs(text, /Hybrid inverter 10kW \(Growatt, Inverex Nitrox, Solis, GoodWe, Huawei\) ([\d,]+) – ([\d,]+)/i);
  const bat = rangeRs(text, /Lithium battery bank 10-15 kWh ([\d,]+) – ([\d,]+)/i);
  if (inv || bat) prices.components_10kw_hybrid_pkr = { hybrid_inverter: inv || null, lithium_battery_10_15kwh: bat || null };
  notes.push('Ranges reflect market quotes across Karachi, Lahore and Islamabad installers in mid-2026, per the page - older than the panel sources, so treat as a guide range, not a live quote.');
  return { prices, source_date: 'November 2026 (page heading)', notes, conflicts: [], ok: !!(on && hy) };
}

function parsePriceguide(text) {
  // PROVISIONAL only - this source has never returned a body in testing
  // (empty reply, curl 52, 3 attempts on 8 Nov 2026). Only runs if a fetch
  // ever succeeds. Do not trust a result from this parser without a fetch.
  const prices = {}; const notes = [];
  const upd = text.match(/Last verified:\s*(\d+(?:st|nd|rd|th)? \w+ \d{4})/i);
  const longi = text.match(/Longi solar, mono perc, Hi-MO, 580W\s*\|\s*Rs (\d+)\s*\|\s*Rs ([\d,]+)/i);
  const jinko = text.match(/Jinko Solar\. Mono-PERC, N-type, 600W\s*\|\s*Rs (\d+)\s*\|\s*Rs ([\d,]+)/i);
  if (longi) prices.longi_580w = { per_watt_pkr: num(longi[1]), per_plate_pkr: num(longi[2]) };
  if (jinko) prices.jinko_600w = { per_watt_pkr: num(jinko[1]), per_plate_pkr: num(jinko[2]) };
  notes.push('PROVISIONAL parser - priceguide.pk returned an empty reply in every test on 8 Nov 2026, so this parser has not been verified against a live body.');
  return { prices, source_date: upd ? upd[1] : null, notes, conflicts: [], ok: !!(longi && jinko) };
}

function parseNepra(text) {
  // Rules only. Homepage has no clear tariff figure (checked 8 Nov 2026:
  // 86 mentions of "tariff" as a menu/section word, no published figure,
  // no SRO 251 text on the homepage). Do not parse a price from it.
  return {
    prices: {},
    source_date: null,
    notes: ['Rules reference only. No price parsed from nepra.org.pk - the homepage publishes no clear tariff figure. Tariff and net-billing rules are cited from NEPRA Prosumer Regulations 2026, S.R.O. 251(I)/2026, as already shown on the site.'],
    conflicts: [],
    ok: true,
  };
}

const PARSERS = {
  solarrate: parseSolarrate, checkprice: parseCheckprice, solarpricepakistan: parseSolarPricePakistan,
  jbmssolar: parseJbms, billhub: parseBillhub, solarpanelmarket: parseSolarPanelMarket,
  priceguide: parsePriceguide, nepra: parseNepra,
};

async function runOnce() {
  const runStartedAt = new Date().toISOString();
  const results = [];
  for (const source of SOURCES) {
    const fetched = await fetchOne(source);
    if (fetched.error) {
      results.push({ id: source.id, name: source.name, url: source.url, kind: source.kind, status: 'failed', error: fetched.error, checked_at: fetched.fetchedAt, prices: null, source_date: null, notes: source.unreliable ? ['Known unreliable in testing on 8 Nov 2026: server returns an empty reply after TLS.'] : [] });
    } else {
      try {
        const parsed = PARSERS[source.id](fetched.text);
        if (source.rulesOnly || parsed.ok) {
          results.push({ id: source.id, name: source.name, url: source.url, kind: source.kind, status: 'ok', http_status: fetched.httpStatus, checked_at: fetched.fetchedAt, prices: parsed.prices, source_date: parsed.source_date, notes: parsed.notes || [], conflicts: parsed.conflicts || [] });
        } else {
          results.push({ id: source.id, name: source.name, url: source.url, kind: source.kind, status: 'failed', error: 'parse failed: no expected price pattern found in the fetched page (page may have changed layout)', checked_at: fetched.fetchedAt, prices: null, source_date: parsed.source_date || null, notes: parsed.notes || [] });
        }
      } catch (err) {
        results.push({ id: source.id, name: source.name, url: source.url, kind: source.kind, status: 'failed', error: `parse error: ${err.message}`, checked_at: fetched.fetchedAt, prices: null, source_date: null, notes: [] });
      }
    }
    await sleep(GAP_MS);
  }
  return { runStartedAt, runFinishedAt: new Date().toISOString(), results };
}

module.exports = { SOURCES, runOnce, fetchOne, PARSERS };
