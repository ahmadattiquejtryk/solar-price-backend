# Solar Price Backend — Solar Guide Pakistan

A small Node.js service that verifies solar prices from legit public
Pakistani sources **every 4 hours**, so
[solar.ahmadattique.com](https://solar.ahmadattique.com) can show live,
verified data instead of the 4 Nov 2026 snapshot.

- **No paid services. No database. No login.**
- **Never invents a price.** If a source fails, its last good value is
  kept, the source is marked `failed`, and the overall status goes
  `stale` if any core source is older than 4 hours.
- **Conflicts are shown as ranges**, never averaged into one fake exact
  figure.

## Schedule — every 4 hours, PKT

`00:00, 04:00, 08:00, 12:00, 16:00, 20:00 PKT` (Asia/Karachi, UTC+5),
plus a manual `POST /api/refresh`. The timer lives in the process, so
the service must stay awake — see **Render free tier** below.

## Sources

| Source | URL | What is parsed | Test 8 Nov 2026 |
|---|---|---|---|
| SolarRate | https://solarrate.pk/ | Typical Rs/W, most-listings range, brand per-W and per-plate, system costs 3/5/10/15 kW, page date | **ok** — page 8 Nov 2026, 5:34 am PKT, 5 dealers, 87 listings, typical Rs 39.5/W |
| CheckPrice | https://checkprice.pk/solar-panel-price-in-pakistan-today/ | Tier-1 Rs/W range, 585W plate range, Longi Hi-MO 7, Jinko Tiger Neo, brand table | **ok** — Live 8 Nov 2026, 04:50 PM, Tier-1 Rs 37–46/W, 585W Rs 22,500–25,500 |
| Solar Price Pakistan (Karachi) | https://solarpricepakistan.com.pk/solar-panel-price-in-karachi/ | Brand per-W ranges, Karachi | **ok** — wholesale as of 6 Nov 2026; Longi Rs 42.60–46.20/W, Jinko Rs 40.65–43.75/W, JA Rs 39.75–42.50/W |
| JBMS Solar | https://jbmssolar.pk/ | Model table per-W and per-plate | **ok** — page dated 4 Nov 2026; Jinko/Longi/Canadian Rs 44–45/W, e.g. Jinko 590W Rs 29,338/plate |
| BillHub | https://billhub.pk/inverter-price-pakistan | Huawei, Growatt, Solis, Fronius, Deye inverter ranges by size/type | **ok** — 5 kW string Huawei Rs 175k–220k, Growatt Rs 130k–170k; 5 kW hybrid Huawei Rs 285k–340k. Table on the page is labelled Dec 2026 |
| Solar Panel Market | https://solarpanelmarket.pk/10kw-solar-system-price-in-pakistan/ | 10 kW on-grid / hybrid / off-grid ranges, inverter + battery components | **ok** — on-grid Rs 850,000–1,300,000, hybrid Rs 1,300,000–2,000,000, off-grid Rs 1,800,000–2,500,000+. Page says these are mid-2026 installer quotes, so treat as a guide range |
| PriceGuide.pk | https://priceguide.pk/ | Longi 580W, Jinko 600W per-W and per-plate, last-verified date | **FAILED — unreliable.** 3 attempts on 8 Nov 2026 via curl: TLS handshake completes, then the server sends an empty reply (curl 52). Also failed via text fetch. The parser in `fetcher.js` is provisional only and has never been verified against a live body. This source is **not** a core source: its failure does not by itself make the overall status stale, but it is listed as failed in every response until a fetch succeeds. |
| NEPRA | https://nepra.org.pk/ | Rules reference only | **ok, no prices** — homepage fetched (200), but it publishes no clear tariff figure. No price is parsed from it. Tariff / net-billing rules are cited from NEPRA Prosumer Regulations 2026, S.R.O. 251(I)/2026, as already shown on the site. |

Full test output: `test-run-2026-11-08.json` in this repo (7/8 sources ok;
only PriceGuide.pk failed, on fetch, not on parse).

### Robots and rate limits

- Each source is fetched **at most once per run**, sequentially, with a
  1 second gap, a browser User-Agent, and a 20 second timeout.
- `robots.txt` checked 8 Nov 2026: solarrate.pk allows `/` (disallows
  `/api/` only, never fetched); checkprice.pk, jbmssolar.pk,
  solarpricepakistan.com.pk, solarpanelmarket.pk disallow `/wp-admin/`
  only; billhub.pk and nepra.org.pk allow `/`. No disallowed path is
  fetched.

### Conflicts found in the test run (kept, not hidden)

- CheckPrice conflicts with itself on Jinko: hero Rs 40.50–43.50/W,
  brand table Rs 44.70–44.90/W. Both are returned, neither averaged.
- Cross-source: Solarrate typical ~Rs 39.5/W (8 Nov) vs JBMS Rs 44–45/W
  (4 Nov). Different dealer sets, different dates, and JBMS adds 17% GST
  in its panel-price formula (`Panel Price = Wattage × Rs/Watt × 1.17`).
  Shown as separate ranges.

## Endpoints

### `GET /health`
```json
{ "ok": true, "service": "solar-price-backend", "time_pkt": "2026-11-08T18:33:18+05:00" }
```

### `GET /api/prices`
```json
{
  "last_checked_pkt": "2026-11-08T18:33:18+05:00",
  "last_checked_pkb": "2026-11-08T18:33:18+05:00",
  "last_checked_utc": "2026-11-08T13:33:18.186Z",
  "data_age_hours": 0,
  "status": "fresh",
  "stale_after_hours": 4,
  "next_run_pkt": "2026-11-08T20:00:00+05:00",
  "sources": [
    { "id": "solarrate", "name": "SolarRate", "url": "https://solarrate.pk/",
      "kind": "panels", "status": "ok", "checked_at": "2026-11-08T13:33:02.983Z",
      "source_date": "8 Nov 2026 5:34 am PKT",
      "prices": { "typical_per_watt_pkr": 39.5,
        "most_listings_per_watt_pkr": { "min": 37.5, "max": 42 },
        "brand_per_watt": { "Longi": { "per_watt_pkr": 41.4, "listings": 11,
          "per_plate_pkr": { "min": 24293, "max": 27574 } } } } },
    { "id": "priceguide", "name": "PriceGuide.pk", "url": "https://priceguide.pk/",
      "kind": "panels", "status": "failed",
      "error": "fetch failed",
      "checked_at": "2026-11-08T13:33:15.944Z", "prices": null }
  ],
  "prices": {
    "panels_per_watt": [ { "source": "SolarRate", "typical_per_watt_pkr": 39.5, "...": "..." } ],
    "brand_per_watt_by_source": { "solarrate": {}, "solarpricepakistan_karachi": {}, "checkprice_brand_table": {}, "jbmssolar_models": {} },
    "plate_585w_pkr": { "solarrate_typical": 22230, "checkprice_range": { "min": 22500, "max": 25500 } },
    "inverters_pkr": { "5 kW string": { "Huawei": { "min": 175000, "max": 220000 } } },
    "systems_10kw_pkr": { "on_grid": { "min": 850000, "max": 1300000 } },
    "conflicts": [ { "source": "CheckPrice", "note": "CheckPrice itself conflicts on Jinko..." } ]
  },
  "note": "Prices are ranges from named sources, never averaged into one exact figure. If status is stale, check the source links before you buy."
}
```
Notes: `last_checked_pkb` is an alias for `last_checked_pkt` (the spec's
field name, kept for compatibility). `status` is `fresh` only when every
core source (`solarrate`, `checkprice`, `solarpricepakistan`,
`jbmssolar`, `billhub`, `solarpanelmarket`) succeeded in the last run and
is under 4 hours old. PriceGuide.pk is not core, because it is
unreliable in testing; NEPRA is rules-only and carries no price.

### `GET /api/sync-status`
```json
{
  "last_run": { "started_at": "2026-11-08T13:33:02.983Z", "finished_at": "2026-11-08T13:33:20.465Z", "trigger": "manual",
    "per_source": [ { "id": "solarrate", "status": "ok", "checked_at": "2026-11-08T13:33:02.983Z" } ] },
  "next_run_pkt": "2026-11-08T20:00:00+05:00",
  "schedule_pkt": "00:00, 04:00, 08:00, 12:00, 16:00, 20:00 PKT, every 4 hours",
  "running": false,
  "overall_status": "fresh",
  "per_source": [ { "id": "solarrate", "name": "SolarRate", "url": "https://solarrate.pk/", "status": "ok", "checked_at": "...", "source_date": "8 Nov 2026 5:34 am PKT", "age_hours": 0, "error": null } ]
}
```

### `POST /api/refresh`
Triggers a run now. Returns `202` with the run summary, or `409` if a
run is already in progress. No auth — the data is public price data, and
the lock prevents hammering. Do not expose it as a button on the public
site; use it from the deploy owner only, or from the cron-job.org job
below.

## Run locally

```sh
npm install
npm run test-run     # fetcher only, writes test-run-YYYY-MM-DD.json
npm start            # server on PORT (default 3000)
curl localhost:3000/health
curl localhost:3000/api/prices
curl -X POST localhost:3000/api/refresh
```

## Free hosting via GitHub Actions (since 24 Nov 2026 - Render suspended)

Render's free tier suspended this service on 21 Nov 2026 (shared 750
instance-hours/month ran out). The replacement needs no server at all:

