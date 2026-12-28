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
| `data/paper-claims/*.json` | Fabrication claims about papers, each with a status. **Source of truth.** Files starting with `_` are not loaded. |
| `data/site.json` | Settings for the public site: its address, the contact for corrections, the daily check time. |
| `data/org-aliases.json` | The different ways an institution's name is written, mapped to one, so its page gathers everything. |
| `data/watchmen.db` | SQLite. Checks, runs and the outage ledger live only here; sites and records are loaded from the JSON. Not in git. |
| `bin/watchmen` | The command line: `import`, `check`, `status`, `todo`, `export`, `serve`, `render`. |
| `src/probe.mjs` | One HTTP observation and the rules that turn it into a state. |
| `src/browser.mjs` | Headless Chromium for pages hidden behind a bot challenge. |
| `src/check.mjs` | A run: probe, retry, browser pass, API fallback, outage ledger. |
| `src/render.mjs`, `src/render-more.mjs` | Every page as HTML. |
| `src/web.mjs` | The routes, and the live preview server. |
| `src/export.mjs` | The whole public site written as static files into `site/` (not in git). |
| `src/publish.mjs`, `wrangler.jsonc` | The upload of `site/` to the public host (Cloudflare Workers static assets) and the check that the public address serves the new build. |
| `systemd/` | `watchmen-check.timer` (12:00 UTC daily; the check, then the export) and `watchmen-web.service` (live preview on the tailnet, port 8790; the address comes from `~/.config/watchmen/web.env`, which is not in the repo). |

The checker and the pages have no dependencies: Node's built-in `node:sqlite`, `fetch`, `WebSocket`, plus system `curl` and `chromium`. The one package is `wrangler` (a dev dependency, pinned to an exact version in `package.json`), used only by `bin/watchmen publish`; `pnpm install --frozen-lockfile` installs it.

## States

- **up**: the site answered with its own content.
- **down**: a server error, no answer, or a stand-in page saying the site is off.
- **degraded**: a maintenance or trouble notice, or the wrong content.
- **gated**: an anti-bot challenge answered instead, even in a headless browser. We saw nothing, so this is neither up nor down. Never report a gated site as online or offline.

The checker does not solve captchas or disguise itself beyond a normal browser user agent. Keep it that way.

## Daily pass (the scheduled T3 task runs this)

1. `bin/watchmen status`. The timer runs the check at 12:00 UTC. If the last check is more than 6 hours old, run `bin/watchmen check --scheduled` (about 10 minutes).
2. `bin/watchmen todo --json`. It lists four things:
   - `unexplained`: sites in trouble that no live record covers. Re-check each first with `bin/watchmen check --only <slug>,<slug>`: one that answers again was a blip, drops off the list and needs no record. Research the rest.
   - `stale`: live records not reviewed in 20 hours. Look for new statements, restorations and new claims.
   - `recovered`: live records whose sites are all back. Confirm, then set `status: "resolved"` and `ended_at`.
   - `claims_due`: open fabrication claims not looked at for a week, oldest first. Take up to ten a day: has the journal posted a notice, have the authors replied in their own words, has an institution or regulator ruled, has the claimant corrected the listing? Change the status only as the rules below allow, and set `reviewed_at` either way.
3. Research. For more than three items, fan out research subagents (Sonnet for a single site's notice, Opus where sources conflict or claims need weighing) and give each the record format below. Look first at what the site itself says (its error page, status page, the operator's own accounts), then filings, then press, then posts.
4. Look for new fabrication claims and rulings: first the leads in `data/paper-claims/_leads.json`, then the last day's news: Retraction Watch, the US Office of Research Integrity's case summaries, the update logs of the audit groups already on record, and news search. Add at most five new records a day, and only ones in scope (see "Fabrication claims about papers").
5. Write or update the JSON in `data/incidents/` and `data/paper-claims/`, set `reviewed_at` to now, and run `bin/watchmen import`. Fix anything it refuses; a refused record is not shown.
6. Run `bin/watchmen publish`. It rebuilds `site/`, stops if a page would leak something private, uploads the folder to the public host and confirms the public address serves the new build. If it stops or the upload fails, the public site keeps yesterday's copy: say so in the report with the message it printed.
7. Report in a few lines: what went offline since yesterday and its stated reason with the source, what came back, what is still unexplained, and any fabrication claim that is new or changed status, with what the change rests on.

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

