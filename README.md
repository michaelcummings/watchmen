<img src="assets/icon.svg" width="64" height="64" alt="">

# Watchmen

A reference on the places research lives. Once a day Watchmen checks about 280
publishers, preprint servers, research data repositories and citation services, keeps a
sourced record of what is known about why when one of them is offline, and tracks
public claims that evidence in a paper was fabricated, each with a status: claimed,
acknowledged, likely, proven or disproven.

**Live site: https://watchmen-research.michaelcummings.co**

It is a daily snapshot, not a live monitor. Every page says when the last check ran.

Found something wrong, or named in a record and want your reply on it?
[Open an issue](https://github.com/michaelcummings/watchmen/issues/new/choose). Records
report what was observed and what people have said, each with its source; they do not
decide who is right.

```sh
bin/watchmen import      # load data/seed (sites), data/incidents (outages), data/paper-claims (claims)
bin/watchmen check       # probe every site once, about 10 minutes
bin/watchmen status      # what the last check saw
bin/watchmen todo        # what the daily research pass needs to look at
bin/watchmen export      # write the whole public site as static files into site/
bin/watchmen publish     # export, then upload site/ to the public host
bin/watchmen verify-claims   # check that the quote each claim status rests on is at its source
bin/watchmen review      # which claim records a person has read, and which need a look
bin/watchmen commit-records  # commit the record files that changed and push them
bin/watchmen backup      # keep a dated copy of the check database outside the project
bin/watchmen serve       # live preview on http://127.0.0.1:8790
bin/watchmen serve --static site   # look at the exported files as a host would serve them
```

Needs Node 24 or newer, `curl`, and `chromium` for pages behind a bot challenge. Checking
and building the site need no packages. Publishing uses Cloudflare's `wrangler`
(`pnpm install --frozen-lockfile`) and a Cloudflare API token kept outside the repo.

The records are researched and written by AI agents working to the rules in
[AGENTS.md](AGENTS.md), once a day, and the day's changes are committed here by the same
pass. Every line carries a source and a quote; a script checks that each quote a claim
status rests on is really at its source, and a person reads the records on a private
reading list. Neither check makes a record right, which is why corrections are welcome.

How it works, the record formats, the status rules and the daily routine are in [AGENTS.md](AGENTS.md).

## Licence

The code is MIT; the records and the text of the site are CC BY 4.0, so you can reuse
them with credit. Details, and what the records licence does not cover, are in
[LICENSES.md](LICENSES.md).