- `.github/workflows/refresh-prices.yml` runs every 4 hours
  (00/04/08/12/16/20 PKT) on GitHub's free runners: 6 runs/day, ~2 min
  each, ~360 min/month of the 2,000 free minutes on a private repo
  (unlimited if the repo is public).
- `scripts/build-static-prices.js` runs the same fetcher and writes
  `prices.json` in the exact `GET /api/prices` shape the site reads
  (same merge rule: a failed source keeps its last good value, status
  goes stale, nothing is invented).
- The site then fetches `prices.json` as a static file. Two serve
  options: make this repo public and fetch from
  `raw.githubusercontent.com` (sends `Access-Control-Allow-Origin: *`,
  5-minute cache), or have Actions upload the file to Hostinger and
  serve it same-origin from `solar.ahmadattique.com/prices.json`.
- Caveat: `data_age_hours` in the static file is frozen at its build
  value (0), so the file's own `last_checked_pkt` is the honest age;
  the next scheduled run overwrites it within 4 hours.

## Deploy (Render free tier, same pattern as the Project CRM)

The code was **not** deployed in this task. Deploy steps for Ahmad:

1. Create a GitHub repo, following the existing pattern
   `github.com/ahmadattiquejtryk/project-crm`:
   `github.com/ahmadattiquejtryk/solar-price-backend` (private is fine).
   Push this folder to it.
