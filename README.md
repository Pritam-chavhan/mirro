# Mirro

A realtime collaborative whiteboard with an AI facilitator. Many people edit one infinite canvas at once,
offline edits merge when you come back, and a facilitator groups sticky notes into themes, turns a sentence
into an editable diagram, and summarises the board into action items.

[![Watch the film: every feature in 2:59](docs/film.jpg)](https://mirro-board.vercel.app/watch)

**[Watch the film](https://mirro-board.vercel.app/watch)** (2:59, with chapters; the file is in this repo at
[`apps/web/public/video/mirro-tour.mp4`](apps/web/public/video/mirro-tour.mp4)). The AI answers in it are
real Gemini answers from the live site, replayed so the recording could be timed, as the captions say.

**Live:** https://mirro-board.vercel.app · **API:** https://mirro-server-6qcr.onrender.com/health

Built for India AI Open, Round 2 (Full Stack, Scale).

## Test logins

Nothing to register for:

* **As a person:** open https://mirro-board.vercel.app, type any name and press *Start a board* (or make an email account
  under *Create account*).
* **As all four roles:** `curl -X POST https://mirro-board.vercel.app/api/eval/session` returns a new board with an owner,
  an editor, a commenter and a viewer. Open `https://mirro-board.vercel.app/b/<board_id>?token=<any of the four tokens>`,
  each in its own browser profile or incognito window, to be that person.

## Feature status

| Brief | What | Status |
| --- | --- | --- |
| M1 | Auth, workspaces, boards, four roles enforced on the server, share links | done, live |
| M2 | Infinite canvas, shapes, stickies, text, connectors, frames, select / move / resize, per-user undo and redo | done, live |
| M3 | CRDT sync, live cursors with names, 10+ editors, reconnect and offline merge | done, live |
| M4 | Snapshot compaction, version history with restore, 2,000 objects under 2 s | done, live |
| M5 | Comments and @mentions on objects, with notifications | done, live |
| M6 | AI: cluster notes, text to diagram, summary with action items; async, synced, undoable | done, live (Gemini) |
| G1 | Export to PNG, SVG and PDF; templates | done, live |
| G2 | Smooth panning at 2,000 objects | done, live |
| Bonus | Voice to sticky notes | done, live; uses the browser's speech recognition, so Chrome, Edge or Safari |
| Bonus | AI "critique my design" that leaves comments | done, live (Gemini) |
| Bonus | Two server instances over Redis pub/sub | done, live |

**Known limits:** everything runs on free tiers, so heavy use can hit Gemini's request limit; the AI then falls back to
simple local rules and the message says so. Mermaid import reads `flowchart` diagrams only.

## What's in it

| | |
| --- | --- |
| Workspaces and roles | email or one-click guest sign-in; workspaces with invite links and members; boards with owner / editor / commenter / viewer enforced on the server (REST *and* websocket), share links per role, live role changes |
| First visit | a welcome on the home page with the film and nine features (each one plays its part of the film); **Show me around** makes a practice board and points at every button in turn, and the board stays usable while it does; people who arrive on someone else's board are offered the tour instead; it's always behind `?` |
| Canvas | infinite pan and zoom, sticky notes, rectangles, ellipses, text, connectors, frames; select, marquee, move, resize, multi-select; per-user undo/redo; copy, paste, duplicate, nudge; moving a frame carries its contents; snapping to other objects' edges and centres with alignment guides (Alt to place freely); `?` opens a shortcut sheet |
| Realtime | Yjs CRDT over our own websocket provider, live cursors with names, everyone's selection shown in their colour; text merges character by character, so two people can type in the same note at once |
| Offline | edits are kept in IndexedDB and merged on reconnect, and a board can be reopened with no connection at all; a "go offline" switch on the status pill to demo it |
| Persistence and history | Postgres snapshot + incremental update log with compaction; autosaved and named versions; restore as a forward edit |
| Comments | threads on objects or the board, @mentions with an autocomplete, replies, resolve, notifications with a bell and live toasts |
| AI facilitator | cluster selected notes into labelled frames, text to diagram, board summary with action items; async with progress, lands as a CRDT edit, Ctrl+Z for the requester and "revert for everyone" |
| Mermaid import | paste a Mermaid `flowchart` onto the canvas (or into the panel) and get editable shapes and connectors, laid out by the same code as the AI diagrams; no AI, so instant and offline |
| Good to have | export to PNG, SVG and PDF; retro, user journey and system design templates; smooth at 2,000 objects |
| Facilitation | **Present**: everyone's screen follows the presenter (they can opt out with one click); click any avatar to follow that person's view; shared countdown timer (stores an end time, not ticks, so late joiners and reconnects are exact) and dot voting with hidden votes until reveal; the AI summary ranks action items by votes |
| Bonus | voice to sticky notes, "critique my design" (AI leaves review comments on your shapes), **two server instances live**, synced with Redis pub/sub (free Render Key Value) |

