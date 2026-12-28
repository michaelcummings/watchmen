// Load the JSON files that are the source of truth into the database:
//   data/seed/*.json          the sites we watch
//   data/incidents/*.json     what is known about why a site is in trouble, with sources
//   data/paper-claims/*.json  public claims that evidence in a paper was fabricated, and where each stands
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { ROOT, now, hostOf, bareHost } from './db.mjs';

const j = (v) => (v == null ? null : JSON.stringify(v));
const s = (v) => (v == null || v === '' ? null : String(v));

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function importTargets(db, dir = join(ROOT, 'data', 'seed')) {
  const upsert = db.prepare(`INSERT INTO targets(slug, name, org, category, homepage, host, probe_url, expect, alt_probe_url, alt_expect, status_page, why, seed_file, active, added_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(slug) DO UPDATE SET name=excluded.name, org=excluded.org, category=excluded.category, homepage=excluded.homepage,
      host=excluded.host, probe_url=excluded.probe_url, expect=excluded.expect, alt_probe_url=excluded.alt_probe_url,
      alt_expect=excluded.alt_expect, status_page=excluded.status_page, why=excluded.why, seed_file=excluded.seed_file, active=1`);
  const seen = new Map();
  const problems = [];
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    let rows;
    try { rows = readJson(join(dir, f)); } catch (e) { problems.push(`${f}: ${e.message}`); continue; }
    for (const t of rows) {
      if (!t.slug || !t.name || !t.probe_url || !t.homepage || !t.category) { problems.push(`${f}: incomplete entry ${t.slug || t.name}`); continue; }
      // The same service can turn up in two registries; the first file to name it keeps it.
      const key = `${bareHost(hostOf(t.probe_url))}${new URL(t.probe_url).pathname.replace(/\/$/, '')}${new URL(t.probe_url).search}`;
      if (seen.has(t.slug) || seen.get(`url:${key}`)) { problems.push(`${f}: skipped duplicate ${t.slug} (${seen.get(t.slug) || seen.get(`url:${key}`)})`); continue; }
      seen.set(t.slug, f); seen.set(`url:${key}`, `${t.slug} in ${f}`);
      upsert.run(t.slug, t.name, s(t.org), t.category, t.homepage, hostOf(t.homepage), t.probe_url, s(t.expect),
        s(t.alt_probe_url), s(t.alt_expect), s(t.status_page), s(t.why), f, now());
      n++;
    }
  }
  // A target dropped from the seed files stops being checked but keeps its history.
  const slugs = [...seen.keys()].filter((k) => !k.startsWith('url:'));
  if (slugs.length) {
    const all = db.prepare('SELECT slug FROM targets WHERE active = 1').all();
    const off = db.prepare('UPDATE targets SET active = 0 WHERE slug = ?');
    for (const { slug } of all) if (!slugs.includes(slug)) off.run(slug);
  }
  return { targets: n, problems };
}

function upsertIncident(db, rec, file, kind = 'incident', extra = null) {
  const reviewed = s(rec.reviewed_at) || statSync(file).mtime.toISOString();
  db.prepare(`INSERT INTO incidents(slug, kind, title, operator, status, started_at, ended_at, stated_reason, stated_reason_quote,
      stated_reason_source, reason_basis, summary, content_availability, open_questions, hosts, unaffected_hosts, file, reviewed_at, updated_at, extra)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET kind=excluded.kind, title=excluded.title, operator=excluded.operator, status=excluded.status,
      started_at=excluded.started_at, ended_at=excluded.ended_at, stated_reason=excluded.stated_reason,
      stated_reason_quote=excluded.stated_reason_quote, stated_reason_source=excluded.stated_reason_source,
      reason_basis=excluded.reason_basis, summary=excluded.summary, content_availability=excluded.content_availability,
      open_questions=excluded.open_questions, hosts=excluded.hosts, unaffected_hosts=excluded.unaffected_hosts,
      file=excluded.file, reviewed_at=excluded.reviewed_at, updated_at=excluded.updated_at, extra=excluded.extra`)
    .run(rec.slug, kind, rec.title || rec.slug, s(rec.operator), s(rec.status), s(rec.started_at), s(rec.ended_at),
      s(rec.stated_reason), s(rec.stated_reason_quote), s(rec.stated_reason_source), s(rec.reason_basis), s(rec.summary),
      s(rec.content_availability), j(rec.open_questions || []), j(rec.hosts || []), j(rec.unaffected_hosts || []),
      basename(file), reviewed, now(), j(extra));
  const { id } = db.prepare('SELECT id FROM incidents WHERE slug = ?').get(rec.slug);
  for (const t of ['timeline', 'sources', 'claims']) db.prepare(`DELETE FROM ${t} WHERE incident_id = ?`).run(id);
  const tl = db.prepare('INSERT INTO timeline(incident_id, at, event, source_url, kind, actors) VALUES (?, ?, ?, ?, ?, ?)');
  for (const e of rec.timeline || rec.events || []) {
    if (e?.event) tl.run(id, s(e.at), e.event, s(e.source), s(e.kind), e.actors ? j(e.actors) : null);
  }
  const src = db.prepare('INSERT INTO sources(incident_id, url, title, publisher, kind, published_at, retrieved_at, quote, relevance) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const x of rec.sources || []) {
    if (x?.url) src.run(id, x.url, s(x.title), s(x.publisher), s(x.kind), s(x.published_at), s(x.retrieved_at), s(x.quote), s(x.relevance));
  }
  const cl = db.prepare('INSERT INTO claims(incident_id, claim, made_by, url, made_at, reach, evidence_offered, corroboration) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const c of rec.claims || []) {
    if (c?.claim) cl.run(id, c.claim, s(c.made_by), s(c.url), s(c.made_at), s(c.reach), s(c.evidence_offered), s(c.corroboration));
  }
  return id;
}

