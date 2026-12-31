// Every page as a function of the database, plus a small read-only HTTP server.
// The same buildPage() feeds the live preview (serve) and the static export.
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { join, normalize, extname } from 'node:path';
import { openDb } from './db.mjs';
import { siteConfig } from './site.mjs';
import { currentState, history, lastRun, listIncidents, incidentDetail, openOutages, listPaperClaims, paperClaimDetail, orgIndex, siteDetail } from './queries.mjs';
import { renderDashboard, renderIncident, renderIncidents, renderSources, renderNotFound, setContext, STATE, STATUS_LABEL } from './render.mjs';
import { renderReview, markRead, markUnread, setNote, reviewCounts } from './review.mjs';
import { renderClaims, renderClaimsEmbed, renderClaim, renderInstitutions, renderOrg, renderSite, renderAbout, renderFeed } from './render-more.mjs';

export const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

/** New and changed records, newest first, for the feed. */
function feedItems(db) {
  const records = [...listIncidents(db), ...listIncidents(db, 'context')].map((i) => ({
    kind: 'outage', path: `/incident/${i.slug}`, at: i.reviewed_at || i.updated_at,
    title: `${STATUS_LABEL[i.status] || 'Record'}: ${i.title}`,
    summary: i.kind === 'context' ? i.summary : `Stated reason: ${i.stated_reason || 'none stated'}. ${i.summary || ''}` }));
  const claims = listPaperClaims(db).map((c) => ({
    kind: 'fabrication-claim', path: `/claim/${c.slug}`, at: c.status_changed_at || c.reviewed_at || c.updated_at,
    title: `${STATE[c.status]?.label || 'Claim'}: ${c.title}`, summary: c.status === 'claimed' ? c.summary : `${c.status_basis || ''} ${c.summary || ''}` }));
  return [...records, ...claims].sort((x, y) => String(y.at || '').localeCompare(String(x.at || ''))).slice(0, 60);
}

/**
 * Render one path. `cache` is an optional plain object: the export passes one so that
 * the queries shared by hundreds of pages run once.
 */
export function buildPage(db, path, cache = null) {
  const memo = (key, fn) => { if (!cache) return fn(); if (!(key in cache)) cache[key] = fn(); return cache[key]; };
  const html = (body, status = 200) => ({ status, type: 'text/html; charset=utf-8', body });
  const json = (obj) => ({ status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify(obj, null, 2) });
  const run = memo('run', () => lastRun(db));
  const sites = () => memo('sites', () => currentState(db));
  const claims = () => memo('claims', () => listPaperClaims(db));
  const records = () => memo('records', () => [...listIncidents(db), ...listIncidents(db, 'context')]);
  setContext({ site: memo('site', siteConfig), run });

  if (path === '/' || path === '/embed') {
    const incidents = listIncidents(db).map((i) => incidentDetail(db, i.slug));
    return html(renderDashboard({ run, sites: sites(), hist: history(db, 30), incidents, claims: claims(), embed: path === '/embed' }));
  }
  if (path === '/incidents') return html(renderIncidents(records()));
  if (path.startsWith('/incident/')) {
    const inc = incidentDetail(db, decodeURIComponent(path.slice('/incident/'.length)));
    if (!inc) return html(renderNotFound(), 404);
    return html(renderIncident(inc, new Map(sites().map((t) => [t.id, t.state]))));
  }
  if (path === '/claims') return html(renderClaims(claims()));
  if (path === '/embed/claims') return html(renderClaimsEmbed(claims()));
  if (path.startsWith('/claim/')) {
    const c = paperClaimDetail(db, decodeURIComponent(path.slice('/claim/'.length)));
    return c ? html(renderClaim(c)) : html(renderNotFound(), 404);
  }
  if (path === '/institutions') return html(renderInstitutions(memo('orgs', () => orgIndex(db))));
  if (path.startsWith('/org/')) {
    const o = memo('orgs', () => orgIndex(db)).find((x) => x.slug === decodeURIComponent(path.slice('/org/'.length)));
    return o ? html(renderOrg(o)) : html(renderNotFound(), 404);
  }
  if (path.startsWith('/site/')) {
    const s = siteDetail(db, decodeURIComponent(path.slice('/site/'.length)));
    return s ? html(renderSite(s, memo('hist90', () => history(db, 90)))) : html(renderNotFound(), 404);
  }
  if (path === '/sources') {
    return html(renderSources(db.prepare(`SELECT s.*, i.slug AS incident_slug, i.title AS incident_title, i.kind AS incident_kind
      FROM sources s JOIN incidents i ON i.id = s.incident_id ORDER BY coalesce(s.published_at, s.retrieved_at) DESC`).all()));
  }
  if (path === '/about') {
    return html(renderAbout({ sites: sites(), claims: claims(), records: listIncidents(db).length,
      sources: db.prepare('SELECT count(*) AS n FROM sources').get().n,
      quotes: (({ quotes_checked: checked, quotes_found: found }) => ({ checked, found }))(reviewCounts()) }));
  }
  if (path === '/feed.xml') return { status: 200, type: 'application/atom+xml; charset=utf-8', body: renderFeed(feedItems(db)) };
  if (path === '/api/status.json') return json({ updated: 'once a day; see run.finished_at', run, sites: sites(), open_outages: openOutages(db) });
  if (path === '/api/incidents.json') return json(records().map((i) => incidentDetail(db, i.slug)));
  if (path === '/api/claims.json') return json(claims().map((c) => paperClaimDetail(db, c.slug)));
  if (path === '/healthz') return { status: 200, type: 'text/plain', body: 'ok\n' };
  if (path === '/404') return html(renderNotFound(), 200);
  return html(renderNotFound(), 404);
}