## Running it locally

Needs Node 22 and Postgres.

```bash
npm install
cp .env.example apps/server/.env   # or export the variables
createdb mirro

npm run dev -w apps/server         # API + sync on :4000
npm run dev:worker -w apps/server  # AI worker
npm run dev -w apps/web            # http://localhost:5173
```

Without `GEMINI_API_KEY` the facilitator still works using local fallbacks (keyword grouping, an
`A -> B -> C` diagram parser) and says so in the job message.

## Tests

```bash
EVAL_HOOKS=1 npm run start:all -w apps/server &   # tests run against a live server
npm test
MIRRO_URL=https://mirro-server-6qcr.onrender.com npm test   # or against the deployment
```

What they cover (`apps/server/test`):

* 12 editors adding notes at the same time: every copy ends up identical
* 6 websocket clients and 60 parallel REST writes on one board: nothing lost, all replicas identical
* two people editing different fields of the same object at once: both edits survive
* two people typing in the same note at once: both keep their words (server test and a two-browser test)
* a client goes offline, edits, reconnects: everything merges
* viewer/commenter can't write over REST, and a viewer's websocket writes are dropped by the server
* PATCH only changes the fields it sends
* workspace invites, removing people (their open tab is disconnected at once), the last owner can't leave
* typed @names count as mentions, replies notify the person who started the thread
* text edits land at the caret, never split an emoji, and give the right text for 5,000 random edits
* clustering twice replaces the first run's frames
* restoring a version reaches a connected client live
* a 2,000-object board syncs to a fresh client in under 2 s
* AI: clustering end to end (applied, visible to a client that didn't ask, reverted for everyone), text to
  diagram, a diagram asked for over existing notes landing beside them, the layout and repair logic, and a
  rate-limited Gemini model handing over to the next one

Browser tests (`apps/web/e2e`, Playwright) drive the real app with up to six people at once: six browsers adding
notes together while the API writes 30 more (every note arrives, everyone stays live), live notes
and presence, AI clustering appearing for everyone and Ctrl+Z removing it, hidden dot votes until reveal,
presenting, Mermaid paste and undo, a viewer getting no editing tools, reopening a board offline, workspace
invites, two-finger pan and zoom, and the first-visit tour (all twelve steps, always on screen).

```bash
npm run e2e -w apps/web     # needs the server and web dev servers running
```

CI runs typecheck, the server suite against a Postgres service, the web build and the browser tests on every
push; a second workflow runs the server suite against the live deployment.

## Test hooks

Enabled with `EVAL_HOOKS=1` (on in the deployment):

```
POST  /api/eval/session                 -> { board_id, owner_token, editor_token, commenter_token, viewer_token }
GET   /api/boards/:board_id/objects     -> { objects: [{ id, type, x, y, w, h, text, ... }] }
POST  /api/boards/:board_id/objects     { type, x, y, w, h, text } -> { id }
PATCH /api/boards/:board_id/objects/:id { any of the fields }
```

All with `Authorization: Bearer <token>`. They write into the same `Y.Doc` as the canvas, so open browsers
see the change in the same tick.

* **Base URL:** the live link itself, `https://mirro-board.vercel.app` (Vercel proxies `/api` and `/health` to
  the server). The server's own address, `https://mirro-server-6qcr.onrender.com`, works too.
* **Opening a board in a browser as a test user:** `https://mirro-board.vercel.app/b/<board_id>?token=<token>`
  signs that user in and opens the board (the token is then removed from the address bar).
* The API is forgiving: numbers may be sent as strings, unknown fields are ignored, and a connector with no
  `from`/`to` is drawn as a free line from `(x, y)` to `(x + w, y + h)`.

## Deployment (all free tiers)

| piece | where |
| --- | --- |
| web | Vercel (`apps/web`) |
| sync/API servers + AI worker | Render free web service running a small balancer, **two server instances** and the worker as separate processes (`src/launch.ts`, `render.yaml`) |
| Redis | Render Key Value, free, pub/sub between the two instances |
| Postgres | Supabase, through the **session** pooler: `LISTEN/NOTIFY` doesn't work through a transaction pooler |
| keep-awake | the server pings its own public URL every 10 minutes (Render counts that as traffic), with a GitHub Actions ping as backup, so the free instance never cold-starts during a test |
| AI | Gemini (3.5 Flash-Lite, with 3.1 Flash-Lite and 3.5 Flash as fallbacks), free tier |

## Things that broke, and what I changed

* **PATCH reset sizes.** My first PATCH schema was `createBody.partial()`. Zod still applies `.default()`
  inside `.partial()`, so `PATCH {x: 50}` also set `w: 160, h: 100, text: ''`. The test suite now has a
  case for it and the PATCH schema has no defaults at all.
* **The worker beat the server to the database.** On the first deploy, the AI worker process started a few
  seconds before the server had created the tables, crashed on `relation "ai_jobs" does not exist`, and only
  came back because `launch.ts` restarts crashed processes. The worker now runs the same migration itself; the
  migration takes a Postgres advisory lock, so two processes migrating at once is safe.
* **Slow first open on the live server.** Measured from a browser in India, a 2,000-object board took 4.5 s
  to open right after a deploy. Three causes stacked: the page waited for `GET /boards/:id` before even
  opening the websocket, the Postgres pool closed idle connections after 10 s so the first request paid
  for new TLS connections to the Supabase pooler, and every create sorted the whole board to find the
  top z-key. After fixing all three: 1.4 s for a cold board, 0.6 s warm.
* **A vote disappeared.** Votes were first stored as a nested map per note. When two people cast the very
  first vote on the same note at the same moment, both created that note's map, one replaced the other,
  and a vote was silently lost. A two-client test caught it. Votes are now one flat key per (note, voter),
  so concurrent votes never touch the same key. The same trap applies to any CRDT "create the container if
  missing" pattern, which is why board objects use random ids.
* **The server fell asleep.** One live test run failed with an HTML error page instead of JSON: Render had
  put the free instance to sleep and the tests hit it while it was waking up. The GitHub Actions keep-alive
  should have prevented that, but scheduled workflows on a brand-new repo were skipped for hours. The server
  now pings its own public URL every 10 minutes, which Render counts as traffic.
* **Two instances, four new bugs.** Turning on the second instance made the tests find: (1) a PATCH right
  after a POST could reach the other instance before Redis relayed the create, so REST now goes to the board's
  home instance; (2) a board opened on a "cold" instance could briefly miss the other's unflushed edits, so
  loading now waits for a catch-up from peers; (3) compacting from the in-memory doc could delete an update
  the other instance had saved but not yet relayed, so compaction now reads only the database; (4) three
  processes with default pools would open ~33 Postgres connections against the free pooler's ~15, so pools
  are sized per process. Then a fifth, found by timing the live site: with one board's websockets spread over
  both instances, each instance had to load every board, and a 2,000-object board took 2.7 s to open on the
  free tier's small CPU. Boards now have a home instance (by id) for REST and websockets: 0.6 s again, and the
  tests pin clients to each instance to keep proving the Redis path, including against the live site.
* **Two people typing in one note.** Text was first a plain string, so the last person to type won and the other
  lost their words. It's now a `Y.Text` with minimal-diff updates. The first try at keeping cursors in place
  shifted plain indexes, and two people typing at the end of a note got interleaved letters ("paplanrty"),
  which a browser test caught; cursors are now Yjs relative positions anchored to the character on their left.
* **The AI was quietly offline.** Checking the live site as an examiner would, the clustering said
  "(offline grouping)". The worker logs showed Google had retired `gemini-2.5-flash` for new API keys (404), so
  every request had fallen back to the local heuristics without anyone noticing. The fallback now logs why,
  and the worker tries a short list of current models (`gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite`,
  then `gemini-3.5-flash`), remembering whichever works.
* **The sticky tool lost what you typed.** Picking the tool and clicking the board opened an editor, and the
  browser's own mousedown then moved focus away and closed it. Double-click worked, and every test used
  double-click. There is now a test for each way of adding text.
* **A crashed server slowed its boards down for good.** Its id stayed in the Redis list of who holds a board, so
  every later load waited 3 s for an answer that couldn't come. Instances now renew a key that expires.
* **"Undo" on an AI design review did nothing.** The job's inverse covered board objects but not the comments it
  had left. It now records those too (a comment someone replied to is kept).
* **One offline note in ten went missing under load.** The new "reopen offline" browser test failed about 10% of the
  time when run 40 times in parallel. While offline, every reconnect attempt put the "Loading board" cover over the
  canvas for a moment and swallowed the click. It now shows only when there is nothing to show. The same runs also
  caught a connection attempt that hung as the network came back; attempts now time out, and a silent line is
  detected and replaced.
* **"plan" came out as "lanp ".** When two people started a word at the same spot, both words began with a space, and
  comparing the old and new text can't tell which space is the new one. The edit was credited to the wrong side and the
  caret drifted into the other person's word. The caret position settles it, so the diff now uses it (about 1 run in 5
  failed under load before, none in 73 after). The same change stops an edit from splitting an emoji in half.
