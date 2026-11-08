// scripts/test-run.js - run the fetcher once, print a summary, write
// test-run-<date>.json in the repo root. Does not start the server.
// Usage: npm run test-run
const fs = require('fs');
const path = require('path');
const { runOnce } = require('../fetcher');

(async () => {
  const run = await runOnce();
  const out = path.join(__dirname, '..', `test-run-${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(out, JSON.stringify(run, null, 2) + '\n');
  console.log(`\nTest run finished at ${run.runFinishedAt}`);
  console.log(`Wrote ${out}\n`);
  for (const r of run.results) {
    console.log(`- ${r.id} (${r.name}): ${r.status}${r.source_date ? ` | page date: ${r.source_date}` : ''}${r.error ? ` | ERROR: ${r.error}` : ''}`);
    if (r.status === 'ok' && r.prices) console.log(`  prices: ${JSON.stringify(r.prices).slice(0, 600)}`);
    if (r.conflicts && r.conflicts.length) for (const c of r.conflicts) console.log(`  CONFLICT: ${c}`);
    if (r.notes && r.notes.length) for (const n of r.notes) console.log(`  note: ${n}`);
  }
  const ok = run.results.filter((r) => r.status === 'ok').length;
  console.log(`\n${ok}/${run.results.length} sources ok`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