export function importIncidents(db, dir = join(ROOT, 'data', 'incidents')) {
  const problems = [];
  const slugs = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const file = join(dir, f);
    let data;
    try { data = readJson(file); } catch (e) { problems.push(`${f}: ${e.message}`); continue; }
    db.exec('BEGIN');
    try {
      if (Array.isArray(data)) {
        for (const rec of data) if (rec?.slug) { upsertIncident(db, rec, file); slugs.push(rec.slug); }
      } else if (data.slug) {
        upsertIncident(db, data, file); slugs.push(data.slug);
      } else if (data.events || data.claims) {
        // A context file: dated background events and claims, not an outage of one operator.
        const slug = f.replace(/\.json$/, '');
        upsertIncident(db, { ...data, slug, title: data.title || 'Background: ' + slug.replace(/-/g, ' '), status: 'context' }, file, 'context');
        slugs.push(slug);
      } else problems.push(`${f}: not an incident record`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); problems.push(`${f}: ${e.message}`); }
  }
  // A record whose file is gone is removed; the files are the source of truth.
  if (!problems.length) {
    for (const { slug } of db.prepare("SELECT slug FROM incidents WHERE kind IN ('incident', 'context')").all()) {
      if (!slugs.includes(slug)) db.prepare('DELETE FROM incidents WHERE slug = ?').run(slug);
    }
  }
  relinkIncidents(db);
  return { incidents: slugs.length, problems };
}

export const CLAIM_STATUSES = ['claimed', 'acknowledged', 'likely', 'proven', 'disproven'];
const PAPER_STATUSES = ['published', 'corrected', 'expression-of-concern', 'retracted', 'withdrawn', 'mixed', 'unknown'];
const isUrl = (u) => /^https?:\/\/\S+$/i.test(String(u || ''));
/** The fields only a paper claim has; they travel in incidents.extra. */
const CLAIM_FIELDS = ['scope', 'paper', 'papers_count', 'papers_list_url', 'institutions', 'publishers', 'field', 'claim', 'claim_quote',
  'claimed_by', 'claimed_at', 'claim_url', 'method', 'ai_assisted', 'evidence_offered', 'status_basis', 'status_basis_quote',
  'status_basis_source', 'status_changed_at', 'status_limits', 'paper_status', 'response', 'response_quote', 'response_source'];

/** Why a paper-claim record cannot be loaded, or [] when it can. These are the publishing rules, enforced. */
export function checkPaperClaim(rec) {
  const why = [];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(rec.slug || '')) why.push('slug must be lowercase letters, digits and hyphens');
  if (!rec.title) why.push('no title');
  if (!['paper', 'set'].includes(rec.scope)) why.push('scope must be "paper" or "set"');
  if (rec.scope === 'paper' && !rec.paper?.title) why.push('a single-paper record needs paper.title');
  if (rec.scope === 'set' && !(Number(rec.papers_count) > 0) && !isUrl(rec.papers_list_url)) why.push('a set needs papers_count or papers_list_url');
  if (!rec.claim) why.push('no claim text');
  if (!rec.claimed_by) why.push('claimed_by is empty: a claim needs someone who made it');
  if (!isUrl(rec.claim_url)) why.push('claim_url must be the URL where the claim was made');
  if (!CLAIM_STATUSES.includes(rec.status)) why.push(`status must be one of ${CLAIM_STATUSES.join(', ')}`);
  else if (rec.status !== 'claimed') {
    // Nothing moves past "claimed" on our say-so: it takes someone else's statement, quoted and linked.
    if (!rec.status_basis) why.push(`status "${rec.status}" needs status_basis`);
    if (!rec.status_basis_quote) why.push(`status "${rec.status}" needs status_basis_quote, verbatim`);
    if (!isUrl(rec.status_basis_source)) why.push(`status "${rec.status}" needs status_basis_source, a URL`);
  }
  if (rec.paper_status && !PAPER_STATUSES.includes(rec.paper_status)) why.push(`paper_status must be one of ${PAPER_STATUSES.join(', ')}`);
  if (!(rec.sources || []).some((x) => isUrl(x?.url))) why.push('no sources');
  return why;
}

