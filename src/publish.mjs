// Send ./site to the public host. The host is Cloudflare Workers static assets, and the
// upload is `wrangler deploy` with the settings in wrangler.jsonc. The API token is read
// from a file outside the repo and handed to wrangler only; it is never printed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './db.mjs';
import { siteConfig } from './site.mjs';
import { lastBuild } from './export.mjs';

export const TOKEN_FILE = process.env.WATCHMEN_CLOUDFLARE_ENV || join(homedir(), '.config', 'watchmen', 'cloudflare.env');

/** KEY=value lines; blank lines and # comments are skipped. */
function readEnvFile(file) {
  const env = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

/** Why publishing cannot start, or null when it can. */
export function publishBlocker(outDir) {
  const site = siteConfig();
  if (site.publish !== true) return 'data/site.json does not have "publish": true, so nothing is sent anywhere';
  if (!site.url) return 'data/site.json has no "url"';
  if (!lastBuild(outDir)) return `${outDir} has no build.json; run "watchmen export" first`;
  if (!existsSync(join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'))) return 'wrangler is not installed; run "pnpm install --frozen-lockfile"';
  if (!existsSync(TOKEN_FILE)) return `${TOKEN_FILE} is missing; it holds CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID`;
  if (statSync(TOKEN_FILE).mode & 0o077) return `${TOKEN_FILE} can be read by other users; run "chmod 600" on it`;
  if (!readEnvFile(TOKEN_FILE).CLOUDFLARE_API_TOKEN) return `${TOKEN_FILE} has no CLOUDFLARE_API_TOKEN`;
  return null;
}

/**
 * A line to print when the token is close to its end, or null. The date is the optional
 * WATCHMEN_TOKEN_EXPIRES=yyyy-mm-dd line in the token file, written when the token was made.
 */
export function tokenExpiryNote(now = new Date()) {
  let expires;
  try { expires = readEnvFile(TOKEN_FILE).WATCHMEN_TOKEN_EXPIRES; } catch { return null; }
  const end = expires ? Date.parse(`${expires}T00:00:00Z`) : NaN;
  if (Number.isNaN(end)) return null;
  const days = Math.floor((end - now.getTime()) / 86400000);
  if (days < 0) return `the Cloudflare token expired on ${expires}; a new one is needed before the site can be updated`;
  if (days <= 30) return `the Cloudflare token expires on ${expires} (${days} day${days === 1 ? '' : 's'} left); make a new one before then or the daily update stops`;
  return null;
}

/** Ask the public address which build it is serving. */
async function servedBuild(url) {
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/build.json?t=${Date.now()}`, { signal: AbortSignal.timeout(15000), headers: { 'cache-control': 'no-cache' } });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return await res.json();
  } catch (e) {
    return { error: e.cause?.code || e.message };
  }
}

/**
 * Upload outDir and confirm the public address serves it. Returns
 * { ok, url, built_at, confirmed, note }. `confirmed` is false when the upload went
 * through but the address did not show the new build within the wait (a new domain's
 * certificate can take a few minutes).
 */
export async function publishSite(outDir, { dryRun = false, waitSeconds = 90 } = {}) {
  const blocker = publishBlocker(outDir);
  if (blocker) return { ok: false, note: blocker };
  const site = siteConfig();
  const build = lastBuild(outDir);
  const args = [join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'deploy', '--config', join(ROOT, 'wrangler.jsonc'), '--assets', outDir];
  if (dryRun) args.push('--dry-run');
  const run = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...readEnvFile(TOKEN_FILE), CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', FORCE_COLOR: '0' },
    stdio: 'inherit',
    timeout: 10 * 60 * 1000,
  });
  if (run.error) return { ok: false, note: `wrangler did not run: ${run.error.message}` };
  if (run.status !== 0) return { ok: false, note: `wrangler deploy failed with exit code ${run.status}; the public site was left as it was` };
  if (dryRun) return { ok: true, url: site.url, built_at: build.built_at, confirmed: false, note: 'dry run: nothing was uploaded' };

  const until = Date.now() + waitSeconds * 1000;
  let seen = null;
  for (;;) {
    seen = await servedBuild(site.url);
    if (seen.built_at === build.built_at) return { ok: true, url: site.url, built_at: build.built_at, confirmed: true, note: null };
    if (Date.now() > until) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  return {
    ok: true, url: site.url, built_at: build.built_at, confirmed: false,
    note: `uploaded, but ${site.url} ${seen.error ? `did not answer (${seen.error})` : `still serves the build of ${seen.built_at}`} after ${waitSeconds} s`,
  };
}
