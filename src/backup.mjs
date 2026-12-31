// A consistent copy of the check database, kept outside the project folder so that
// deleting, resetting or re-cloning the project does not take the history with it.
// The checks, runs and outage ledger exist nowhere else; sites and records can be
// rebuilt from the JSON with `watchmen import`.
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { mkdirSync, readdirSync, rmSync, statSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DB_PATH } from './db.mjs';

export const BACKUP_DIR = process.env.WATCHMEN_BACKUP_DIR
  || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'watchmen', 'backups');
const NAME = /^watchmen-(\d{4}-\d{2}-\d{2})T(\d{4})Z\.db\.gz$/;
const KEEP_DAYS = 14;     // the newest copy of each of the last 14 days that have one
const KEEP_MONTHS = 24;   // then the newest copy of each month

/** Open a database file read-only, check it is sound, and count what matters in it. */
function inspect(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const sound = db.prepare('PRAGMA integrity_check').get();
    if (Object.values(sound)[0] !== 'ok') throw new Error(`integrity check failed: ${Object.values(sound)[0]}`);
    const n = (t) => db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
    const last = db.prepare('SELECT max(finished_at) AS at FROM runs').get().at;
    return { checks: n('checks'), runs: n('runs'), outages: n('outages'), last_check: last };
  } finally {
    db.close();
  }
}

export function listBackups() {
  if (!existsSync(BACKUP_DIR)) return [];
  return readdirSync(BACKUP_DIR)
    .map((f) => ({ f, m: NAME.exec(f) }))
    .filter((x) => x.m)
    .map(({ f, m }) => ({ file: join(BACKUP_DIR, f), name: f, day: m[1], at: `${m[1]}T${m[2].slice(0, 2)}:${m[2].slice(2)}:00Z`, bytes: statSync(join(BACKUP_DIR, f)).size }))
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

/** Delete copies the retention rule no longer keeps. Returns the names removed. */
function prune() {
  const keep = new Set();
  const days = [];
  const months = [];
  for (const b of listBackups()) {            // newest first
    if (!days.includes(b.day)) {
      days.push(b.day);
      if (days.length <= KEEP_DAYS) { keep.add(b.name); continue; }
    } else if (days.indexOf(b.day) < KEEP_DAYS) continue;   // an older copy from a kept day
    const month = b.day.slice(0, 7);
    if (!months.includes(month) && months.length < KEEP_MONTHS) { months.push(month); keep.add(b.name); }
  }
  const removed = [];
  for (const b of listBackups()) if (!keep.has(b.name)) { rmSync(b.file); removed.push(b.name); }
  return removed;
}

/** Write one compressed copy and prune old ones. */
export function backupDb(now = new Date()) {
  if (!existsSync(DB_PATH)) throw new Error(`no database at ${DB_PATH}`);
  mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const tmp = join(BACKUP_DIR, `.tmp-${process.pid}.db`);
  rmSync(tmp, { force: true });
  const src = new DatabaseSync(DB_PATH);
  try {
    // VACUUM INTO reads a single consistent snapshot, including what is still in the
    // write-ahead log, so it is safe while a check or the preview has the file open.
    src.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }
  let counts;
  try {
    counts = inspect(tmp);
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/^(\d{4})(\d{2})(\d{2})T(\d{4}).*$/, '$1-$2-$3T$4Z');
    const file = join(BACKUP_DIR, `watchmen-${stamp}.db.gz`);
    writeFileSync(file, gzipSync(readFileSync(tmp), { level: 9 }), { mode: 0o600 });
    const removed = prune();
    return { file, bytes: statSync(file).size, ...counts, kept: listBackups().length, removed };
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The newest copy and how many hours old it is, or null. */
export function lastBackup(now = new Date()) {
  const [b] = listBackups();
  return b ? { ...b, hours: (now.getTime() - Date.parse(b.at)) / 3600000, kept: listBackups().length } : null;
}

/**
 * Put a copy back as the live database. The current files are moved aside, not deleted.
 * `which` is a path, a file name in the backup folder, or "latest".
 */
export function restoreDb(which = 'latest', now = new Date()) {
  const all = listBackups();
  const file = which === 'latest' ? all[0]?.file
    : isAbsolute(which) && existsSync(which) ? which
      : all.find((b) => b.name === which)?.file || (existsSync(which) ? which : null);
  if (!file) throw new Error(which === 'latest' ? `no backups in ${BACKUP_DIR}` : `no such backup: ${which}`);
  const incoming = `${DB_PATH}.restoring`;
  writeFileSync(incoming, gunzipSync(readFileSync(file)), { mode: 0o644 });
  let counts;
  try { counts = inspect(incoming); } catch (e) { rmSync(incoming, { force: true }); throw e; }
  const aside = `.before-restore-${now.toISOString().replace(/[-:]/g, '').slice(0, 13)}Z`;
  const moved = [];
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(DB_PATH + suffix)) { renameSync(DB_PATH + suffix, `${DB_PATH}${aside}${suffix}`); moved.push(`${DB_PATH}${aside}${suffix}`); }
  }
  renameSync(incoming, DB_PATH);
  return { from: file, ...counts, moved };
}
