// scripts/refresh-once.js - one manual refresh, same merge logic as the
// server (keeps last good values on failure). Usage: npm run refresh
const fs = require('fs');
const path = require('path');
const { runOnce } = require('../fetcher');
const STORE = path.join(__dirname, '..', 'prices.json');
(async () => {
  const run = await runOnce();
  let prev = {};
  try { prev = Object.fromEntries(JSON.parse(fs.readFileSync(STORE, 'utf8')).sources.map((x) => [x.id, x])); } catch {}
  const merged = run.results.map((r) => {
    if (r.status === 'ok') return r;
    const old = prev[r.id];
    if (old && old.status === 'ok' && old.prices) return { ...r, prices: old.prices, source_date: old.source_date, kept_last_good_from: old.checked_at };
    return r;
  });
  fs.writeFileSync(STORE, JSON.stringify({ last_checked_pkt: new Date().toISOString(), sources: merged }, null, 2) + '\n');
  console.log('refresh done, see prices.json');
  for (const r of merged) console.log(`- ${r.id}: ${r.status}${r.error ? ` (${r.error})` : ''}`);
})().catch((e) => { console.error(e); process.exit(1); });