2. In Render: New → Web Service → connect that repo.
   Build command `npm install`, start command `node server.js`,
   plan **Free**, or use `render.yaml` in this repo (New → Blueprint).
   Health check path `/health`.
3. Note the Render URL, e.g.
   `https://solar-price-backend.onrender.com`. Test it:
   `https://solar-price-backend.onrender.com/api/prices`.

### Render free tier — sleep limit, stated plainly

Render free web services **sleep after 15 minutes with no traffic**,
and the in-process 4-hour timer sleeps with them. The same method as
the Project CRM is used here, and it is a workaround, not a guarantee:

- Set up a free monitor (UptimeRobot, free plan, or cron-job.org) to
  ping `GET /health` every 10 minutes. `scripts/ping.js` does one ping:
  `RENDER_URL=https://solar-price-backend.onrender.com node scripts/ping.js`.
- **Also** schedule a free cron-job.org job that `POST`s to
  `/api/refresh` at 00:00, 04:00, 08:00, 12:00, 16:00, 20:00 PKT, so a
  refresh happens even if the process was asleep at the slot time.
- Render free has a monthly instance-hours allowance; a pinger that
  keeps it awake 24/7 uses most of it. If Render ever reports the
  allowance as used up, the service will sleep until the next month —
  the site must then fall back to its last good data and show `stale`.
  A paid Render plan removes this limit; nothing in this code needs to
  change for it.

## How solar.ahmadattique.com should use it

The live site is a static export and cannot run this backend itself.
It should fetch the API from the browser (CORS allows only
`https://solar.ahmadattique.com` and `https://muse.ai`):

```js
const r = await fetch('https://solar-price-backend.onrender.com/api/prices');
const d = await r.json();
// Show: d.status, d.last_checked_pkt, d.data_age_hours
// If d.status === 'stale' or d.data_age_hours > 4, show a stale banner
// and keep the last good prices, with a link to each source in d.sources.
// Never show a price without its source name and checked date.
```

That site edit is **not** part of this task — it needs a separate edit
to the Muse artifact and a re-export/re-upload to Hostinger.

## Files

- `server.js` — Express server, CORS allowlist, scheduler, merge logic.
- `fetcher.js` — one fetcher + one parser per source, with the test
  results of 8 Nov 2026 in its header comment.
- `prices.json` — seed store, written by the test run on 8 Nov 2026
  (7/8 sources ok, PriceGuide.pk failed). On Render the disk is
  ephemeral, so this file is a cache, not the database — the service
  re-fetches on its next scheduled run after a restart.
- `render.yaml` — Render Blueprint, free plan.
- `scripts/test-run.js` — `npm run test-run`.
- `scripts/refresh-once.js` — `npm run refresh`.
- `scripts/ping.js` — keep-alive ping.
- `test-run-2026-11-08.json` — full test-run output for 8 Nov 2026.

## When a source changes layout

1. Run `npm run test-run` and read which source is `failed` and why.
2. Fetch that page, find the new pattern, update only its parser in
   `fetcher.js`, and re-run the test. Do not widen a parser to guess —
   if the new layout cannot be parsed reliably, leave that source
   `failed` and let the site show its last good value with a stale flag.
