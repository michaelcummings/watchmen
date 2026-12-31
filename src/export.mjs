// Write the whole public site as static files. The site changes once a day, so it does
// not need a server: any static host can carry it, and nothing on this machine has to
// be reachable from the internet.
import { mkdirSync, writeFileSync, existsSync, rmSync, renameSync, readdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { buildPage, allPaths, CSP } from './web.mjs';
import { siteConfig } from './site.mjs';

const MARKER = '.watchmen-site';

/** Where a path lives on disk: /claims -> claims/index.html, so hosts serve clean addresses. */
function fileFor(path) {
  if (path === '/') return 'index.html';
  if (/\.[a-z]+$/.test(path)) return path.slice(1);
  return `${path.slice(1)}/index.html`;
}

/**
 * Things that must never reach a public page: this machine's name, its home folder,
 * and private or tailnet addresses. A site that echoes our address back in an error
 * page is the usual way one slips in.
 */
export function leaks(text) {
  const found = [];
  const host = hostname();
  if (host && new RegExp(`\\b${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) found.push(`this machine's name (${host})`);
  if (/\/home\/[a-z][\w.-]*\//.test(text)) found.push('a home-folder path');
  // Not part of a longer dotted number or a path, so a DOI such as 10.1.1.123.4567 does not count.
  const priv = /(?<![\w./-])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\w-]|\.\d)/.exec(text);
  if (priv) found.push(`a private network address (${priv[0]})`);
  return found;
}

export function exportSite(db, outDir, { url = null } = {}) {
  const site = { ...siteConfig(), ...(url ? { url } : {}) };
  const base = (site.url || '').replace(/\/$/, '');
  // Only ever replace a folder this command made.
  if (existsSync(outDir) && readdirSync(outDir).length && !existsSync(join(outDir, MARKER))) {
    throw new Error(`${outDir} exists and was not made by "watchmen export"; refusing to replace it`);
  }
  const tmp = `${outDir}.building`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });

  const cache = url ? { site } : {};
  const paths = allPaths(db);
  const problems = [];
  let bytes = 0;
  const put = (rel, body) => {
    const file = join(tmp, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
    bytes += Buffer.byteLength(body);
  };
  for (const path of paths) {
    const page = buildPage(db, path, cache);
    if (page.status !== 200) { problems.push(`${path}: status ${page.status}`); continue; }
    for (const l of leaks(page.body)) problems.push(`${path}: contains ${l}`);
    put(fileFor(path), page.body);
  }
  put('404.html', buildPage(db, '/404', cache).body);
  const run = cache.run;
  put('robots.txt', `User-agent: *\nAllow: /\n${base ? `Sitemap: ${base}/sitemap.xml\n` : ''}`);
  if (base) {
    const day = (run?.finished_at || new Date().toISOString()).slice(0, 10);
    put('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
      paths.filter((p) => !/\.[a-z]+$/.test(p)).map((p) => `<url><loc>${base}${p === '/' ? '/' : p}</loc><lastmod>${day}</lastmod></url>`).join('\n')}\n</urlset>\n`);
  }
  // Read by Cloudflare (Workers static assets, Pages) and Netlify; harmless elsewhere.
  put('_headers', `/*\n  Content-Security-Policy: ${CSP}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Cache-Control: public, max-age=600\n/api/*\n  Access-Control-Allow-Origin: *\n/feed.xml\n  Content-Type: application/atom+xml; charset=utf-8\n`);
  put('build.json', JSON.stringify({ built_at: new Date().toISOString(), last_check: run?.finished_at || null, pages: paths.length }, null, 2));
  put(MARKER, 'Made by "watchmen export". Safe to delete; it is rebuilt after every check.\n');
  // Files the host should not serve.
  put('.assetsignore', `${MARKER}\n`);

  if (problems.length) {
    // Leave the last good copy in place and keep the failed build for inspection.
    return { ok: false, out: outDir, kept: tmp, pages: paths.length, bytes, problems };
  }
  rmSync(outDir, { recursive: true, force: true });
  renameSync(tmp, outDir);
  const todo = [];
  if (!site.url) todo.push('data/site.json has no "url": the sitemap was left out and feed links are relative');
  if (!site.contact) todo.push('data/site.json has no "contact": the About page has no address for corrections');
  return { ok: true, out: outDir, pages: paths.length, bytes, last_check: run?.finished_at || null, todo };
}

/** What the last export wrote, for `watchmen status`. */
export function lastBuild(outDir) {
  try { return JSON.parse(readFileSync(join(outDir, 'build.json'), 'utf8')); } catch { return null; }
}
