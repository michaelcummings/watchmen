// Settings for the public site, from data/site.json. Everything has a default, so the
// file only needs the lines that differ.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';

const DEFAULTS = {
  name: 'Watchmen',
  url: null,               // the public address, e.g. "https://example.org"; needed for the sitemap and feed links
  repo: null,              // the public source repository
  contact: null,           // where corrections and replies go: an email address or a URL
  x: null,                 // an X account to follow for updates, without the @
  publish: false,          // `watchmen publish` uploads the site only when this is true
  operator: null,          // one or two sentences on who runs the site, shown on the About page
  check_time_utc: '12:00', // when the daily check starts; keep in step with systemd/watchmen-check.timer
  stale_after_hours: 30,   // older than this and every page warns that the check has stopped
};

export function siteConfig() {
  try { return { ...DEFAULTS, ...JSON.parse(readFileSync(join(ROOT, 'data', 'site.json'), 'utf8')) }; } catch { return { ...DEFAULTS }; }
}
