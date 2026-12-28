// A run: probe every active target, settle each one's state, store it, and keep
// the outage ledger (one row per unbroken stretch of trouble per target).
import { now } from './db.mjs';
import { httpGet, classify } from './probe.mjs';
import { Browser } from './browser.mjs';
import { relinkIncidents } from './import.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

async function httpCheck(t, url = t.probe_url, expect = t.expect) {
  let r = await httpGet(url);
  // Some servers drop connections that announce a browser but do not handshake
  // like one. Ask again as plain curl before believing a network-level failure.
  if (!r.ok && ['reset', 'empty-reply', 'http2-error', 'timeout'].includes(r.error)) {
    const plain = await httpGet(url, { ua: null });
    if (plain.ok) r = plain;
  }
  let c = classify(r, { expect, probeUrl: url });
  // Several bot filters wave through a client that says plainly it is curl while
  // challenging one that claims to be a browser. Try the honest one before giving up.
  if (r.ok && c.state !== 'up') {
    const plain = await httpGet(url, { ua: null });
    const pc = classify(plain, { expect, probeUrl: url });
    if (plain.ok && pc.state === 'up') { r = plain; c = pc; }
  }
  return { ...c, http: r.status || null, latency_ms: r.ms ?? null, final_url: r.finalUrl || url, via: 'http', attempts: 1 };
}

const isWeakAlt = (url) => /\/robots\.txt$/i.test(url || '');

/**
 * opts: { kind, only: [slug], category, browser: bool, retries, log }
 */
