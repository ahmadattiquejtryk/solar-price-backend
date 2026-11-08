// scripts/ping.js - keep-alive pinger for the Render free tier.
// Render free web services sleep after 15 minutes with no traffic, and
// the in-process 4-hour timer sleeps with them. Ping /health every
// 10 minutes from a free external monitor so the service stays awake.
// Usage: set RENDER_URL, then run `node scripts/ping.js` from a free
// cron service (cron-job.org) or from any always-on machine.
// Better still: also schedule a free cron-job.org job that POSTs to
// /api/refresh at 00:00, 04:00, 08:00, 12:00, 16:00, 20:00 PKT, so a
// refresh happens even if this process was asleep at the slot time.
const url = (process.env.RENDER_URL || '').replace(/\/$/, '') + '/health';
(async () => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  console.log(new Date().toISOString(), 'ping', url, res.status);
  process.exit(res.ok ? 0 : 1);
})().catch((e) => { console.error(e.message); process.exit(1); });
