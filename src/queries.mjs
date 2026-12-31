// Read-side queries shared by the command line and the dashboard.
import { reviewTodo } from './review.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';
import { LIVE } from './import.mjs';

export const SEVERITY = { down: 3, degraded: 2, gated: 1, up: 0 };

export const CATEGORY_LABELS = {
  'publisher': 'Publishers',
  'journal': 'Flagship journals',
  'preprint': 'Preprint servers',
  'archive-library': 'Archives and digital libraries',
  'institutional-repository': 'University repositories',
  'data-repository': 'Research data repositories',
  'citation-index': 'Citation indexes and search',
  'identifier': 'Identifiers and metadata',
  'integrity': 'Research integrity trackers',
  'reference': 'Reference sources that cite research',
};
export const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS);

/** The latest run that covered most of the registry (a spot check of a few sites does not count). */
export function lastRun(db) {
  const { n } = db.prepare('SELECT count(*) AS n FROM targets WHERE active = 1').get();
  return db.prepare('SELECT * FROM runs WHERE finished_at IS NOT NULL AND total >= ? ORDER BY id DESC LIMIT 1').get(Math.ceil(n / 2))
    || db.prepare('SELECT * FROM runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1').get() || null;
}

/** Every active target with its most recent check. */
export function currentState(db) {
  return db.prepare(`
    SELECT t.id, t.slug, t.name, t.org, t.category, t.homepage, t.host, t.probe_url, t.status_page, t.why, t.added_at,
           c.state, c.http, c.latency_ms, c.final_url, c.error, c.via, c.title AS page_title, c.note, c.checked_at, c.attempts
    FROM targets t
    LEFT JOIN checks c ON c.id = (SELECT id FROM checks WHERE target_id = t.id ORDER BY checked_at DESC, id DESC LIMIT 1)
    WHERE t.active = 1
    ORDER BY t.name COLLATE NOCASE`).all();
}