* **Clicking a template too early did nothing.** The dashboard ignored the click until the workspace list had
  loaded. A browser test that clicks faster than a person found it.
* **Share dialog froze in headless Chrome.** `await navigator.clipboard.writeText()` never resolves when the
  permission prompt can't show. The link list now refreshes first and the clipboard is fire-and-forget.
* **The diagram landed on the notes.** Reviewing the live site as an examiner would, I asked for "the architecture
  of a URL shortener" on a board that already had eight notes. The diagram was laid out around the middle of my
  screen, which was where the notes were, so it covered them. The server now checks before applying: if new AI
  content would overlap anything, the whole group moves to the nearest clear side of the board, and the asker's
  view follows it. Clustering is exempt, since its frames are meant to wrap the notes.
* **A summary with no action items.** The same review got a good three-sentence summary and an empty action list,
  on a board full of notes like "Checkout fails on Safari". The schema allowed an empty list, so Gemini sometimes
  returned one. It now has to give 1 to 8 next steps, and an empty list counts as a bad answer and is retried.
* **The AI echo.** Clients applied AI updates and then sent them straight back to the server. Harmless (Yjs
  ignores duplicates), but every AI result crossed the network twice. The provider now skips echoing remote
  and AI origins.

## Repo layout

```
apps/server     Express API, websocket sync, persistence, AI worker
  src/sync        rooms, websocket handling, Postgres storage, Redis bus
  src/routes      REST endpoints
  src/ai          Gemini client, clustering, text-to-diagram, summary, critique
  src/worker      the job runner
apps/web        React app
  src/canvas      controller (input), renderer (Canvas2D), scene mirror, geometry
  src/sync        websocket + IndexedDB provider
  src/ui          panels, toolbar, dialogs
packages/shared  board object model, roles, protocol, votes/timer, graph layout, Mermaid parser
```

## AI usage log

I used Claude as a coding assistant throughout, for code, tests and docs, as the contest allows.

* **How I checked it:** automated tests (locally, in CI and against the live site), two- and three-person browser tests, and
  using the live app.
* **Where it was wrong:** a PATCH that reset other fields, a vote that got lost, and a retired Gemini model. All are under
  "Things that broke".
* **Where the product doesn't trust AI:** Gemini never picks coordinates, its answers are validated, and every result can
  be undone.
