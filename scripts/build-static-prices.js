// scripts/build-static-prices.js - free-hosting replacement for the Render server.
// Runs the same fetcher once, merges failed sources with their last good
// values (never invents a price), and writes prices.json in the EXACT shape
// the live site reads from GET /api/prices (see server.js publicPrices()).
// Intended to run in GitHub Actions every 4 hours (00/04/08/12/16/20 PKT)
// and commit the file, so the site can fetch it as a static file with no
// server, no instance hours and no monthly bill. No dependencies: Node 18+
// only (the fetcher uses the global fetch).
//
// Usage: node scripts/build-static-prices.js
// Exit 0 even when some sources fail: the file still holds last-good values
// and status "stale", exactly as the server did. Exit 1 only on a crash.

const fs = require('fs');
const path = require('path');
const { runOnce } = require('../fetcher');

const STORE = path.join(__dirname, '..', 'prices.json');
const CORE_IDS = ['solarrate', 'checkprice', 'solarpricepakistan', 'billhub', 'solarpanelmarket'];
const STALE_AFTER_HOURS = 4;

function pktIso(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d);
  const g = (t) => parts.find((p) => p.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}:${g('second')}+05:00`;
}
function ageHours(iso) {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return ms / 3600000;
}
// Next 00/04/08/12/16/20 PKT slot after now (PKT = UTC+5).
function nextRunPkt() {
  const slots = [0, 4, 8, 12, 16, 20];
  const pktMs = Date.now() + 5 * 3600 * 1000;
  const pkt = new Date(pktMs);
  for (const h of slots) {
    const d = new Date(pkt); d.setUTCHours(h, 0, 0, 0);
    if (d.getTime() > pktMs) return pktIso(new Date(d.getTime() - 5 * 3600 * 1000));
  }
  const d = new Date(pkt); d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(0, 0, 0, 0);
  return pktIso(new Date(d.getTime() - 5 * 3600 * 1000));
}
// Same aggregation as server.js: ranges kept per source, never averaged.
function aggregate(sources) {
  const byId = Object.fromEntries(sources.map((s) => [s.id, s]));
  const perWatt = [];
  const s = byId.solarrate; if (s && s.status === 'ok' && s.prices) perWatt.push({ source: 'SolarRate', typical_per_watt_pkr: s.prices.typical_per_watt_pkr, most_listings_per_watt_pkr: s.prices.most_listings_per_watt_pkr, source_date: s.source_date });
  const c = byId.checkprice; if (c && c.status === 'ok' && c.prices) perWatt.push({ source: 'CheckPrice', tier1_per_watt_pkr: c.prices.tier1_per_watt_pkr, source_date: c.source_date });
  const conflicts = [];
  for (const src of sources) if (src.conflicts) conflicts.push(...src.conflicts.map((x) => ({ source: src.name, note: x })));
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
  const core = sources.filter((x) => CORE_IDS.includes(x.id));
  if (!core.length) return 'stale';
  const bad = core.filter((x) => x.status !== 'ok' || ageHours(x.checked_at) == null || ageHours(x.checked_at) > STALE_AFTER_HOURS);
  return bad.length ? 'stale' : 'fresh';
}

(async () => {
  const run = await runOnce();
  let prev = {};
  try { prev = Object.fromEntries(JSON.parse(fs.readFileSync(STORE, 'utf8')).sources.map((x) => [x.id, x])); } catch {}
  const merged = run.results.map((r) => {
    if (r.status === 'ok') return r;
    const old = prev[r.id];
    if (old && old.status === 'ok' && old.prices) {
      return { ...r, prices: old.prices, source_date: old.source_date, kept_last_good_from: old.checked_at, note: 'Fetch or parse failed this run; last good value kept, not invented.' };
    }
    return r;
  });
  for (const old of Object.values(prev)) if (!merged.find((x) => x.id === old.id)) merged.push(old);
  const checked = merged.filter((x) => x.checked_at).map((x) => x.checked_at).sort();
  const last = checked.length ? checked[checked.length - 1] : null;
  const out = {
    last_checked_pkt: last ? pktIso(new Date(last)) : null,
    last_checked_utc: last || null,
    data_age_hours: last ? Math.round(ageHours(last) * 10) / 10 : null,
    status: overallStatus(merged),
    stale_after_hours: STALE_AFTER_HOURS,
    next_run_pkt: nextRunPkt(),
    sources: merged,
    prices: aggregate(merged),
    note: 'Prices are ranges from named sources, never averaged into one exact figure. If status is stale, check the source links before you buy.',
  };
  fs.writeFileSync(STORE, JSON.stringify(out, null, 2) + '\n');
  console.log(`static prices written: status=${out.status}, last_checked_pkt=${out.last_checked_pkt}`);
  for (const r of merged) console.log(`- ${r.id}: ${r.status}${r.error ? ` (${r.error})` : ''}${r.kept_last_good_from ? ' (kept last good)' : ''}`);
  const ok = merged.filter((r) => r.status === 'ok').length;
  console.log(`${ok}/${merged.length} sources ok`);
})().catch((e) => { console.error(e); process.exit(1); });
