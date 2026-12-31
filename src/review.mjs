// A person's read of the fabrication-claim records: which records have been read, what
// the reader wrote about them, and the reading list itself.
//
// The reading list is a page of the live preview only. It is never exported: it shows
// drafts that are not public yet and the reader's own notes. `_read.json` (which public
// record was read, and when) is kept in the repo; `_review-notes.json` (what the reader
// wrote) is not, and neither is anything about a draft (see drafts.mjs).
import { readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ROOT } from './db.mjs';
import { readChecks, basisKey } from './verify.mjs';
import { readJson, writeJson, readState, writeState, PUBLIC_FILE, DRAFTS_FILE } from './drafts.mjs';
import { esc, a, rich, badge, hostLabel, safeUrl, fmtDate, layout, getContext, CLAIM_ORDER } from './render.mjs';

const DIR = join(ROOT, 'data', 'paper-claims');
export const READ_FILE = PUBLIC_FILE.read;
export const NOTES_FILE = join(DIR, '_review-notes.json');
export { DRAFTS_FILE };

/** Changes when anything a reader would have to read again changes. Dates of the last research pass do not count. */
export function readKey(r) {
  const parts = [r.status, r.title, r.claim, r.claim_quote, r.claimed_by, r.status_basis, r.status_basis_quote, r.status_basis_source,
    r.status_limits, r.paper_status, r.response, r.response_quote, r.summary, r.paper?.title, (r.paper?.authors || []).join('|'), (r.institutions || []).join('|')];
  return createHash('sha256').update(JSON.stringify(parts.map((p) => p ?? null))).digest('hex').slice(0, 16);
}