/** Per target, per UTC day, the worst state seen that day, for the last `days` days. */
export function history(db, days = 30) {
  const since = new Date(Date.now() - (days - 1) * 86400_000).toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT target_id, substr(checked_at, 1, 10) AS day, state, note, checked_at
    FROM checks WHERE checked_at >= ? ORDER BY checked_at`).all(since);
  const byTarget = new Map();
  for (const r of rows) {
    if (!byTarget.has(r.target_id)) byTarget.set(r.target_id, new Map());
    const m = byTarget.get(r.target_id);
    const cur = m.get(r.day);
    if (!cur || SEVERITY[r.state] >= SEVERITY[cur.state]) m.set(r.day, { state: r.state, note: r.note, n: (cur?.n || 0) + 1 });
    else cur.n++;
  }
  const dayList = Array.from({ length: days }, (_, i) => new Date(Date.now() - (days - 1 - i) * 86400_000).toISOString().slice(0, 10));
  // Uptime counts checks, not days, and leaves out checks where we saw nothing (gated).
  const tally = new Map();
  for (const r of rows) {
    const t = tally.get(r.target_id) || { up: 0, seen: 0 };
    if (r.state !== 'gated') { t.seen++; if (r.state === 'up') t.up++; }
    tally.set(r.target_id, t);
  }
  return { days: dayList, byTarget, uptime: (id) => { const t = tally.get(id); return t && t.seen ? t.up / t.seen : null; } };
}

function incidentsFor(db, targetId, liveOnly = true) {
  const rows = db.prepare(`SELECT i.slug, i.title, i.status, i.started_at, i.stated_reason, i.reason_basis, i.reviewed_at
    FROM incidents i JOIN incident_targets it ON it.incident_id = i.id WHERE it.target_id = ? AND i.kind = 'incident'`).all(targetId);
  // A closure or retirement ("not-an-outage") explains a site that does not answer, so it counts.
  return liveOnly ? rows.filter((r) => LIVE.includes(r.status) || r.status === 'not-an-outage') : rows;
}

export function openOutages(db) {
  const rows = db.prepare(`SELECT o.*, t.slug, t.name, t.org, t.category, t.homepage, t.host, t.status_page
    FROM outages o JOIN targets t ON t.id = o.target_id WHERE o.closed_at IS NULL AND t.active = 1
    ORDER BY o.opened_at, t.name`).all();
  return rows.map((o) => ({ ...o, incidents: incidentsFor(db, o.target_id) }));
}

export function listIncidents(db, kind = 'incident') {
  return db.prepare(`SELECT i.*,
      (SELECT count(*) FROM sources s WHERE s.incident_id = i.id) AS n_sources,
      (SELECT count(*) FROM claims c WHERE c.incident_id = i.id) AS n_claims
    FROM incidents i WHERE i.kind = ? ORDER BY coalesce(i.started_at, i.updated_at) DESC`).all(kind);
}

export function incidentDetail(db, slug) {
  const inc = db.prepare("SELECT * FROM incidents WHERE slug = ? AND kind != 'paper-claim'").get(slug);
  if (!inc) return null;
  return {
    ...inc,
    open_questions: JSON.parse(inc.open_questions || '[]'),
    hosts: JSON.parse(inc.hosts || '[]'),
    unaffected_hosts: JSON.parse(inc.unaffected_hosts || '[]'),
    timeline: db.prepare('SELECT * FROM timeline WHERE incident_id = ? ORDER BY at IS NULL, at, id').all(inc.id),
    sources: db.prepare('SELECT * FROM sources WHERE incident_id = ? ORDER BY id').all(inc.id),
    claims: db.prepare('SELECT * FROM claims WHERE incident_id = ? ORDER BY id').all(inc.id),
    targets: db.prepare(`SELECT t.id, t.slug, t.name, t.host, t.homepage FROM targets t JOIN incident_targets it ON it.target_id = t.id
      WHERE it.incident_id = ? ORDER BY t.name`).all(inc.id),
  };
}

// ---- Fabrication claims about papers -------------------------------------------------

const parseClaim = (r) => ({ ...r, ...JSON.parse(r.extra || '{}'), extra: undefined, open_questions: JSON.parse(r.open_questions || '[]') });
const moved = (c) => String(c.status_changed_at || c.claimed_at || '');

/** Every claim on record, the most recently moved first. */
export function listPaperClaims(db) {
  return db.prepare(`SELECT i.*, (SELECT count(*) FROM sources s WHERE s.incident_id = i.id) AS n_sources
    FROM incidents i WHERE i.kind = 'paper-claim'`).all().map(parseClaim).sort((x, y) => moved(y).localeCompare(moved(x)));
}

export function paperClaimDetail(db, slug) {
  const r = db.prepare("SELECT * FROM incidents WHERE slug = ? AND kind = 'paper-claim'").get(slug);
  if (!r) return null;
  return { ...parseClaim(r),
    timeline: db.prepare('SELECT * FROM timeline WHERE incident_id = ? ORDER BY at IS NULL, at, id').all(r.id),
    sources: db.prepare('SELECT * FROM sources WHERE incident_id = ? ORDER BY id').all(r.id) };
}

// ---- Institutions ---------------------------------------------------------------------

export const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** data/org-aliases.json maps the many ways a name is written to one ("Harvard Library" -> "Harvard University"). */
let aliasCache = { at: 0, map: {} };
function aliases() {
  if (Date.now() - aliasCache.at < 5000) return aliasCache.map;
  let map = {};
  try { map = JSON.parse(readFileSync(join(ROOT, 'data', 'org-aliases.json'), 'utf8')); } catch { /* no alias file: names stand as written */ }
  aliasCache = { at: Date.now(), map };
  return map;
}
/** The address of an organisation's page, whichever way its name was written. */
export const orgSlug = (name) => { const n = String(name || '').trim(); return slugify(aliases()[n] || n); };

/**
 * Everything on record about each organisation, whichever way it enters the data: as the
 * operator of a site we watch, the operator in an outage record, the home institution of a
 * paper's authors, or the publisher of a paper that a claim is about.
 */
export function orgIndex(db) {
  const alias = aliases();
  const orgs = new Map();
  const get = (name) => {
    const canon = alias[String(name).trim()] || String(name).trim();
    const slug = slugify(canon);
    if (!slug) return null;
    if (!orgs.has(slug)) orgs.set(slug, { slug, name: canon, sites: [], outages: [], claimsAbout: [], claimsPublished: [] });
    return orgs.get(slug);
  };
  for (const t of currentState(db)) if (t.org) get(t.org)?.sites.push(t);
  for (const i of listIncidents(db)) if (i.operator) get(i.operator)?.outages.push(i);
  for (const c of listPaperClaims(db)) {
    const inst = new Set((c.institutions || []).map((n) => get(n)).filter(Boolean));
    for (const o of inst) o.claimsAbout.push(c);
    const pubs = new Set([c.paper?.publisher, ...(c.publishers || [])].filter(Boolean).map((n) => get(n)).filter(Boolean));
    for (const o of pubs) o.claimsPublished.push(c);
  }
  return [...orgs.values()].sort((x, y) => x.name.localeCompare(y.name));
}

/** One site: where it stands, its recent checks, every stretch it was in trouble, and the records that cover it. */
export function siteDetail(db, slug) {
  const t = currentState(db).find((x) => x.slug === slug);
  if (!t) return null;
  return { ...t,
    outages: db.prepare('SELECT * FROM outages WHERE target_id = ? ORDER BY opened_at DESC LIMIT 40').all(t.id),
    incidents: incidentsFor(db, t.id, false),
    checks: db.prepare(`SELECT checked_at, state, http, latency_ms, via, note, error FROM checks
      WHERE target_id = ? ORDER BY checked_at DESC, id DESC LIMIT 10`).all(t.id) };
}

/** What the daily research pass has to look at. */
export function todo(db, staleHours = 20) {
  const outages = openOutages(db);
  const unexplained = outages.filter((o) => !o.incidents.length)
    .map((o) => ({ target: o.slug, name: o.name, org: o.org, host: o.host, homepage: o.homepage, status_page: o.status_page,
      state: o.worst_state, since: o.opened_at, failed_checks: o.failed_checks, page_said: o.last_note }));
  const cutoff = new Date(Date.now() - staleHours * 3600_000).toISOString();
  const state = new Map(currentState(db).map((t) => [t.id, t.state]));
  const stale = [], recovered = [];
  for (const inc of db.prepare("SELECT * FROM incidents WHERE kind = 'incident'").all()) {
    if (!LIVE.includes(inc.status)) continue;
    const ids = db.prepare('SELECT target_id FROM incident_targets WHERE incident_id = ?').all(inc.id).map((r) => r.target_id);
    const states = ids.map((id) => state.get(id)).filter(Boolean);
    const brief = { incident: inc.slug, file: `data/incidents/${inc.file}`, title: inc.title, status: inc.status,
      reviewed_at: inc.reviewed_at, targets: ids.length, still_in_trouble: states.filter((s) => s === 'down' || s === 'degraded').length };
    // "Recovered" needs something to have recovered from: a record whose sites were
    // never seen in trouble (a sign-up freeze, a slow search) is reviewed like any other.
    const hadOutage = ids.some((id) => db.prepare('SELECT 1 FROM outages WHERE target_id = ? LIMIT 1').get(id));
    if (hadOutage && states.length && states.every((s) => s === 'up')) recovered.push(brief);
    else if (!inc.reviewed_at || inc.reviewed_at < cutoff) stale.push(brief);
  }
  // Open claims get a fresh look once a week: has a journal acted, has anyone replied, has a body ruled?
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
  const claims_due = listPaperClaims(db).filter((c) => ['claimed', 'acknowledged', 'likely'].includes(c.status) && (!c.reviewed_at || c.reviewed_at < weekAgo))
    .sort((x, y) => String(x.reviewed_at || '').localeCompare(String(y.reviewed_at || '')))
    .map((c) => ({ claim: c.slug, file: `data/paper-claims/${c.file}`, title: c.title, status: c.status, reviewed_at: c.reviewed_at }));
  return { unexplained, stale, recovered, claims_due, ...reviewTodo() };
}
