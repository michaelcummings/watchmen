// One observation of one URL, and the rules that turn it into a state.
//
// The HTTP probe shells out to curl (HTTP/2, cookies, compression, the same client
// the registry was verified with). When a bot challenge answers instead of the
// site, browser.mjs loads the page in headless Chromium, which runs the challenge
// the way any browser does. Nothing here solves captchas or fakes a fingerprint:
// a challenge that still blocks is reported as "gated", which means "not seen".
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const UA = process.env.WATCHMEN_UA ||
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT_S = 25;
const MAX_BODY = 700_000;

const CURL_ERRORS = {
  6: 'dns', 7: 'refused', 28: 'timeout', 35: 'tls', 47: 'redirect-loop', 51: 'tls',
  52: 'empty-reply', 56: 'reset', 58: 'tls', 60: 'tls', 92: 'http2-error',
};

function run(cmd, args, opts) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 4 << 20, ...opts }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }));
  });
}

/** GET a URL. Never throws; network failures come back as { ok:false, error }. */
export async function httpGet(url, { ua = UA } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'watchmen-'));
  const bodyFile = join(dir, 'body'), headFile = join(dir, 'head'), jar = join(dir, 'jar');
  const args = [
    '-sS', '-L', '--max-redirs', '8', '-m', String(TIMEOUT_S), '--compressed',
    '-c', jar, '-b', jar, '-D', headFile, '-o', bodyFile,
    '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
    '-H', 'Accept-Language: en-US,en;q=0.9',
    '-w', '%{json}',
  ];
  if (ua) args.push('-A', ua);
  args.push(url);
  try {
    const r = await run('curl', args, { timeout: (TIMEOUT_S + 10) * 1000 });
    let meta = {};
    try { meta = JSON.parse(r.stdout); } catch { /* curl died before writing */ }
    const ms = Math.round((meta.time_total || 0) * 1000);
    const finalUrl = meta.url_effective || url;
    const status = Number(meta.http_code) || 0;
    if (r.code !== 0 && !status) {
      return { ok: false, error: CURL_ERRORS[r.code] || `curl-${r.code}`,
        detail: (r.stderr || '').trim().replace(/^curl: \(\d+\)\s*/, '').slice(0, 200), finalUrl, ms };
    }
    // The header dump holds one block per hop; the last block is the final answer.
    const head = await readFile(headFile, 'utf8').catch(() => '');
    const blocks = head.split(/\r?\n\r?\n/).filter((b) => /^HTTP\//.test(b.trim()));
    const headers = {};
    for (const line of (blocks.at(-1) || '').split(/\r?\n/).slice(1)) {
      const i = line.indexOf(':');
      if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    let body = '';
    const fh = await open(bodyFile, 'r').catch(() => null);
    if (fh) {
      const buf = Buffer.alloc(MAX_BODY);
      const { bytesRead } = await fh.read(buf, 0, MAX_BODY, 0);
      body = buf.subarray(0, bytesRead).toString('utf8');
      await fh.close();
    }
    // A timeout mid-body (exit 28) with a status line still tells us the server answered.
    return { ok: true, status, headers, body, finalUrl, ms, redirects: meta.num_redirects || 0,
      truncated: r.code === 28 };
  } finally {
    rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function visibleText(html) {
  return String(html || '')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/\s+/g, ' ').trim();
}

export function titleOf(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html || '');
  return m ? visibleText(m[1]).slice(0, 160) : '';
}

const GATE_PATTERNS = [
  [/Just a moment\.\.\.|Enable JavaScript and cookies to continue|Checking your browser before accessing|Attention Required! \| Cloudflare|Sorry, you have been blocked|challenges\.cloudflare\.com|cf-chl-|Verifying you are human/i, 'Cloudflare challenge'],
  [/errors\.edgesuite\.net|<title>\s*Access Denied\s*<\/title>/i, 'Akamai access-denied page'],
  [/Pardon Our Interruption|_Incapsula_Resource|Incapsula incident|Request unsuccessful\. Incapsula/i, 'Imperva challenge'],
  [/px-captcha|PerimeterX|Press (&amp;|&) Hold/i, 'PerimeterX challenge'],
  [/captcha-delivery\.com|DataDome/i, 'DataDome challenge'],
  [/Radware Bot Manager|validate\.perfdrive\.com/i, 'Radware challenge'],
  [/unusual traffic from your computer network|\/sorry\/index/i, 'Google unusual-traffic page'],
  [/awswaf|aws-waf-token|AwsWafIntegration/i, 'AWS WAF challenge'],
  [/Making sure you(&#39;|&#x27;|')re not a bot|anubis/i, 'Anubis proof-of-work check'],
  [/Vercel Security Checkpoint/i, 'Vercel security checkpoint'],
  // Soft: plain wording rather than a vendor marker. For a page loaded in a browser
  // these are matched against the rendered text only (see gateSignature).
  [/not a robot|not a bot|Are you a (robot|human)|verify (that )?you are (a )?human|complete the security check|security check to access|security verification|bot detection|automated access|captcha|unusual traffic|Client Challenge|Enter the characters seen|JavaScript is (disabled|required)|Please enable JavaScript|Please wait while your request is being verified|Please wait\.\.\./i, 'bot check', 'soft'],
];

const MAINTENANCE = /(scheduled|planned|undergoing|under|down for|offline for|unavailable due to) (essential |system |site |routine )?maintenance|temporarily (unavailable|offline|down|closed)|currently (unavailable|offline|down)|service (is )?(temporarily )?unavailable|(will|should) be back (soon|shortly|online)|we('|’)ll be (right )?back|be right back|site is (offline|down)|(systems?|platforms?|services?) (are|is|remain|remains) (offline|down|unavailable)|backend is unhealthy|no server is available|has (closed|shut) down|experiencing (technical|some|network|an) [a-z ]{0,30}(difficult|issue|problem|attack|outage)/i;

const OFFLINE = /(currently|temporarily|is|are|remain|remains) (unavailable|offline|down|closed)|has (closed|shut) down|backend is unhealthy|no server is available/i;

function gateSignature(r, text) {
  const h = r.headers || {};
  if (/challenge/i.test(h['cf-mitigated'] || '')) return 'Cloudflare challenge';
  if (h['x-amzn-waf-action']) return `AWS WAF ${h['x-amzn-waf-action']}`;
  if (h['x-datadome']) return 'DataDome challenge';
  const challengeStatus = [202, 401, 403, 405, 406, 409, 418, 419, 429, 503].includes(r.status);
  // A challenge page has almost no text of its own, whatever status it carries.
  if (!challengeStatus && text.length > 1500) return null;
  // In a browser the rendered text is what counts: the page source still carries
  // its <noscript> "please enable JavaScript" line after the scripts have run.
  const source = (r.body ?? '').slice(0, 60_000);
  const rendered = (r.gateHay ?? r.body ?? '').slice(0, 60_000);
  for (const [re, label, soft] of GATE_PATTERNS) if (re.test(soft ? rendered : source)) return label;
  if (r.status === 202 && text.length < 50) return 'empty 202 (challenge)';
  return null;
}

// Page furniture that says nothing: skip links and icon-font names such as arrow_circle_down.
const tidy = (text) => text.replace(/\bSkip to (the )?(main )?(page )?content\b/gi, ' ').replace(/\b[a-z]+(?:_[a-z]+)+\b/g, ' ').replace(/\s+/g, ' ').trim();
const excerpt = (text, n = 260) => { text = tidy(text); return text.length > n ? `${text.slice(0, n).trimEnd()}…` : text; };

function noticeAround(text, within = Infinity) {
  const m = MAINTENANCE.exec(text);
  if (!m || m.index > within) return null;
  // Start at the sentence the notice sits in; failing that, a few words before it.
  const before = text.slice(Math.max(0, m.index - 200), m.index);
  const stop = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '));
  if (stop >= 0) return excerpt(before.slice(stop + 2) + text.slice(m.index), 260);
  if (m.index <= 200) return excerpt(text, 260);
  const lead = before.slice(-80);
  return `…${excerpt(lead.slice(lead.indexOf(' ') + 1) + text.slice(m.index), 260)}`;
}

/** Sites sometimes echo the visitor's address in an error page. Keep ours out of the record. */
const scrub = (s) => String(s).replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?\b/g, '[address]');

/**
 * Turn a response into { state, error, note, title }.
 *   expect: a string the healthy page contains (case-insensitive), or null.
 */
export function classify(r, opts = {}) {
  const c = classifyRaw(r, opts);
  if (c.note) c.note = scrub(c.note);
  return c;
}

function classifyRaw(r, { expect = null, probeUrl = null } = {}) {
  if (!r.ok) {
    return { state: 'down', error: r.error, title: '',
      note: `No answer: ${r.error}${r.detail ? ` (${r.detail})` : ''}` };
  }
  const text = r.text ?? visibleText(r.body);
  const title = r.title ?? titleOf(r.body);
  // A redirect to a page whose own address says the service has closed.
  if (probeUrl && r.finalUrl !== probeUrl && /(has-)?closed-down|has-closed|shut-?down|decommission|discontinued|has-been-retired/i.test(r.finalUrl)) {
    return { state: 'down', error: 'closed', title, note: `Redirects to ${r.finalUrl}` };
  }
  const gate = gateSignature(r, text);
  if (gate) return { state: 'gated', error: null, title, note: `${gate} (HTTP ${r.status})` };

  if (r.status >= 500) {
    return { state: 'down', error: `http-${r.status}`, title,
      note: `HTTP ${r.status}${text ? `: ${excerpt(text)}` : ''}` };
  }
  if ([401, 403, 406, 418, 419, 429].includes(r.status)) {
    return { state: 'gated', error: null, title,
      note: `HTTP ${r.status} to an automated client${text ? `: ${excerpt(text, 140)}` : ''}` };
  }
  if (r.status >= 400) {
    return { state: 'degraded', error: `http-${r.status}`, title,
      note: `HTTP ${r.status} at the probe URL${text ? `: ${excerpt(text, 160)}` : ''}` };
  }

  // 2xx from here on.
  const hay = `${r.body || ''}\n${text}`.toLowerCase();
  const expectOk = expect ? hay.includes(String(expect).toLowerCase()) : null;
  const notice = noticeAround(`${title}. ${text}`);
  let movedTo = null;
  try {
    const from = new URL(probeUrl || r.finalUrl), to = new URL(r.finalUrl);
    const base = (h) => h.replace(/^www\./, '').split('.').slice(-2).join('.');
    const offSite = base(from.hostname) !== base(to.hostname);
    if (offSite || /status|maint|outage|unavailable|offline|closed|sorry/i.test(to.pathname + to.hostname)) {
      if (from.href !== to.href && (offSite || !/status|maint|outage|unavailable|offline|closed|sorry/i.test(from.pathname + from.hostname))) {
        movedTo = to.href;
      }
    }
  } catch { /* unparsable URL: ignore */ }

  // On a healthy page only a notice near the top counts as a notice; the same words
  // further down are usually part of the content.
  const banner = noticeAround(`${title}. ${text}`, 2500);
  if (expectOk === true) {
    return { state: 'up', error: null, title, note: banner ? `Notice on page: ${banner}` : null };
  }
  // A page that stands in for the site and says the site is off counts as down;
  // one that says "maintenance" or "slow" counts as degraded.
  const saysOff = notice && OFFLINE.test(notice);
  if (movedTo && (notice || /status|maint|outage|unavailable|offline|closed|sorry|web\.archive\.org/i.test(movedTo))) {
    return { state: saysOff ? 'down' : 'degraded', error: saysOff ? 'offline-notice' : 'redirected', title,
      note: `Redirects to ${movedTo}${notice ? `: ${notice}` : ''}` };
  }
  if (expectOk === false) {
    if (notice && text.length < 6000) {
      return { state: saysOff && text.length < 1500 ? 'down' : 'degraded', error: saysOff ? 'offline-notice' : 'notice', title, note: notice };
    }
    if (text.length < 400) {
      return { state: 'degraded', error: 'unexpected-content', title,
        note: `Answered HTTP ${r.status} without its usual content${text ? `: ${excerpt(text, 160)}` : ' (empty page)'}` };
    }
    // The page is substantial but our marker is gone: most likely a redesign.
    return { state: 'up', error: null, title,
      note: `Expected text "${expect}" not found; the page may have changed${banner ? `. Notice on page: ${banner}` : ''}` };
  }
  // No marker to check against.
  if (notice && (text.length < 3000 || MAINTENANCE.test(title))) {
    return { state: 'degraded', error: 'notice', title, note: notice };
  }
  return { state: 'up', error: null, title, note: banner ? `Notice on page: ${banner}` : null };
}
