// Records in data/paper-claims/_drafts.json are not public, and nothing that names one
// may be either: the repo is public, so a draft's slug in a committed file would say
// whom a record is being prepared about before anyone has agreed to publish it.
//
// Two small files describe records by slug: the quote checker's results and the marks
// that say a person read a record. Each is kept in two parts. Entries for public
// records are in the committed file; entries for drafts are in `_drafts-state.json`,
// which git ignores. An entry moves across by itself when its record is published.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';

const DIR = join(ROOT, 'data', 'paper-claims');
export const DRAFTS_FILE = join(DIR, '_drafts.json');
export const PRIVATE_FILE = join(DIR, '_drafts-state.json');
export const PUBLIC_FILE = { checks: join(DIR, '_quote-checks.json'), read: join(DIR, '_read.json') };

export const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } };

/** Write an object with its keys in order; leave the file alone when nothing changed. */
export function writeJson(file, obj) {
  const text = `${JSON.stringify(Object.fromEntries(Object.entries(obj).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))), null, 1)}\n`;
  if (!existsSync(file) && !Object.keys(obj).length) return;
  try { if (readFileSync(file, 'utf8') === text) return; } catch { /* new file */ }
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

export const draftRecords = () => [].concat(readJson(DRAFTS_FILE, [])).filter((r) => r && r.slug);
export const draftSlugs = () => new Set(draftRecords().map((r) => r.slug));

/** Every entry of one kind ('checks' or 'read'), public and draft together. */
export function readState(kind) {
  return { ...readJson(PUBLIC_FILE[kind], {}), ...(readJson(PRIVATE_FILE, {})[kind] || {}) };
}

/** Save every entry of one kind, each to the side of the line its record is on now. */
export function writeState(kind, all) {
  const drafts = draftSlugs(), pub = {}, mine = {};
  for (const [slug, v] of Object.entries(all)) (drafts.has(slug) ? mine : pub)[slug] = v;
  writeJson(PUBLIC_FILE[kind], pub);
  const priv = readJson(PRIVATE_FILE, {});
  writeJson(PRIVATE_FILE, { ...priv, [kind]: mine });
}

/** Put every entry on the right side of the line. Safe to run at any time. */
export function settleDrafts() {
  for (const kind of Object.keys(PUBLIC_FILE)) writeState(kind, readState(kind));
}