// Words a finding of fabrication uses, in the languages the sources are written in. A
// "proven" record with none of them in its quoted words is not necessarily wrong, but it
// is the first thing a reader should look at.
const FINDING_WORDS = /fabri[ck]|falsif|falsely|f[öo]rfalsk|f[äa]lsch|manipul|forg(?:ed|ing|ery)|made[- ]up|invented|编造|伪造|篡改|捏造|改ざん|ねつ造/i;
/** The verbatim words a status rests on: its quote, and any passage quoted inside the basis line. */
const quotedWords = (r) => [r.status_basis_quote || '', ...[...String(r.status_basis || '').matchAll(/["“]([^"”]{8,})["”]/g)].map((m) => m[1])].join(' ');

/** Every record, loaded or draft, with its quote check, its read mark and any note. */
export function reviewItems() {
  const read = readState('read'), notes = readJson(NOTES_FILE, {}), checks = readChecks();
  const out = [];
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json')).sort()) {
    const draft = f === '_drafts.json';
    if (f.startsWith('_') && !draft) continue;
    for (const r of [].concat(readJson(join(DIR, f), []))) {
      if (!r || !r.slug || !r.status) continue;
      const key = readKey(r), mark = read[r.slug] || null;
      const check = r.status === 'claimed' ? null : (checks[r.slug]?.key === basisKey(r) ? checks[r.slug] : { stale: true });
      const flags = [];
      if (r.status === 'proven' && !FINDING_WORDS.test(quotedWords(r))) flags.push('The quoted words do not include a word for fabrication or falsification. Check that the source uses one.');
      if (check?.stale) flags.push('The quote has not been checked against its source since it last changed.');
      else if (check && !check.ok) flags.push(check.fetched ? `Quote check: ${check.how}.` : `Quote check: the page could not be read (${check.http || 'no answer'}).`);
      out.push({ r, file: f, draft, key, mark, current: Boolean(mark && mark.key === key), changed: Boolean(mark && mark.key !== key),
        note: notes[r.slug] || null, check, flags });
    }
  }
  return out;
}

/** Reading order: what most needs a person first. */
export function reviewOrder(items) {
  const rank = (i) => (i.note ? 0 : i.draft && !i.current ? 1 : i.current ? 9 : i.check && !i.check.ok ? 2 : i.flags.length ? 3 : i.changed ? 4 : 5);
  const st = (i) => { const n = ['proven', 'likely', 'acknowledged', 'disproven', 'claimed'].indexOf(i.r.status); return n < 0 ? 9 : n; };
  return [...items].sort((x, y) => rank(x) - rank(y) || st(x) - st(y) || String(y.r.reviewed_at || '').localeCompare(String(x.r.reviewed_at || '')));
}

export function reviewCounts(items = reviewItems()) {
  const loaded = items.filter((i) => !i.draft);
  return { records: loaded.length, read: loaded.filter((i) => i.current).length, changed: loaded.filter((i) => i.changed).length,
    unread: loaded.filter((i) => !i.mark).length, drafts: items.filter((i) => i.draft).length,
    drafts_waiting: items.filter((i) => i.draft && i.r.hold_for_person && !i.current).length,
    notes: items.filter((i) => i.note).length,
    quotes_checked: loaded.filter((i) => i.check && !i.check.stale).length, quotes_found: loaded.filter((i) => i.check?.ok).length };
}

/** Mark records as read in their present wording. Returns the slugs marked. */
export function markRead(slugs, { all = false } = {}) {
  const items = reviewItems(), read = readState('read'), done = [], at = new Date().toISOString();
  for (const i of items) {
    if (!(all || slugs.includes(i.r.slug)) || i.current) continue;
    read[i.r.slug] = { key: i.key, read_at: at, status: i.r.status };
    done.push(i.r.slug);
  }
  const unknown = slugs.filter((s) => !items.some((i) => i.r.slug === s));
  if (done.length) writeState('read', read);
  return { done, unknown };
}

export function markUnread(slug) {
  const read = readState('read');
  if (!(slug in read)) return false;
  delete read[slug];
  writeState('read', read);
  return true;
}

/** Save what the reader wrote about a record; an empty note removes it. */
export function setNote(slug, text) {
  const items = reviewItems();
  if (!items.some((i) => i.r.slug === slug)) return false;
  const notes = readJson(NOTES_FILE, {});
  const note = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
  if (note) notes[slug] = { note, at: new Date().toISOString() }; else delete notes[slug];
  writeJson(NOTES_FILE, notes);
  return true;
}

/** What the daily pass has to act on. */
export function reviewTodo() {
  const items = reviewItems();
  return {
    person_notes: items.filter((i) => i.note).map((i) => ({ claim: i.r.slug, file: `data/paper-claims/${i.file}`, note: i.note.note, written_at: i.note.at })),
    drafts_to_load: items.filter((i) => i.draft && !i.note && (!i.r.hold_for_person || i.current))
      .map((i) => ({ claim: i.r.slug, status: i.r.status, why: i.r.hold_for_person ? 'a person has read it' : 'held only by the daily limit', draft_note: i.r.draft_note || null })),
    drafts_waiting_for_a_person: items.filter((i) => i.draft && i.r.hold_for_person && !i.current).map((i) => i.r.slug),
  };
}

// ---- The page -------------------------------------------------------------------------

const CSS = `
.rv{margin:0 0 18px}.rv>summary{cursor:pointer;list-style:none;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline}
.rv>summary::-webkit-details-marker{display:none}.rv>summary h3{margin:0;font-size:16.5px;flex:1 1 420px}
.rv .who{margin:10px 0 0;font-size:14px}.rv .who b{font-weight:600}
.rv .flag{margin:10px 0 0;padding:8px 12px;border:1px solid var(--line);border-left:3px solid var(--warn,#b26a00);border-radius:0 6px 6px 0;font-size:14px}
.rv form{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0 0}
.rv input[type=text]{flex:1 1 320px;font:inherit;font-size:14px;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink)}
.rv button{font:inherit;font-size:14px;padding:6px 14px;border:1px solid var(--ink);border-radius:999px;background:var(--ink);color:var(--surface);cursor:pointer}
.rv button.quiet{background:var(--surface);color:var(--ink);border-color:var(--line)}
.rvgroup{margin:30px 0 12px;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--ink2)}
.float{display:none}
.private{padding:10px 14px;border:1px dashed var(--line);border-radius:8px;margin:0 0 18px;font-size:14px}`;

const quote = (q) => (q ? `<blockquote>“${esc(String(q).replace(/^["“]|["”]$/g, ''))}”</blockquote>` : '');
const src = (u) => (safeUrl(u) ? `<div class="small muted" style="margin-top:6px">Source: ${a(u, hostLabel(u))}</div>` : '');
const block = (k, body) => `<div class="reason"><div class="k">${esc(k)}</div>${body}</div>`;

function checkLine(i) {
  const c = i.check;
  if (!c) return '';
  if (c.stale) return '<div class="small muted" style="margin-top:6px">Quote check: not run since this quote last changed.</div>';
  const day = esc(fmtDate(c.checked_at, false));
  if (c.ok) return `<div class="small muted" style="margin-top:6px">Quote check, ${day}: ${esc(c.how)}.</div>`;
  return `<div class="small" style="margin-top:6px"><b>Quote check, ${day}:</b> ${esc(c.fetched ? c.how : `the page could not be read (${c.http || 'no answer'})`)}.</div>`;
}

function card(i) {
  const { r } = i, p = r.paper || {};
  const doi = p.doi ? `https://doi.org/${String(p.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')}` : null;
  const tags = [
    i.draft ? `<span class="tag">Draft, not public${r.hold_for_person ? ': waiting for your read' : ''}</span>` : '',
    i.current ? `<span class="tag">Read ${esc(fmtDate(i.mark.read_at, false))}</span>` : i.changed ? '<span class="tag">Changed since you read it</span>' : '',
    i.note ? '<span class="tag">Your note is waiting for the daily pass</span>' : '',
  ].join(' ');
  const named = r.scope === 'set'
    ? `<div class="who"><b>Named:</b> a set of ${esc(r.papers_count ?? 'several')} papers${(r.institutions || []).length ? `. Institutions: ${esc(r.institutions.join('; '))}` : ''}</div>`
    : `<div class="who"><b>Authors as listed:</b> ${esc((p.authors || []).join(', ') || 'none listed')}${(r.institutions || []).length ? `<br><b>Institutions:</b> ${esc(r.institutions.join('; '))}` : ''}
       <br><b>Paper:</b> ${safeUrl(p.url) || doi ? a(safeUrl(p.url) || doi, p.title || 'the paper') : esc(p.title || '')}${p.journal || p.year ? ` · ${esc([p.journal, p.year].filter(Boolean).join(', '))}` : ''}</div>`;
  const basis = r.status === 'claimed'
    ? block('What this status rests on', 'Nothing independent yet. This is a claim, recorded as it was made.')
    : block(`What this status rests on${r.status_changed_at ? ` · ${fmtDate(r.status_changed_at, false)}` : ''}`, `${rich(r.status_basis || '')}${quote(r.status_basis_quote)}${src(r.status_basis_source)}${checkLine(i)}`);
  const hidden = `<input type="hidden" name="slug" value="${esc(r.slug)}">`;
  return `<details class="card rv" id="${esc(r.slug)}"${i.current && !i.note ? '' : ' open'}>
    <summary><h3>${esc(r.title)}</h3>${badge(r.status)} ${tags}</summary>
    ${i.flags.map((f) => `<div class="flag">${esc(f)}</div>`).join('')}
    ${r.draft_note ? `<div class="flag"><b>Why it is a draft:</b> ${esc(r.draft_note)}</div>` : ''}
    ${named}
    ${block(`The claim · ${r.claimed_by || 'claimant not named'}${r.claimed_at ? ` · ${fmtDate(r.claimed_at, false)}` : ''}`, `${rich(r.claim || '')}${quote(r.claim_quote)}${src(r.claim_url)}`)}
    ${basis}
    ${r.status_limits ? block('What this status does not cover', rich(r.status_limits)) : ''}
    ${block('Reply on record', r.response ? `${rich(r.response)}${quote(r.response_quote)}${src(r.response_source)}` : 'No reply found.')}
    ${block('Summary as published', rich(r.summary || ''))}
    ${(r.open_questions || []).filter(Boolean).length ? block('Open questions', `<ul style="margin:4px 0 0;padding-left:18px">${r.open_questions.filter(Boolean).map((q) => `<li>${rich(q)}</li>`).join('')}</ul>`) : ''}
    <p class="small muted" style="margin:10px 0 0">${i.draft ? 'Not public.' : `<a href="/claim/${esc(encodeURIComponent(r.slug))}">The public page</a> ·`} ${esc((r.sources || []).length)} sources · <code>data/paper-claims/${esc(i.file)}</code> · <code>${esc(r.slug)}</code></p>
    ${i.note ? `<div class="flag"><b>Your note, ${esc(fmtDate(i.note.at, false))}:</b> ${esc(i.note.note)}</div>` : ''}
    <form method="post" action="/review/note">${hidden}<input type="text" name="note" maxlength="2000" value="${esc(i.note?.note || '')}" placeholder="Something wrong? Say what, in a sentence, for the daily pass to fix" aria-label="Note for the daily pass"><button class="quiet">${i.note ? 'Change note' : 'Save note'}</button></form>
    <form method="post" action="/review/${i.current ? 'unread' : 'read'}">${hidden}<button${i.current ? ' class="quiet"' : ''}>${i.current ? 'Mark as not read' : i.changed ? 'I have read the new wording' : 'I have read this and it is fair'}</button></form>
  </details>`;
}

export function renderReview() {
  const { site } = getContext();
  const items = reviewOrder(reviewItems()), n = reviewCounts(items);
  const groups = [
    ['Your notes, waiting for the daily pass', items.filter((i) => i.note)],
    ['Drafts, not public yet', items.filter((i) => !i.note && i.draft && !i.current)],
    ['Look at these first', items.filter((i) => !i.note && !i.draft && !i.current && (i.flags.length || i.changed))],
    ...CLAIM_ORDER.map((s) => [`Not read yet · ${s}`, items.filter((i) => !i.note && !i.draft && !i.mark && !i.flags.length && i.r.status === s)]),
    ['Read', items.filter((i) => !i.note && i.current)],
  ].filter(([, list]) => list.length);
  const body = `<style>${CSS}</style>
    <h2 class="pagetitle">Reading list: fabrication-claim records</h2>
    <div class="private"><b>Private.</b> This page exists only on the live preview. It is never part of the public site: it shows drafts and your own notes.</div>
    <div class="prose">
      <p>${n.read} of ${n.records} public records have been read by a person in their present wording${n.changed ? `, ${n.changed} changed after they were read` : ''}. ${n.drafts ? `${n.drafts} ${n.drafts === 1 ? 'draft is' : 'drafts are'} not public${n.drafts_waiting ? `, ${n.drafts_waiting} of them held until you read ${n.drafts_waiting === 1 ? 'it' : 'them'}` : ''}. ` : ''}A script found the quote each status rests on at its source for ${n.quotes_found} of ${n.quotes_checked} records; that confirms the words are there, not that the status is right.</p>
      <p>What to look for in each record:</p>
      <ul><li>Does the title or summary say more than the quoted source says?</li>
        <li>Is anyone named as having fabricated anything without a “proven” source that says so in those words?</li>
        <li>Does “What this status does not cover” say who a finding does not name?</li>
        <li>Is the reply from the people named there, and put fairly?</li></ul>
      <p>The button records that you read the record as it is worded now; if the wording changes later the record comes back to this list. A note is passed to the next daily pass, which fixes the record if the sources support the change and tells you if they do not. Notes are not published.</p>
    </div>
    ${groups.map(([title, list]) => `<h3 class="rvgroup">${esc(title)} · ${list.length}</h3>${list.map(card).join('')}`).join('')}`;
  return layout({ title: `Reading list · ${site.name}`, body });
}
