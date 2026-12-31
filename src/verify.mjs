// For each fabrication claim above "claimed": fetch the page its status rests on and
// check that the quoted words are really there. This is a mechanical check, not a
// reading: it confirms the quote exists at the source, not that the status is right.
// A page that will not load (a bot challenge, a paywall) is "not checked", never "wrong".
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './db.mjs';
import { readState, writeState, PUBLIC_FILE } from './drafts.mjs';

const DIR = join(ROOT, 'data', 'paper-claims');
export const CHECKS_FILE = PUBLIC_FILE.checks;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const ENT = { nbsp: ' ', amp: '&', quot: '"', apos: "'", ldquo: '"', rdquo: '"', lsquo: "'", rsquo: "'", ndash: '-', mdash: '-', hellip: '...' };
// Letters and digits of any script, lower-cased, everything else a single space.
const norm = (s) => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
  .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Ties a result to the exact quote and address it was made for. */
export const basisKey = (r) => createHash('sha256').update(`${r.status_basis_source}\n${r.status_basis_quote}`).digest('hex').slice(0, 16);

function fetchText(url, file) {
  let code = '';
  try {
    code = execFileSync('curl', ['-sS', '-L', '--max-redirs', '8', '-m', '40', '--compressed', '-A', UA, '-o', file, '-w', '%{http_code} %{content_type}', url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) { return { code: `no answer (curl ${e.status})`, text: '' }; }
  if (!/^2/.test(code)) return { code, text: '' };
  try {
    const head = readFileSync(file).subarray(0, 5).toString('latin1');
    const text = head.startsWith('%PDF')
      ? execFileSync('pdftotext', ['-q', file, '-'], { encoding: 'utf8', maxBuffer: 64e6 })
      : readFileSync(file, 'utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
    return { code, text };
  } catch (e) { return { code: `${code} (unreadable)`, text: '' }; }
}

/** The same text at another address, for a page that refuses a plain fetch or shows only its opening. */
function otherCopies(url) {
  const out = [];
  // eLife refuses plain fetches of its article pages and serves the same text from its public API.
  const elife = /^https?:\/\/(?:www\.)?elifesciences\.org\/articles\/(\d+)/.exec(url);
  if (elife) out.push({ via: "the journal's own API", url: `https://api.elifesciences.org/articles/${elife[1]}` });
  try {
    const found = JSON.parse(execFileSync('curl', ['-sS', '-m', '30', '-G', 'https://archive.org/wayback/available', '--data-urlencode', `url=${url}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    const ts = found?.archived_snapshots?.closest?.timestamp;
    if (ts) out.push({ via: `the Internet Archive copy of ${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`, url: `https://web.archive.org/web/${ts}id_/${url}` });
  } catch { /* no archive answer: nothing to add */ }
  return out;
}

/** The whole quote, or failing that a long unbroken run of its words. */
function match(text, quote) {
  const t = norm(text), q = norm(quote);
  if (!q) return { ok: false, how: 'the record has no quote' };
  if (t.includes(q)) return { ok: true, how: 'the whole quote is on the page' };
  // Scripts written without spaces, and quotes a page breaks across tags.
  if (q.length >= 12 && t.replaceAll(' ', '').includes(q.replaceAll(' ', ''))) return { ok: true, how: 'the whole quote is on the page' };
  const words = q.split(' ');
  let best = 0;
  for (let i = 0; i < words.length; i++) {
    for (let j = words.length; j > i + best; j--) {
      if (t.includes(words.slice(i, j).join(' '))) { best = j - i; break; }
    }
  }
  const ok = best / words.length >= 0.6 && best >= 6;
  return { ok, how: `${ok ? 'most of the quote is on the page' : 'the quote was not found'} (longest run ${best} of ${words.length} words)` };
}

/** Look for the quote at its address, then at other copies of the same page. */
function checkQuote(url, quote, file) {
  const first = fetchText(url, file);
  let res = { fetched: Boolean(first.text), http: first.code.trim(), via: 'the page itself', ...(first.text ? match(first.text, quote) : { ok: false, how: 'the page could not be read' }) };
  if (res.ok) return res;
  for (const copy of otherCopies(url)) {
    const got = fetchText(copy.url, file);
    if (!got.text) continue;
    const m = match(got.text, quote);
    if (m.ok) return { fetched: true, http: res.http, via: copy.via, read_at: copy.url, ...m, how: `${m.how.replace('on the page', `in ${copy.via}`)}` };
    if (!res.fetched) res = { fetched: true, http: res.http, via: copy.via, read_at: copy.url, ...m };
  }
  if (res.fetched && !res.ok) res.how += '. The page may show only its opening without a login; a person should open it';
  return res;
}

/** Results for public records and for drafts together; drafts' results are never in the committed file. */
export const readChecks = () => readState('checks');

/** Every record with a status basis, from the loaded files and (optionally) the drafts. */
export function recordsWithBasis({ drafts = true } = {}) {
  const out = [];
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json'))) {
    if (f.startsWith('_') && !(drafts && f === '_drafts.json')) continue;
    let data;
    try { data = JSON.parse(readFileSync(join(DIR, f), 'utf8')); } catch { continue; }
    for (const r of [].concat(data)) {
      if (r && r.slug && r.status && r.status !== 'claimed' && r.status_basis_source) out.push({ ...r, _file: f });
    }
  }
  return out;
}

/**
 * Check records and save the results. By default only records never checked, or whose
 * quote or address changed since; `all` rechecks everything; `only` is a list of slugs.
 */
export function verifyClaims({ all = false, only = null, log = () => {} } = {}) {
  const checks = readChecks();
  const work = mkdtempSync(join(tmpdir(), 'watchmen-verify-'));
  const rows = [];
  try {
    for (const r of recordsWithBasis()) {
      if (only && !only.includes(r.slug)) continue;
      const key = basisKey(r);
      if (!all && !only && checks[r.slug]?.key === key && checks[r.slug].fetched) continue;
      const got = checkQuote(r.status_basis_source, r.status_basis_quote, join(work, 'page'));
      const row = { key, checked_at: new Date().toISOString(), fetched: got.fetched, ok: got.ok, how: got.how, http: got.http, via: got.via, source: r.status_basis_source };
      if (got.read_at) row.read_at = got.read_at;
      // A page that would not load does not wipe an earlier success for the same quote.
      if (!row.fetched && checks[r.slug]?.key === key && checks[r.slug].ok) row.kept = checks[r.slug];
      checks[r.slug] = row.kept ? { ...row.kept, retry_failed_at: row.checked_at, retry_http: row.http } : row;
      rows.push({ slug: r.slug, status: r.status, ...row });
      log(`${row.ok ? 'found    ' : row.fetched ? 'NOT FOUND' : 'unread   '} ${r.status.padEnd(12)} ${r.slug.padEnd(50)} ${row.http.slice(0, 30).padEnd(30)} ${row.how}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  // Drop results for records that no longer exist.
  const live = new Set(recordsWithBasis().map((r) => r.slug));
  for (const slug of Object.keys(checks)) if (!live.has(slug)) delete checks[slug];
  writeState('checks', checks);
  return rows;
}