`scope: "set"` is for many papers flagged together (an audit that lists 500 papers): `paper` is `null`, `papers_count` and `papers_list_url` are filled, and `institutions` may be empty. A paper from such a set gets its own record once someone has answered for it specifically (an author statement, a journal notice, a correction of the listing).

## Adding a site

Add an entry to the right file in `data/seed/` (fields: `slug`, `name`, `org`, `category`, `homepage`, `probe_url`, `expect`, `alt_probe_url`, `alt_expect`, `status_page`, `why`), then `bin/watchmen import` and `bin/watchmen check --only <slug>`. `expect` is a short string the healthy page contains and an error page would not. `alt_probe_url` is an API or feed of the same service for when the page itself is gated; `robots.txt` does not count as proof the site is up.

## Publishing

The public site is https://watchmen-research.michaelcummings.co. It is static files:
`bin/watchmen export` renders every page into `site/`, and `bin/watchmen publish` does
that and then uploads the folder to Cloudflare (a Worker named `watchmen-research` that
serves static assets and runs no code; settings in `wrangler.jsonc`). Publish runs
after each check (the systemd unit) and at the end of the daily pass. Nothing on this
machine is reachable from the internet, and the site stays up when this machine is off
(the pages then say the check is late). `bin/watchmen serve --static site` shows exactly
what the host will serve.

- The Cloudflare API token and account ID live in `~/.config/watchmen/cloudflare.env`
  (mode 600, outside the repo). Never print the token, commit it, or put it in a report.
  `bin/watchmen publish` refuses to run if that file is readable by other users.
- `"publish": false` in `data/site.json` stops all uploads without touching the timer.
- The repo is public (https://github.com/michaelcummings/watchmen), so everything in
  it is published too: the same "nothing private" rule applies to code, comments and
  commit messages as to pages.
- Corrections, replies and comments arrive as GitHub issues (the floating card on every
  page links there, beside the X account in `data/site.json`). The daily pass does not
  read issues yet; a person does.

Rules for anything that ends up on a page:

- **The site is a daily snapshot and must say so.** Every page carries the line "Updated once a day, not live" with the time of the last check. Never print a relative time ("3 hours ago") from the server: use `when()`, which prints the date and lets the browser add how long ago. If the last check is older than `stale_after_hours`, the browser turns that line into a warning.
- **Label durations.** A response time is "answered in 0.4 s", never a bare "0.4 s" that reads as "seconds ago".
- **Nothing private.** No hostnames of this machine, home-folder paths or private addresses. The checker scrubs addresses from what sites echo back, and the export refuses to finish if one gets through.
- **The check time is fixed in UTC** in `systemd/watchmen-check.timer` and `data/site.json`; change both together.

Fabrication-claim records name real people. Every status above `claimed` was checked
against its quoted source on 2026-12-28 (the quote was found at the URL for all 29), but
no person has read every record; a new record should be read by one when it can be.

## Direction

Michael's stated goal (2026-12-27): this becomes a public uptime and issue-reporting
dashboard, and eventually people can sign up to publish findings from their own
AI-assisted checks of the literature. On 2026-12-28 he asked for it to be made ready
to publish as a reference for people tracking higher-education institutions, with
fabrication claims and their statuses, and the same day asked for it to be published on
Cloudflare at watchmen-research.michaelcummings.co with a public repo and corrections
through GitHub. Sign-ups do not exist yet. Published findings will need the same
discipline as records here: a claim, its evidence, its sources, and who made it.
