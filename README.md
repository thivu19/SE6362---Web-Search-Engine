# KWIC Search Engine — SE 6362 Team 2

A KWIC (Key Word in Context) index and search engine built as Parnas Modularization 2 abstract data types, with an incremental circular shift and alphabetizer.

## Run

Requires Node.js 18 or later. There are no npm dependencies.

```bash
npm start
```

Open http://localhost:3000. Set `PORT` to use another port.

Changing settings on the page needs an admin key. The server prints a random key when it starts; set `ADMIN_KEY` to choose your own:

```bash
ADMIN_KEY=my-secret npm start
```

Set `DATA_DIR` to keep the data files somewhere other than `data/` (for example, to run a second server as a remote search engine: `PORT=3001 DATA_DIR=/tmp/kwic2 npm start`).

## Features

- Add lines one per row or separated by `$`, with an optional `http(s)://` URL at the end; invalid URLs are rejected with a reason.
- Two indexing modes: **incremental** (merge new lines into the index) and **initial** (create the whole index in one pass).
- Phrase search, plus **OR / AND / NOT** keyword search that returns URLs (`"quotes"` group a phrase).
- Case-sensitive option, alphabetical or most-frequently-accessed ordering, results per page and page navigation.
- Keyword suggestions while typing and "Did you mean …?" typo correction.
- Delete a stored line with its URL and description.
- Several search engines (this index and remote KWIC servers) run at the same time; their results are combined, and a failing engine does not stop the others.
- Settings (noise words, meaningless symbols, default search preferences, engines) are changed on the page, without code changes.

## Test

```bash
npm test
```

Runs the unit and integration tests in `test/` (Node's built-in test runner).

```bash
npm run test:record
```

Runs the same tests and saves the output, with date and Node version, to `docs/test-results.md` for the report.

## Layout

| Path | What |
| --- | --- |
| `src/kwic/` | One class per ADT: MasterControl, Input, LineStorage, CircularShift, Alphabetizer, Output |
| `src/kwic/` (Phase 2) | Retriever (OR/AND/NOT), Suggester, ResultOrganizer (order + pages), SearchEngines (concurrent engines), AccessLog, Settings |
| `server.js` | Serves the page and a JSON API: `GET /api/search`, `GET /api/suggest`, `GET /api/index`, `POST /api/lines`, `DELETE /api/lines`, `POST /api/access`, `GET`/`PUT /api/settings` |
| `home.html`, `styles.css`, `script.js` | Front end; `script.js` only calls the API and renders the results |
| `test/` | Unit tests per ADT and integration tests through MasterControl |
| `scripts/record-test-results.js` | Used by `npm run test:record` |
| `data/corpus.json` | Seed lines (description + URL) |
| `data/noise-words.json` | Configurable noise-word list |
| `data/settings.json` | Symbols, default search preferences and search engines |
| `data/user-lines.json` | Lines added through the page (created on first add) |
| `data/deleted-lines.json` | Predefined lines that were deleted (created on first delete) |
| `data/access-counts.json` | How often each result URL was opened (created on first visit) |

## Hosting

The site now needs a Node server, so it cannot be opened as a static file or on GitHub Pages. Any Node host works (Render, Railway, Fly.io): use start command `npm start`, and the host sets `PORT`. On hosts with ephemeral disks, added lines last only until a redeploy.
