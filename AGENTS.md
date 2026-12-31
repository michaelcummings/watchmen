# Watchmen

Watchmen is a reference on the places research lives (publishers, preprint servers,
data repositories, citation services). Once a day it checks whether each one is online,
keeps a sourced record of what is known about why when one is not, and keeps a second
set of records on public claims that evidence in a paper was fabricated, each with a
status. It reports what it observes and what people say, each with its source. It does
not decide who is right.

## Map

| Path | What it is |
|---|---|
| `data/seed/*.json` | The sites we watch. **Source of truth.** Edit these, then `bin/watchmen import`. |
| `data/incidents/*.json` | Sourced records of outages, plus background files. **Source of truth.** |
| `data/paper-claims/*.json` | Fabrication claims about papers, each with a status. **Source of truth.** Files starting with `_` are not loaded: `_leads.json`, `_out-of-scope.json`, `_drafts.json` (records written but not public, not in git), `_quote-checks.json` (what the quote checker found), `_read.json` (which records a person has read), `_review-notes.json` (what that person wrote, not in git), `_drafts-state.json` (the checker's results and read marks for drafts, not in git). |
| `LICENSE`, `data/LICENSE`, `LICENSES.md` | MIT for the code, CC BY 4.0 for the records and the site's text (Michael, 2026-12-31). `LICENSES.md` says which covers what. |
| `data/site.json` | Settings for the public site: its address, the contact for corrections, the daily check time. |
| `data/org-aliases.json` | The different ways an institution's name is written, mapped to one, so its page gathers everything. |
| `data/watchmen.db` | SQLite. Checks, runs and the outage ledger live only here; sites and records are loaded from the JSON. Not in git. |
| `bin/watchmen` | The command line: `import`, `check`, `status`, `todo`, `export`, `publish`, `verify-claims`, `review`, `mark-read`, `note`, `commit-records`, `backup`, `restore`, `serve`, `render`. `bin/watchmen help` describes each. |
| `src/probe.mjs` | One HTTP observation and the rules that turn it into a state. |
| `src/browser.mjs` | Headless Chromium for pages hidden behind a bot challenge. |
| `src/check.mjs` | A run: probe, retry, browser pass, API fallback, outage ledger. |
| `src/render.mjs`, `src/render-more.mjs` | Every page as HTML. |
| `src/web.mjs` | The routes, and the live preview server. |
| `src/export.mjs` | The whole public site written as static files into `site/` (not in git). |
| `src/publish.mjs`, `wrangler.jsonc` | The upload of `site/` to the public host (Cloudflare Workers static assets) and the check that the public address serves the new build. |
| `src/verify.mjs` | The quote checker: fetches the page each claim status rests on and looks for the quoted words. |
| `src/review.mjs` | A person's read of the claim records: the reading list (`/review` on the live preview, never exported), read marks and notes. |
| `src/drafts.mjs` | Keeps everything about an unpublished draft out of the committed files. |
| `src/repo.mjs` | `commit-records`: commits the record files that changed and pushes them. Records only, never code. |
| `src/backup.mjs` | Dated copies of the check database, kept outside the project. |
| `systemd/` | `watchmen-check.timer` (12:00 UTC daily; the check, a copy of the database, then the export and upload) and `watchmen-web.service` (live preview on the tailnet, port 8790; the address comes from `~/.config/watchmen/web.env`, which is not in the repo). |

The checker and the pages have no dependencies: Node's built-in `node:sqlite`, `fetch`, `WebSocket`, plus system `curl` and `chromium`. The one package is `wrangler` (a dev dependency, pinned to an exact version in `package.json`), used only by `bin/watchmen publish`; `pnpm install --frozen-lockfile` installs it.

## States

- **up**: the site answered with its own content.
- **down**: a server error, no answer, or a stand-in page saying the site is off.
- **degraded**: a maintenance or trouble notice, or the wrong content.
- **gated**: an anti-bot challenge answered instead, even in a headless browser. We saw nothing, so this is neither up nor down. Never report a gated site as online or offline.

The checker does not solve captchas or disguise itself beyond a normal browser user agent. Keep it that way.

## Daily pass (the scheduled T3 task runs this)

1. `bin/watchmen status`. The timer runs the check at 12:00 UTC. If the last check is more than 6 hours old, run `bin/watchmen check --scheduled` (about 10 minutes).
2. `bin/watchmen todo --json`. It lists seven things:
   - `unexplained`: sites in trouble that no live record covers. Re-check each first with `bin/watchmen check --only <slug>,<slug>`: one that answers again was a blip, drops off the list and needs no record. Research the rest.
   - `stale`: live records not reviewed in 20 hours. Look for new statements, restorations and new claims.
   - `recovered`: live records whose sites are all back. Confirm, then set `status: "resolved"` and `ended_at`.
   - `claims_due`: open fabrication claims not looked at for a week, oldest first. Take up to ten a day: has the journal posted a notice, have the authors replied in their own words, has an institution or regulator ruled, has the claimant corrected the listing? Change the status only as the rules below allow, and set `reviewed_at` either way.
   - `person_notes`: a person read a record and wrote what is wrong with it. Do these first. Check the note against the sources: if they support the change, make it and run `bin/watchmen note <slug> --done`; if they do not, leave the record and the note as they are and say so in the report.
   - `drafts_to_load`: records in `data/paper-claims/_drafts.json` that may now be published (see "Drafts"). Do what each `draft_note` asks, move the record into today's file, and delete it from the drafts file.
   - `drafts_waiting_for_a_person`: drafts held until a person reads them. Leave them alone and name them in the report.
3. Research. For more than three items, fan out research subagents (Sonnet for a single site's notice, Opus where sources conflict or claims need weighing) and give each the record format below. Look first at what the site itself says (its error page, status page, the operator's own accounts), then filings, then press, then posts.
4. Look for new fabrication claims and rulings: first the leads in `data/paper-claims/_leads.json`, then the last day's news: Retraction Watch, the US Office of Research Integrity's case summaries, the update logs of the audit groups already on record, and news search. Add at most five new records a day, and only ones in scope (see "Fabrication claims about papers"). A draft loaded from `drafts_to_load` counts as one of the five unless a person has read it.
5. Write or update the JSON in `data/incidents/` and `data/paper-claims/`, set `reviewed_at` to now, and run `bin/watchmen import`. Fix anything it refuses; a refused record is not shown.
6. Run `bin/watchmen verify-claims`. It fetches the page behind each new or changed status above `claimed` and looks for the quoted words. For each quote it does not find, open the source yourself: if the quote is wrong, correct it from the page and import again; if the page is behind a login or refuses the checker, leave the record, add the fact to its `open_questions`, and name the record in the report. Never keep a status above `claimed` on a quote you could not find anywhere.
7. Run `bin/watchmen publish`. It rebuilds `site/`, stops if a page would leak something private, uploads the folder to the public host and confirms the public address serves the new build. If it stops or the upload fails, the public site keeps yesterday's copy: say so in the report with the message it printed.
8. Run `bin/watchmen commit-records --trailer "<your Co-Authored-By line>"`. It commits the record files that changed (`data/seed`, `data/incidents`, `data/paper-claims`, `data/org-aliases.json`) and pushes them to GitHub, so the public repo matches the public site. It touches nothing else: do not commit or push code, and do not use `git` directly for this. If it reports that it could not push, say so in the report with its message; the next run pushes what is waiting.
9. Report in a few lines: what went offline since yesterday and its stated reason with the source, what came back, what is still unexplained, any fabrication claim that is new or changed status with what the change rests on, any quote the checker could not find, any note from a person and what was done about it, drafts waiting for a person, and whether the site and the repo were both updated.

A one-day blip (a site down in one check and back in the next) needs no record. A site whose own notice gives the reason (for example "maintenance until 4 January") gets a short record that quotes the notice.

A service that has closed for good is not an outage: write the record with status `not-an-outage` (it still counts as the explanation), say in the summary that it closed and when, and name the site in your report so it can be taken out of `data/seed/`.

## Rules for records

- Keep four kinds of statement apart: what we observed, what the operator states, what others report, what third parties claim. `stated_reason` holds only the operator's reason. `reason_basis` says how we know it: `"official"` when we read it on the operator's own channel (its site, status page, accounts, filings); `"reported"` when we only have it second-hand, from press or a partner quoting the operator; `"none"` when the operator has said nothing we can find, in which case `stated_reason` is `null`. Someone else's theory about the cause is a claim, never a stated reason.
- Every factual line needs an entry in `sources` with a URL, the date retrieved and a verbatim quote. If you cannot find a source, say so in `open_questions`; do not fill the gap.
- Record claims as made, with who made them, when, what evidence they gave ("none given" when none) and what independent sources show. Do not adopt or dismiss a claim beyond what the sources show.
- Never delete a source or a claim from a record because it turned out wrong; add what corrects it.
- Add an Internet Archive link (`https://web.archive.org/web/<timestamp>/<url>`) for pages likely to change, such as status notices.

### Record format (`data/incidents/<operator>-<yyyy>-<mm>.json`)

```json
{
  "slug": "operator-yyyy-mm",
  "title": "short factual title",
  "operator": "who runs the site; match the `org` in data/seed so sites link automatically",
  "hosts": ["affected hostnames; subdomains match too"],
  "unaffected_hosts": ["related hostnames checked and answering normally"],
  "target_slugs": ["optional: slugs from data/seed to link explicitly"],
  "status": "ongoing | partial | resolved | not-an-outage | unverified",
  "started_at": "ISO date or datetime",
  "ended_at": null,
  "stated_reason": "the operator's own reason, tightly paraphrased, or null",
  "stated_reason_quote": "verbatim, or null",
  "stated_reason_source": "url, or null",
  "reason_basis": "official | reported | none",
  "summary": "3-6 plain sentences of sourced fact",
  "timeline": [{ "at": "ISO", "event": "what happened", "source": "url" }],
  "sources": [{ "url": "", "title": "", "publisher": "", "kind": "official | status-page | filing | news | social | claim | archive | observation", "published_at": "", "retrieved_at": "", "quote": "", "relevance": "" }],
  "claims": [{ "claim": "", "made_by": "", "url": "", "made_at": "", "reach": "", "evidence_offered": "", "corroboration": "" }],
  "content_availability": "where the content can still be read",
  "open_questions": [""],
  "reviewed_at": "ISO datetime of the last research pass"
}
```

A file may hold one record or an array of them. A file with `events` instead of a `slug` is a background file (dated context, not an outage) and shows under Records as "Background".

## Fabrication claims about papers (`data/paper-claims/*.json`)

A second kind of record: someone has said in public that evidence in a published paper
is fabricated or falsified. Watchmen records the claim, who made it, what they showed,
what the people named said back, and where it stands. The status says what is on the
record, never what we think.

**Scope.** A record belongs here only when the claimant says, or plainly implies, that data or images in a paper are not genuine: made up, altered, reused under another label, or computer-generated and presented as measured. A screen for inconsistencies or errors whose maker says a listing does not indicate fraud is background (`data/incidents/context-*.json`), not a fabrication claim. Records judged out of scope are kept in `data/paper-claims/_out-of-scope.json`, which is not loaded.

### The five statuses

- **claimed**: the claim has been made in public. Nobody independent of the claimant has confirmed or rejected it on the record.
- **acknowledged**: the authors have confirmed that something is wrong with the data or figure (often calling it a mistake), or the journal has published a correction without comment on the cause. Nobody independent has examined how it happened. Admitting an error is not admitting fabrication, which is why this is not `likely`.
- **likely**: a journal or institution has acted on the claim, short of a formal finding of fabrication. At least one of: the journal or publisher has retracted or posted an expression of concern over the same problem (for example because raw data could not be produced) without ruling on intent; an institution has found misconduct without saying what kind, or has itself admitted the problem. A second sleuth or tool reproducing the analysis confirms the anomaly, not how it got there: note it in the record, and the status does not move.
- **proven**: a body entitled to rule has found fabrication or falsification, or an author has admitted it. That means a retraction notice that says so, an institutional investigation finding, a funder or regulator finding (for example the US Office of Research Integrity), a court judgment, or an author's own admission.
- **disproven**: the claim was checked and rejected. An investigation cleared the work on that point or established an honest error, the underlying data was produced and independently verified, the journal looked and closed the matter saying why, or the claimant withdrew or corrected the claim.

Rules that keep this honest:

- The status is about the claim of fabrication, not the paper's quality. A paper retracted for an honest error, with a notice saying so, is `disproven` for fabrication and `paper_status: "retracted"`.
- Any status above `claimed` needs `status_basis`, `status_basis_quote` (verbatim) and `status_basis_source` (a URL). The importer refuses the record without them. We never raise a status on our own reading of the evidence, and an AI tool's output is a claim, not a finding.
- The words matter. A finding of "research misconduct" or "academic misconduct" that does not say fabrication or falsification is `likely`, not `proven`. So is an institution's admission in a settlement that makes no finding of liability: `proven` by admission means an author's own.
- Do not say or imply that a named person fabricated anything unless a `proven` source says so in those words. A paper has several authors; say whom a finding names and whom it does not.
- A flag from a screening tool often comes with the tool-maker's own caveat ("a listing does not indicate fraud"). Quote the caveat.
- A record is about the paper. When a body clears a named person but finds the data in the paper fabricated or falsified, the claim is `proven` and the record says whom the finding clears. When the claim as made is about one person's conduct and the body clears that person while the papers still have errors, it is `disproven`, and `status_limits` says what was not cleared. Fill `status_limits` whenever a reader could take the status for more than it is: a person cleared but not the papers, fabrication ruled out but other misconduct found, one claim rejected while others stand.
- Leaving out data so that the paper misrepresents the results counts as falsification, so such claims are in scope. If the body confirms the omission but finds no falsification, the status is `disproven` and `status_limits` says what was upheld.
- Who can reject a claim: an investigation, the journal, the claimant, or a court (judge or jury) that rules the claim false. A platform taking a claim down counts only when it says the claim's evidence was false or altered.
- A reply changes a status only when it is first-hand (the authors' own statement, a journal notice) or reported by an independent outlet that spoke to them. What the claimant says the authors told them goes in `response`, worded "by X's account", and the status stays where it was.
- An author's explanation that the claimant has not accepted (a disclosed illustration, synthetic data shared for privacy) leaves the status at `claimed`, with the reply recorded.
- Record what the authors, journal and institution said in reply. If they have said nothing we can find, `response` is `null` and that goes in `open_questions`.
- The source rules above apply: a URL, the date retrieved and a verbatim quote for every factual line; never delete a claim that turned out wrong, change its status and say what corrected it.

### Format

```json
{
  "slug": "firstauthor-year-journal-keyword",
  "title": "short factual title: the paper (or set of papers) and what is claimed",
  "scope": "paper | set",
  "paper": { "title": "", "authors": ["as listed; the first few"], "journal": "", "publisher": "", "year": 2024, "doi": "", "url": "" },
  "papers_count": null,
  "papers_list_url": null,
  "institutions": ["the authors' institutions as the sources name them, by the institution's common full name"],
  "field": "for example neuroscience",
  "claim": "what is claimed, tightly paraphrased",
  "claim_quote": "verbatim from the claimant",
  "claimed_by": "person or group",
  "claimed_at": "ISO date the claim was first made in public; null when a finding arrived with no public claim before it",
  "claim_url": "where the claim was made",
  "method": "how it was found: image comparison, a statistical test, a named AI screening tool",
  "ai_assisted": true,
  "evidence_offered": "what the claimant showed; \"none given\" when none",
  "status": "claimed | acknowledged | likely | proven | disproven",
  "status_basis": "the event that puts it at this status, in one sentence; null for claimed",
  "status_basis_quote": "verbatim; null for claimed",
  "status_basis_source": "url; null for claimed",
  "status_changed_at": "ISO date of that event; null for claimed",
  "status_limits": "what the status does not cover, in one or two sentences from the same sources; null when nothing needs saying",
  "paper_status": "published | corrected | expression-of-concern | retracted | withdrawn | mixed | unknown",
  "response": "what the authors, journal or institution have said, tightly paraphrased, or null",
  "response_quote": "verbatim, or null",
  "response_source": "url, or null",
  "summary": "3-6 plain sentences of sourced fact",
  "timeline": [{ "at": "ISO", "event": "what happened", "source": "url" }],
  "sources": [{ "url": "", "title": "", "publisher": "", "kind": "official | filing | news | social | claim | archive", "published_at": "", "retrieved_at": "", "quote": "", "relevance": "" }],
  "open_questions": [""],
  "reviewed_at": "ISO datetime of the last research pass"
}
```

Dates may be given to the month (`2025-05`) or the year when that is all the source gives; do not invent a day.

`data/paper-claims/_leads.json` is a list of cases someone noticed and nobody has written up. The daily pass takes from it first and removes a lead once its record exists or it is judged out of scope.

### Drafts

`data/paper-claims/_drafts.json` holds records that are written but not public. It is not loaded and not in git. A record goes there for one of two reasons, and `draft_note` says which:

- The day's limit of five new records was reached. The next daily pass loads it first.
- It should not be published before a person has read it, because it names someone on evidence that needs a human judgement (an anonymised report, a single outlet's identification, a translation the status depends on). Set `"hold_for_person": true`. It stays a draft until a person marks it read on the reading list; the daily pass never marks a record read itself.

A draft is not public, and nothing that names it may be: the repo is public too. Do not write a draft's slug, its subject's name or its source into any other file under `data/`. The checker's results and read marks for drafts are kept in `_drafts-state.json`, outside git, and move to the committed files by themselves once the record is published. `bin/watchmen commit-records` refuses to commit a file that names a draft.

When in doubt whether a new record that names a person is safe to publish, make it a draft with `hold_for_person`. A day's delay costs nothing; a wrong public statement about a named person does.

### A person's read

Records are written by AI research agents, so two checks sit on top of them:

- **The quote checker** (`bin/watchmen verify-claims`) confirms that the words a status rests on are at the address given. It says nothing about whether the status is right. Results are in `data/paper-claims/_quote-checks.json`. Where a page refuses a plain fetch it tries the journal's own API (eLife) and the Internet Archive's copy, and says which it read.
- **The reading list** is the `/review` page of the live preview (`bin/watchmen review` prints the same list). It shows every record with what it claims, whom it names, the quote its status rests on and the checker's result, drafts first, then records the checker or a wording check flagged, then the rest. A person presses a button to record that they read a record as it is worded now (`_read.json`), or writes a sentence saying what is wrong (`_review-notes.json`, not published), which reaches the next daily pass as `person_notes`. A record whose wording changes after it was read comes back onto the list.

Only a person marks a record read. An agent never runs `bin/watchmen mark-read` on its own.

`scope: "set"` is for many papers flagged together (an audit that lists 500 papers): `paper` is `null`, `papers_count` and `papers_list_url` are filled, and `institutions` may be empty. A paper from such a set gets its own record once someone has answered for it specifically (an author statement, a journal notice, a correction of the listing).

## Adding a site

Add an entry to the right file in `data/seed/` (fields: `slug`, `name`, `org`, `category`, `homepage`, `probe_url`, `expect`, `alt_probe_url`, `alt_expect`, `status_page`, `why`), then `bin/watchmen import` and `bin/watchmen check --only <slug>`. `expect` is a short string the healthy page contains and an error page would not. `alt_probe_url` is an API or feed of the same service for when the page itself is gated; `robots.txt` does not count as proof the site is up.

## Publishing

The public site is https://watchmen-research.michaelcummings.co. It is static files:
`bin/watchmen export` renders every page into `site/`, and `bin/watchmen publish` does
that and then uploads the folder to Cloudflare (a Worker named `watchmen-research` that
serves static assets and runs no code; settings in `wrangler.jsonc`). Publish runs
after each check (the systemd unit) and near the end of the daily pass, which then
pushes the day's record changes to the public repo (`bin/watchmen commit-records`), so
the site and the repo move together without anyone in the middle. Nothing on this
machine is reachable from the internet, and the site stays up when this machine is off
(the pages then say the check is late). `bin/watchmen serve --static site` shows exactly
what the host will serve.

- The Cloudflare API token and account ID live in `~/.config/watchmen/cloudflare.env`
  (mode 600, outside the repo). Never print the token, commit it, or put it in a report.
  `bin/watchmen publish` refuses to run if that file is readable by other users.
  The token is named `watchmen-` plus this machine's name on Michael's personal Cloudflare account, made
  2026-12-31, and **expires on 2028-01-01** (the `WATCHMEN_TOKEN_EXPIRES` line in that
  file). Publish prints a warning from 30 days before. Only Michael can make a new one.
- Two things about the public address come from the `michaelcummings.co` zone, not from
  this repo: Cloudflare puts its managed block in front of our `robots.txt` (search
  engines allowed, AI-training crawlers disallowed), and a redirect rule named
  "Watchmen: http to https" (made 2026-12-31) sends `http://` requests for this one
  hostname to `https://`. The publish token cannot change either.
- `"publish": false` in `data/site.json` stops all uploads without touching the timer.
- The repo is public (https://github.com/michaelcummings/watchmen), so everything in
  it is published too: the same "nothing private" rule applies to code, comments and
  commit messages as to pages.
- `commit-records` commits only the record paths, only on `master`, and never forces a
  push. It refuses a file that contains this machine's name, a home path, a private
  address or the slug of an unpublished draft. If GitHub has commits this machine lacks it rebases onto them first; if that
  conflicts it stops, keeps the local commit and says so. Code changes are not its job:
  they go through a branch and a pull request when Michael asks for them. Commits use
  the address in `commit_email` in `data/site.json`.
- Corrections, replies and comments arrive as GitHub issues (the floating card on every
  page links there, beside the X account in `data/site.json`). The daily pass does not
  read issues yet; a person does.

Rules for anything that ends up on a page:

- **The site is a daily snapshot and must say so.** Every page carries the line "Updated once a day, not live" with the time of the last check. Never print a relative time ("3 hours ago") from the server: use `when()`, which prints the date and lets the browser add how long ago. If the last check is older than `stale_after_hours`, the browser turns that line into a warning.
- **Label durations.** A response time is "answered in 0.4 s", never a bare "0.4 s" that reads as "seconds ago".
- **Nothing private.** No hostnames of this machine, home-folder paths or private addresses. The checker scrubs addresses from what sites echo back, and the export refuses to finish if one gets through.
- **The check time is fixed in UTC** in `systemd/watchmen-check.timer` and `data/site.json`; change both together.

Fabrication-claim records name real people. The quote checker runs on every new or
changed status (see "A person's read"); on 2026-12-31 it found the quote at the source
for 37 of the 38 public records above `claimed`, the other being a news article behind
a login. That is a check of the words, not of the judgement: `bin/watchmen review` says
how many records a person has read, and the reading list is where they do it.

## Backups

`data/watchmen.db` is the only copy of the history of checks and outages; everything
else is in git. `bin/watchmen backup` writes a compressed, verified copy to
`~/.local/state/watchmen/backups/` (outside the project, so deleting or re-cloning the
project folder does not take the copies with it) and keeps the newest of each of the
last 14 days and of each of the last 24 months. The daily unit runs it before each
upload, and `bin/watchmen status` warns when the newest copy is more than 36 hours old.
To go back: `systemctl --user stop watchmen-web`, `bin/watchmen backup --list`,
`bin/watchmen restore <file|latest> --yes` (the current database is moved aside, not
deleted), then start the preview again. These copies sit on the same disk as the
original: they protect against a damaged or deleted database, not against losing the
machine. That is the job of the host's own backup of this machine.

## Direction

Michael's stated goal (2026-12-27): this becomes a public uptime and issue-reporting
dashboard, and eventually people can sign up to publish findings from their own
AI-assisted checks of the literature. On 2026-12-28 he asked for it to be made ready
to publish as a reference for people tracking higher-education institutions, with
fabrication claims and their statuses, and the same day asked for it to be published on
Cloudflare at watchmen-research.michaelcummings.co with a public repo and corrections
through GitHub. Sign-ups do not exist yet. Published findings will need the same
discipline as records here: a claim, its evidence, its sources, and who made it.