export async function runChecks(db, opts = {}) {
  const { kind = 'manual', only = null, category = null, browser: useBrowser = true,
    retries = 2, retryWaitMs = 20_000, log = () => {} } = opts;

  let targets = db.prepare('SELECT * FROM targets WHERE active = 1 ORDER BY category, name').all();
  if (only) targets = targets.filter((t) => only.includes(t.slug));
  if (category) targets = targets.filter((t) => t.category === category);
  if (!targets.length) return { total: 0, results: [] };

  const started = now();
  const runId = Number(db.prepare('INSERT INTO runs(kind, started_at) VALUES (?, ?)').run(kind, started).lastInsertRowid);

  // Pass 1: plain HTTP for everyone.
  log(`probing ${targets.length} targets`);
  const results = await pool(targets, 8, (t) => httpCheck(t));

  // Pass 2: anything down gets asked again before we believe it.
  for (let attempt = 2; attempt <= retries + 1; attempt++) {
    const failing = results.map((r, i) => (r.state === 'down' ? i : -1)).filter((i) => i >= 0);
    if (!failing.length) break;
    log(`${failing.length} down; retry ${attempt - 1} of ${retries} in ${retryWaitMs / 1000}s`);
    await sleep(retryWaitMs);
    await pool(failing, 6, async (i) => {
      const again = await httpCheck(targets[i]);
      results[i] = { ...again, attempts: attempt };
    });
  }

  // Pass 3: a challenge answered instead of the site, or a page with none of its
  // usual content (a script-built page, a stub). Load it in a real browser.
  const gated = () => results.map((r, i) => (r.state === 'gated' ? i : -1)).filter((i) => i >= 0);
  const forBrowser = () => results.map((r, i) => (r.state === 'gated' || r.error === 'unexpected-content' ? i : -1)).filter((i) => i >= 0);
  if (useBrowser && forBrowser().length) {
    let b = null;
    try { b = await Browser.launch(); } catch (e) { log(`browser unavailable: ${e.message}`); }
    if (b) {
      log(`${forBrowser().length} not visible over plain HTTP; loading each in headless Chromium`);
      try {
        await pool(forBrowser(), 4, async (i) => {
          const t = targets[i];
          const wasGated = results[i].state === 'gated';
          const judge = (p) => classify({ ...p, gateHay: `${p.title} ${p.text}` }, { expect: t.expect, probeUrl: t.probe_url });
          try {
            const page = await b.load(t.probe_url, { settled: (p) => judge(p).state !== 'gated' && p.text.length > 150 });
            const c = judge(page);
            if (!wasGated) {
              if (c.state === 'up') {
                results[i] = { ...c, http: page.status || null, latency_ms: page.ms, final_url: page.finalUrl, via: 'browser', attempts: results[i].attempts };
              }
            } else if (c.state !== 'gated') {
              results[i] = { ...c, http: page.status || null, latency_ms: page.ms, final_url: page.finalUrl,
                via: 'browser', attempts: results[i].attempts };
            } else {
              results[i].note = `${results[i].note}; still challenged in a headless browser`;
            }
          } catch (e) {
            results[i].note = `${results[i].note}; browser check failed (${e.message})`;
          }
        });
      } finally { await b.close(); }
    }
  }

  // Pass 4: still gated. If the same service has an API or feed, ask that.
  await pool(gated().filter((i) => targets[i].alt_probe_url), 6, async (i) => {
    const t = targets[i];
    const alt = await httpCheck(t, t.alt_probe_url, t.alt_expect);
    const gate = results[i].note;
    if (alt.state === 'up' && !isWeakAlt(t.alt_probe_url)) {
      results[i] = { ...alt, via: 'alt', attempts: results[i].attempts,
        note: `Page is behind a bot challenge (${gate}); its API/feed at ${t.alt_probe_url} answers normally` };
    } else if (alt.state === 'down' || alt.state === 'degraded') {
      results[i] = { ...results[i], state: 'degraded', error: alt.error, via: 'alt',
        note: `Page is behind a bot challenge (${gate}); its API/feed at ${t.alt_probe_url} is failing: ${alt.note}` };
    } else if (alt.state === 'up') {
      results[i].note = `${gate}; robots.txt answers, which shows the edge is up but not the site`;
    }
  });

  // Store, and keep the outage ledger.
  const insCheck = db.prepare(`INSERT INTO checks(target_id, run_id, checked_at, state, http, latency_ms, final_url, error, via, title, note, attempts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const openOutage = db.prepare('SELECT * FROM outages WHERE target_id = ? AND closed_at IS NULL');
  const at = now();
  const counts = { up: 0, gated: 0, degraded: 0, down: 0 };
  db.exec('BEGIN');
  targets.forEach((t, i) => {
    const r = results[i];
    counts[r.state]++;
    insCheck.run(t.id, runId, at, r.state, r.http, r.latency_ms, r.final_url, r.error, r.via, r.title || null, r.note || null, r.attempts);
    const open = openOutage.get(t.id);
    if (r.state === 'down' || r.state === 'degraded') {
      if (open) {
        const worst = open.worst_state === 'down' || r.state === 'down' ? 'down' : 'degraded';
        db.prepare('UPDATE outages SET last_seen_at = ?, worst_state = ?, last_note = ?, failed_checks = failed_checks + 1 WHERE id = ?')
          .run(at, worst, r.note || null, open.id);
      } else {
        db.prepare('INSERT INTO outages(target_id, opened_at, last_seen_at, worst_state, last_note) VALUES (?, ?, ?, ?, ?)')
          .run(t.id, at, at, r.state, r.note || null);
      }
    } else if (r.state === 'up' && open) {
      db.prepare('UPDATE outages SET closed_at = ? WHERE id = ?').run(at, open.id);
    } // gated: we saw nothing, so the ledger stays as it was.
  });
  db.prepare('UPDATE runs SET finished_at = ?, total = ?, up = ?, gated = ?, degraded = ?, down = ? WHERE id = ?')
    .run(now(), targets.length, counts.up, counts.gated, counts.degraded, counts.down, runId);
  db.exec('COMMIT');
  relinkIncidents(db);

  return { runId, started, total: targets.length, ...counts,
    results: targets.map((t, i) => ({ slug: t.slug, name: t.name, org: t.org, category: t.category, ...results[i] })) };
}
