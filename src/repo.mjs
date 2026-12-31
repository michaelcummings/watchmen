// Keep the public repository in step with the public site: commit the record files the
// daily pass changed and push them. Only record files are touched; code never is.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';
import { siteConfig } from './site.mjs';
import { leaks } from './export.mjs';
import { settleDrafts, draftSlugs } from './drafts.mjs';

export const RECORD_PATHS = ['data/seed', 'data/incidents', 'data/paper-claims', 'data/org-aliases.json'];
const BRANCH = 'master';

function git(args, input = undefined) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', input, timeout: 120000 });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || r.error?.message || '').trim() };
}

/**
 * Commit changed record files and (unless push is false) send them to GitHub.
 * Returns { ok, sha, files, pushed, leftover, note }. Nothing is forced: if GitHub has
 * commits that do not fit under ours, the commit stays here and the note says so.
 */
export function commitRecords({ push = true, trailer = null, now = new Date() } = {}) {
  const site = siteConfig();
  const as = site.commit_email ? ['-c', `user.email=${site.commit_email}`] : [];
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branch.ok) return { ok: false, note: `not a git checkout: ${branch.err}` };
  if (branch.out !== BRANCH) return { ok: false, note: `the checkout is on "${branch.out}", not ${BRANCH}; records are committed only on ${BRANCH}` };
  const gitDir = git(['rev-parse', '--git-dir']).out;
  for (const f of ['rebase-merge', 'rebase-apply', 'MERGE_HEAD']) {
    if (existsSync(join(ROOT, gitDir, f))) return { ok: false, note: 'a rebase or merge is unfinished in this checkout; finish or abort it first' };
  }

  settleDrafts();
  const drafts = [...draftSlugs()];
  const add = git(['add', '-A', '--', ...RECORD_PATHS]);
  if (!add.ok) return { ok: false, note: `git add failed: ${add.err}` };
  const changed = git(['diff', '--cached', '--name-status', '--', ...RECORD_PATHS]).out.split('\n').filter(Boolean);
  // The repo is public, so a record file gets the same test as a page: nothing that
  // names this machine, a home folder or a private address goes out.
  const problems = [];
  for (const line of changed) {
    if (line.startsWith('D')) continue;
    const file = line.split('\t').pop();
    let text = '';
    try { text = readFileSync(join(ROOT, file), 'utf8'); } catch { continue; }
    for (const l of leaks(text)) problems.push(`${file}: contains ${l}`);
    // A draft is not public, so nothing that names it may be either.
    for (const slug of drafts) if (text.includes(`"${slug}"`)) problems.push(`${file}: names an unpublished draft (${slug})`);
  }
  if (problems.length) {
    git(['reset', '-q', '--', ...RECORD_PATHS]);
    return { ok: false, files: changed.length, note: `nothing was committed, because a record file would put something private or unpublished in the public repo:\n  ${problems.slice(0, 10).join('\n  ')}` };
  }
  let sha = null;
  if (changed.length) {
    const count = (dir) => changed.filter((l) => l.split('\t').pop().startsWith(dir)).length;
    const parts = [
      [count('data/incidents/'), 'outage-record file'], [count('data/paper-claims/'), 'claim file'], [count('data/seed/'), 'site-list file'],
    ].filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`);
    const added = changed.filter((l) => l.startsWith('A')).length;
    const message = [
      `Records: daily update, ${now.toISOString().slice(0, 10)}`,
      '',
      `${parts.join(', ') || `${changed.length} file${changed.length === 1 ? '' : 's'}`} changed${added ? ` (${added} new)` : ''}.`,
      '',
      ...changed.slice(0, 40).map((l) => `  ${l.replace('\t', ' ')}`),
      ...(changed.length > 40 ? [`  and ${changed.length - 40} more`] : []),
      '',
      'Written by the Watchmen daily pass: AI research agents working to the rules in',
      'AGENTS.md. Committed by `bin/watchmen commit-records`.',
      ...(trailer ? ['', trailer] : []),
      '',
    ].join('\n');
    const commit = git([...as, 'commit', '-q', '-F', '-', '--only', '--', ...RECORD_PATHS], message);
    if (!commit.ok) return { ok: false, note: `git commit failed: ${commit.err || commit.out}` };
    sha = git(['rev-parse', '--short', 'HEAD']).out;
  }
  const leftover = git(['status', '--porcelain']).out.split('\n').filter(Boolean).length;
  const result = { ok: true, sha, files: changed.length, pushed: false, leftover, note: null };
  if (!push) return result;

  const fetch = git(['fetch', '-q', 'origin', BRANCH]);
  if (!fetch.ok) return { ...result, ok: false, note: `could not reach GitHub: ${fetch.err}` };
  const [behind, ahead] = git(['rev-list', '--left-right', '--count', `origin/${BRANCH}...HEAD`]).out.split(/\s+/).map(Number);
  if (behind > 0) {
    // GitHub has commits we lack (a merged pull request, say): put ours on top of them.
    const rebase = git([...as, 'rebase', '--autostash', `origin/${BRANCH}`]);
    if (!rebase.ok) {
      git(['rebase', '--abort']);
      return { ...result, ok: false, note: `GitHub has ${behind} commit(s) that the local ones do not fit on top of; nothing was pushed and the local commits are kept` };
    }
  }
  if (ahead === 0 && behind === 0) return { ...result, note: 'nothing to push' };
  if (ahead > 0) {
    const sent = git(['push', '-q', 'origin', `HEAD:${BRANCH}`]);
    if (!sent.ok) return { ...result, ok: false, note: `push failed: ${sent.err}` };
    result.pushed = true;
  }
  result.sha = result.sha && git(['rev-parse', '--short', 'HEAD']).out;
  return result;
}