export function importPaperClaims(db, dir = join(ROOT, 'data', 'paper-claims')) {
  const problems = [];
  const slugs = [];
  let unreadable = false;
  let files = [];
  // A file whose name starts with "_" is kept for reference and not loaded (records judged out of scope).
  try { files = readdirSync(dir).filter((x) => x.endsWith('.json') && !x.startsWith('_')).sort(); } catch { /* no folder yet: no claims */ }
  for (const f of files) {
    const file = join(dir, f);
    let data;
    try { data = readJson(file); } catch (e) { problems.push(`${f}: ${e.message}`); unreadable = true; continue; }
    for (const rec of Array.isArray(data) ? data : [data]) {
      const why = checkPaperClaim(rec || {});
      const other = rec?.slug && db.prepare("SELECT kind FROM incidents WHERE slug = ? AND kind != 'paper-claim'").get(rec.slug);
      if (other) why.push('slug is already used by an outage record');
      if (slugs.includes(rec?.slug)) why.push('slug is used twice');
      if (why.length) { problems.push(`${f}: refused ${rec?.slug || '(no slug)'}: ${why.join('; ')}`); continue; }
      const extra = Object.fromEntries(CLAIM_FIELDS.map((k) => [k, rec[k] ?? null]));
      db.exec('BEGIN');
      try {
        upsertIncident(db, { slug: rec.slug, title: rec.title, status: rec.status, started_at: rec.claimed_at, summary: rec.summary,
          open_questions: rec.open_questions, timeline: rec.timeline, sources: rec.sources, reviewed_at: rec.reviewed_at }, file, 'paper-claim', extra);
        db.exec('COMMIT');
        slugs.push(rec.slug);
      } catch (e) { db.exec('ROLLBACK'); problems.push(`${f}: ${rec.slug}: ${e.message}`); }
    }
  }
  // A refused record is not shown, even if an earlier version of it was loaded. A file
  // that could not be read at all leaves what we had in place.
  if (!unreadable) {
    for (const { slug } of db.prepare("SELECT slug FROM incidents WHERE kind = 'paper-claim'").all()) {
      if (!slugs.includes(slug)) db.prepare('DELETE FROM incidents WHERE slug = ?').run(slug);
    }
  }
  return { claims: slugs.length, problems };
}

export const LIVE = ['ongoing', 'partial', 'unverified'];

/**
 * Tie incident records to the targets they cover: by hostname (a listed host, or a
 * subdomain of one), by explicit target_slugs in the file, and, while an incident is
 * live, any target of the same operator that is itself in trouble.
 */
export function relinkIncidents(db) {
  // Where a target's latest check ended up counts too: a journal that redirects to
  // an affected platform is affected.
  const targets = db.prepare(`SELECT t.id, t.slug, t.host, t.org, t.probe_url,
    (SELECT final_url FROM checks WHERE target_id = t.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS final_url FROM targets t`).all();
  const link = db.prepare('INSERT OR IGNORE INTO incident_targets(incident_id, target_id) VALUES (?, ?)');
  const inTrouble = new Set(db.prepare('SELECT target_id FROM outages WHERE closed_at IS NULL').all().map((r) => r.target_id));
  for (const inc of db.prepare("SELECT id, slug, operator, status, hosts, unaffected_hosts, file FROM incidents WHERE kind = 'incident'").all()) {
    const hosts = JSON.parse(inc.hosts || '[]').map(bareHost).filter(Boolean);
    const spared = JSON.parse(inc.unaffected_hosts || '[]').map(bareHost);
    let explicit = [];
    try {
      const raw = readJson(join(ROOT, 'data', 'incidents', inc.file));
      const rec = Array.isArray(raw) ? raw.find((r) => r.slug === inc.slug) : raw;
      explicit = rec?.target_slugs || [];
    } catch { /* file unreadable: host matching still applies */ }
    db.prepare('DELETE FROM incident_targets WHERE incident_id = ?').run(inc.id);
    for (const t of targets) {
      const own = [bareHost(t.host), bareHost(hostOf(t.probe_url))];
      const th = [...own, ...(inTrouble.has(t.id) && t.final_url ? [bareHost(hostOf(t.final_url))] : [])];
      const byHost = th.some((h) => hosts.some((x) => h === x || h.endsWith(`.${x}`)));
      const isSpared = own.some((h) => spared.includes(h));
      const byOrg = LIVE.includes(inc.status) && inc.operator && t.org
        && t.org.toLowerCase() === inc.operator.toLowerCase() && inTrouble.has(t.id);
      if (explicit.includes(t.slug) || (byHost && !isSpared) || (byOrg && !isSpared)) link.run(inc.id, t.id);
    }
  }
}