/** Every path the public site has, for the export and the sitemap. */
export function allPaths(db) {
  return ['/', '/incidents', '/claims', '/institutions', '/sources', '/about',
    ...[...listIncidents(db), ...listIncidents(db, 'context')].map((i) => `/incident/${i.slug}`),
    ...listPaperClaims(db).map((c) => `/claim/${c.slug}`),
    ...orgIndex(db).map((o) => `/org/${o.slug}`),
    ...currentState(db).map((t) => `/site/${t.slug}`),
    '/feed.xml', '/api/status.json', '/api/incidents.json', '/api/claims.json'];
}

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP };

// The reading list (src/review.mjs) is the one part of the preview that takes input:
// three small forms, accepted only from the page itself.
const REVIEW_HEADERS = { ...HEADERS, 'Content-Security-Policy': CSP.replace("form-action 'none'", "form-action 'self'"), 'X-Robots-Tag': 'noindex' };
const REVIEW_POSTS = {
  '/review/read': (f) => markRead([f.get('slug') || '']).unknown.length === 0,
  '/review/unread': (f) => markUnread(f.get('slug') || ''),
  '/review/note': (f) => setNote(f.get('slug') || '', f.get('note') || ''),
};

function reviewPost(req, res, pathname) {
  const origin = req.headers.origin, site = req.headers['sec-fetch-site'];
  let sameOrigin = !site || site === 'same-origin';
  if (origin) { try { sameOrigin &&= new URL(origin).host === req.headers.host; } catch { sameOrigin = false; } }
  if (!sameOrigin || !/^application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '')) { res.writeHead(403, { 'Content-Type': 'text/plain' }).end('refused\n'); return; }
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 16_384) req.destroy(); });
  req.on('end', () => {
    try {
      const form = new URLSearchParams(body);
      REVIEW_POSTS[pathname](form);
      res.writeHead(303, { Location: `/review#${encodeURIComponent(form.get('slug') || '')}`, ...REVIEW_HEADERS }).end();
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'Content-Type': 'text/plain' }).end('error\n');
    }
  });
}

export function serve({ host = '127.0.0.1', port = 8790 } = {}) {
  const db = openDb();
  const server = createServer((req, res) => {
    const { pathname: rawPath } = new URL(req.url, 'http://x');
    if (req.method === 'POST' && rawPath in REVIEW_POSTS) { reviewPost(req, res, rawPath); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
    try {
      const { pathname } = new URL(req.url, 'http://x');
      if (pathname === '/review' || pathname === '/review/') {
        setContext({ site: siteConfig(), run: lastRun(db) });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...REVIEW_HEADERS });
        res.end(req.method === 'HEAD' ? undefined : renderReview());
        return;
      }
      const page = buildPage(db, pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname);
      res.writeHead(page.status, { 'Content-Type': page.type, ...HEADERS });
      res.end(req.method === 'HEAD' ? undefined : page.body);
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'Content-Type': 'text/plain' }).end('error\n');
    }
  });
  server.listen(port, host, () => console.log(`watchmen dashboard on http://${host}:${port}/`));
  return server;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

/** Serve an exported folder the way a static host would, to look at exactly what will be published. */
export function serveStatic({ dir, host = '127.0.0.1', port = 8791 }) {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    let rel;
    try { rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ''); } catch { res.writeHead(400).end('bad request\n'); return; }
    const tries = [rel, join(rel, 'index.html'), `${rel}.html`];
    for (const t of tries) {
      const file = join(dir, t);
      if (!file.startsWith(dir)) break;
      try {
        if (!statSync(file).isFile()) continue;
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', ...HEADERS });
        return res.end(readFileSync(file));
      } catch { /* try the next spelling */ }
    }
    let body = 'not found\n';
    try { body = readFileSync(join(dir, '404.html')); } catch { /* plain text will do */ }
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', ...HEADERS }).end(body);
  });
  server.listen(port, host, () => console.log(`watchmen static preview of ${dir} on http://${host}:${port}/`));
  return server;
}
