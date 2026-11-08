// server.js - Solar Guide Pakistan live price backend
// Node + Express, no database, no paid services. Prices live in prices.json
// on disk (Render free tier: ephemeral disk, so prices.json is a cache -
// the file committed in the repo is the seed, and every successful run
// rewrites it; if the service restarts, it re-fetches on the next schedule).
// Scheduler: every 4 hours at 00:00, 04:00, 08:00, 12:00, 16:00, 20:00 PKT
// (UTC+5, so 19:00, 23:00, 03:00, 07:00, 11:00, 15:00 UTC).
// Failure rule: a failed source keeps its last good value, is marked
// failed, and the overall status is stale if any core source is older
// than 4 hours. Prices are never invented and never averaged.

const express = require('express');
const fs = require('fs');
const path = require('path');
const { SOURCES, runOnce } = require('./fetcher');

const PORT = process.env.PORT || 3000;
const STORE_PATH = path.join(__dirname, 'prices.json');
const ALLOWED_ORIGINS = ['https://solar.ahmadattique.com', 'https://muse.ai'];
const CORE_IDS = ['solarrate', 'checkprice', 'solarpricepakistan', 'jbmssolar', 'billhub', 'solarpanelmarket'];
const STALE_AFTER_HOURS = 4;

function pktNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Karachi' }));
}
function pktIso(d = new Date()) {
  // ISO-like timestamp labelled PKT, e.g. 2026-11-08T18:30:00+05:00
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d);
  const g = (t) => parts.find((p) => p.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}:${g('second')}+05:00`;
}
function loadStore() {
  try { return JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')); }
  catch { return { last_checked_pkt: null, last_run: null, next_run_pkt: null, sources: [], prices: {}, conflicts: [] }; }
}
function saveStore(store) { fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2) + '\n'); }

let store = loadStore();
let running = false;
let lastRun = store.last_run || null;

function ageHours(iso) {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return ms / 3600000;
}
function aggregate(sources) {
  // Build the combined view WITHOUT averaging. Every value is a range
  // with its source named, or a per-source list.
  const byId = Object.fromEntries(sources.map((s) => [s.id, s]));
  const perWatt = [];
  const s = byId.solarrate; if (s && s.status === 'ok' && s.prices) perWatt.push({ source: 'SolarRate', typical_per_watt_pkr: s.prices.typical_per_watt_pkr, most_listings_per_watt_pkr: s.prices.most_listings_per_watt_pkr, source_date: s.source_date });
  const c = byId.checkprice; if (c && c.status === 'ok' && c.prices) perWatt.push({ source: 'CheckPrice', tier1_per_watt_pkr: c.prices.tier1_per_watt_pkr, source_date: c.source_date });
  const conflicts = [];
  for (const src of sources) if (src.conflicts) conflicts.push(...src.conflicts.map((x) => ({ source: src.name, note: x })));
  // Cross-source conflict, stated plainly, not averaged:
  const jb = byId.jbmssolar;
  if (s && jb && s.status === 'ok' && jb.status === 'ok') {
    conflicts.push({ source: 'cross-source', note: 'Solarrate typical panel ~Rs 39.5/W (8 Nov 2026) vs JBMS table Rs 44-45/W (4 Nov 2026). Different dealer sets, different dates, and JBMS adds 17% GST in its panel-price formula. Shown as separate ranges.' });
  }
  return {
    panels_per_watt: perWatt,
    brand_per_watt_by_source: {
      solarrate: s && s.status === 'ok' ? s.prices.brand_per_watt || null : null,
      solarpricepakistan_karachi: byId.solarpricepakistan && byId.solarpricepakistan.status === 'ok' ? byId.solarpricepakistan.prices.brand_per_watt_karachi_pkr || null : null,
      checkprice_brand_table: c && c.status === 'ok' ? c.prices.brand_table_per_watt_pkr || null : null,
      jbmssolar_models: jb && jb.status === 'ok' ? jb.prices.models || null : null,
    },
    plate_585w_pkr: {
      solarrate_typical: s && s.status === 'ok' ? s.prices.plate_585w_typical_pkr || null : null,
      checkprice_range: c && c.status === 'ok' ? c.prices.plate_585w_pkr || null : null,
    },
    inverters_pkr: byId.billhub && byId.billhub.status === 'ok' ? byId.billhub.prices.inverter_pkr || null : null,
    systems_10kw_pkr: byId.solarpanelmarket && byId.solarpanelmarket.status === 'ok' ? byId.solarpanelmarket.prices.system_10kw_pkr || null : null,
    system_costs_solarrate_pkr: s && s.status === 'ok' ? s.prices.system_cost_pkr || null : null,
    conflicts,
  };
}
function overallStatus(sources) {
  // Fresh only if every core source succeeded in the last run AND is < 4h old.
  // Otherwise stale. Never "fresh" on a partial run.
  const core = sources.filter((x) => CORE_IDS.includes(x.id));
  if (!core.length) return 'stale';
  const bad = core.filter((x) => x.status !== 'ok' || ageHours(x.checked_at) == null || ageHours(x.checked_at) > STALE_AFTER_HOURS);
  return bad.length ? 'stale' : 'fresh';
}
function publicPrices() {
  const sources = store.sources || [];
  const checked = sources.filter((x) => x.checked_at).map((x) => x.checked_at).sort();
  const last = checked.length ? checked[checked.length - 1] : store.last_checked_pkt;
  return {
    last_checked_pkt: last ? pktIso(new Date(last)) : null,
    last_checked_pkb: last ? pktIso(new Date(last)) : null, // alias: spec field name
    last_checked_utc: last || null,
    data_age_hours: last ? Math.round(ageHours(last) * 10) / 10 : null,
    status: overallStatus(sources),
    stale_after_hours: STALE_AFTER_HOURS,
    next_run_pkt: store.next_run_pkt || null,
    sources,
    prices: store.prices || {},
    note: 'Prices are ranges from named sources, never averaged into one exact figure. If status is stale, check the source links before you buy.',
  };
}

async function doRefresh(trigger) {
  if (running) return { started: false, reason: 'a refresh is already running' };
  running = true;
  try {
    const run = await runOnce();
    // Merge: keep last good value for any failed source.
    const prev = Object.fromEntries((store.sources || []).map((x) => [x.id, x]));
    const merged = run.results.map((r) => {
      if (r.status === 'ok') return r;
      const old = prev[r.id];
      if (old && old.status === 'ok' && old.prices) {
        return { ...r, prices: old.prices, source_date: old.source_date, kept_last_good_from: old.checked_at, note: 'Fetch or parse failed this run; last good value kept, not invented.' };
      }
      return r;
    });
    // Keep any source that was not in this run at all (should not happen).
    for (const old of Object.values(prev)) if (!merged.find((x) => x.id === old.id)) merged.push(old);
    store = {
      last_checked_pkt: pktIso(),
      last_run: { started_at: run.runStartedAt, finished_at: run.runFinishedAt, trigger, per_source: merged.map((x) => ({ id: x.id, status: x.status, checked_at: x.checked_at })) },
      next_run_pkt: nextRunPkt(),
      sources: merged,
      prices: aggregate(merged),
      conflicts: aggregate(merged).conflicts,
    };
    lastRun = store.last_run;
    saveStore(store);
    return { started: true, ...store.last_run };
  } finally { running = false; }
}

function nextRunUtcMs() {
  // Next 00/04/08/12/16/20 PKT slot after now, computed in UTC instants.
  // PKT = UTC+5, so work on now+5h, find the next slot on that shifted
  // timeline, then shift back. (The earlier wall-clock version double-
  // counted the offset and gave 01:00 instead of 20:00 - fixed 8 Nov 2026.)
  const slots = [0, 4, 8, 12, 16, 20];
  const pktMs = Date.now() + 5 * 3600 * 1000;
  const pkt = new Date(pktMs);
  for (const h of slots) {
    const d = new Date(pkt); d.setUTCHours(h, 0, 0, 0);
    if (d.getTime() > pktMs) return d.getTime() - 5 * 3600 * 1000;
  }
  const d = new Date(pkt); d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - 5 * 3600 * 1000;
}
function nextRunPkt() { return pktIso(new Date(nextRunUtcMs())); }
function msUntilNextRun() { return nextRunUtcMs() - Date.now(); }
function schedule() {
  store.next_run_pkt = nextRunPkt(); saveStore(store);
  setTimeout(async () => {
    await doRefresh('schedule-4h');
    setInterval(() => doRefresh('schedule-4h'), 4 * 3600 * 1000);
    schedule(); // recompute next slot after the interval chain starts
  }, msUntilNextRun());
}

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); return res.status(204).end(); }
  next();
});
app.get('/health', (req, res) => res.json({ ok: true, service: 'solar-price-backend', time_pkt: pktIso() }));
app.get('/', (req, res) => res.json({ service: 'solar-price-backend', endpoints: ['GET /health', 'GET /api/prices', 'GET /api/sync-status', 'POST /api/refresh'], docs: 'See README.md in the repo.' }));
app.get('/api/prices', (req, res) => res.json(publicPrices()));
app.get('/api/sync-status', (req, res) => {
  const sources = store.sources || [];
  res.json({
    last_run: lastRun,
    next_run_pkt: store.next_run_pkt || nextRunPkt(),
    schedule_pkt: '00:00, 04:00, 08:00, 12:00, 16:00, 20:00 PKT, every 4 hours',
    running,
    overall_status: overallStatus(sources),
    per_source: sources.map((x) => ({ id: x.id, name: x.name, url: x.url, status: x.status, checked_at: x.checked_at, source_date: x.source_date || null, age_hours: x.checked_at ? Math.round(ageHours(x.checked_at) * 10) / 10 : null, error: x.error || null, kept_last_good_from: x.kept_last_good_from || null })),
  });
});
app.post('/api/refresh', async (req, res) => {
  const r = await doRefresh('manual');
  if (!r.started) return res.status(409).json({ ok: false, reason: r.reason });
  res.status(202).json({ ok: true, ...r });
});

app.listen(PORT, () => {
  console.log(`solar-price-backend listening on ${PORT}, next run ${nextRunPkt()}`);
  schedule();
  // On startup, refresh only if the stored data is older than 4 hours.
  const last = store.last_checked_pkt;
  if (!last || ageHours(last) > STALE_AFTER_HOURS) {
    setTimeout(() => doRefresh('startup-stale'), 5000);
  }
});
