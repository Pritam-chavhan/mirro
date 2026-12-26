# Mirro architecture

```
 browser (React + Canvas2D)                     Postgres (Supabase)
 ┌──────────────────────────┐                  ┌───────────────────────────┐
 │ Y.Doc  ◄── IndexedDB      │   ws /sync/:id   │ board_snapshots           │
 │ UndoManager (per user)    │◄───────────────► │ board_updates (append log)│
 │ Awareness (cursors, sel.) │                  │ board_versions            │
 └──────────────────────────┘                  │ comments, notifications   │
            │ REST /api                         │ ai_jobs  (queue)          │
            ▼                                   └───────────▲───────────────┘
 ┌──────────────────────────┐   LISTEN/NOTIFY               │
 │ sync + API server (Node) │◄──────────────────────────────┤
 │  rooms: one Y.Doc/board  │                               │
 │  roles checked here      │        ┌──────────────────────┴──┐
 └───────────▲──────────────┘        │ AI worker (Node)         │
             │ Redis pub/sub          │  claims jobs, calls      │
             ▼ (only with 2+ inst.)   │  Gemini, writes a plan   │
     other server instances          └─────────────────────────┘
```

Five pieces, as the brief asks: web client, realtime sync server, persistence, an API, and an async AI worker.
The API and the sync server are one process on purpose: the REST endpoints write into the same in-memory
`Y.Doc` the websockets read from, so "the test hooks must go through the same CRDT as the canvas" is true
by construction, not by keeping two things in step.

## The data model

A board is one `Y.Doc`. Inside it, `doc.getMap('objects')` maps object id to a nested `Y.Map` of fields
(`type, x, y, w, h, text, color, z, from, to`). `text` is a `Y.Text`, so text merges character by character.

Why a nested map per object instead of one JSON value per object: two people editing the *same* sticky
at the same time. If Asha drags it while Ravi retypes it, the doc gets `x/y` from Asha and `text` from
Ravi. With a JSON value, one of them would overwrite the whole object and the other edit would vanish.
`test/realtime.test.ts` has a test for exactly this.

Draw order is a fractional index string (`z`). "Bring to front" picks a key after the current top, so two
people reordering at once never need to renumber everything. Frames are always drawn first since they are
backgrounds.

## How a conflict resolves

Yjs is an operation-based CRDT. Every insert gets a unique id `(clientID, clock)`. For a map key, each
`set` is an item linked into that key's history. When two clients set the same key concurrently, both
items exist; every replica picks the same winner by a deterministic rule (the item from the client with the
higher clientID wins among concurrent ones). No server decides, there is no lock, and replicas that have
seen the same set of updates are identical. Our test makes 6 clients and 60 REST calls write at once, then
checks all replicas are byte-for-byte equal.

So the conflict rules in Mirro are:

| Concurrent edits | Result |
| --- | --- |
| Different fields of one object (move + retype) | both kept |
| Same field of one object (two people drag it) | one value wins, the same on every screen |
| Delete vs edit | the delete wins (the object's map is gone) |
| Creates anywhere | all kept, ids are random so they never collide |
| Two people typing in the same note | every character kept: `text` is a `Y.Text` |

**Text.** The first version stored text as a plain string, so two people typing in one sticky resolved
last-writer-wins and one lost their words. Now:

* Every change to text, from the editor or a REST PATCH, is turned into the *smallest* edit (keep the common
  start and end, replace the middle) and applied to the `Y.Text`. A whole-string replace would delete what the
  other person typed in the same moment.
  When the typed letter equals its neighbour the two strings alone can't say where the edit was, so the editor also
  passes the caret position.
* The open editor shows the other person's characters as they type.
* The cursor is stored as a Yjs **relative position** ("just after this character"), not an index. With plain
  indexes, two people typing at the end of a note got interleaved letters ("paplanrty"); a browser test
  caught it. Anchored to the character on its left, each cursor stays at the end of its own word.
* REST still reads and writes `text` as a plain string; boards saved before the change are upgraded on their
  first edit.

## Facilitation state

Dot votes and the timer live in the same doc as the objects:

* `votes`: one key per `noteId|userId` → dots. Concurrent votes write different keys, so they never conflict.
  (A nested map per note lost votes when two people created it at the same time; see README.)
* `session.timer`: `{ endsAt, pausedLeft }`. An absolute end time instead of a ticking counter, so there is
  no per-second traffic and anyone joining or reconnecting shows the right time at once. Clients correct
  for their own clock using the server time from `/health`.
* While voting is open each person sees only their own dots, to avoid anchoring on what's already winning.
* Votes are not on the undo stack on purpose: Shift+click removes a dot.
* The AI summary receives vote counts with each item and orders action items by them.
* **Follow and present** use awareness only (never stored): each client publishes the rectangle it is
  looking at. Following copies that rectangle into your camera, scaled to fit your window. "Present" sets a
  `spotlight` flag in your awareness; everyone else auto-follows unless they've waved it away. Any pan or
  zoom of your own stops following, so you never fight the presenter's camera.

## Sync protocol

`/sync/:boardId?token=…` speaks y-protocols with two extra message types:

| tag | direction | payload |
| --- | --- | --- |
| 0 SYNC | both | y-protocols sync (step 1, step 2, update) |
| 1 AWARENESS | both | cursor, name, colour, selection |
| 2 EVENT | server → client | JSON: comment added, mention, AI progress, restore, role change |
| 3 AI_UPDATE | server → client | requester id, job id, Yjs update |

On connect the client sends its state vector (step 1); the server answers with what the client is missing
(step 2) and its own state vector; the client sends back what the server is missing. That one handshake is
also the whole reconnect story: offline edits are just updates the server hasn't seen yet.

**Permissions on the socket.** Viewers and commenters get step 1 answered (they can read) but any step 2
or update they send is dropped by `Room.handleMessage`. The client hides the tools too, but the server
doesn't trust that. If an owner changes someone's role, the live socket picks it up without reconnecting.

## Offline and reconnect

The client writes every update to IndexedDB (`y-indexeddb`) as well as the socket. If the network drops,
editing continues against the local doc and the status pill says "Offline, saving locally". The provider
reconnects with exponential backoff plus jitter (so a server restart isn't hit by every client in the same
second), and the normal handshake merges both directions. Closing the tab while offline is fine: the edits
are in IndexedDB and go up next time the board opens. Reopening works too: a
small service worker (`apps/web/public/sw.js`) keeps the app's own files, and the board page falls back to its
saved copy when the API can't be reached. The local copy is per person, so on a shared computer nobody
inherits someone else's unsynced edits, and it's deleted when access is removed. There's a "go offline" toggle on the status pill so
this can be shown without pulling a cable.

## Storage: snapshots plus incremental updates

```
board_snapshots(board_id, data, upto_id)     one row per board
board_updates(id bigserial, board_id, data)  append-only log after the snapshot
```

* Updates from a room are buffered for 250 ms, merged with `Y.mergeUpdates` and written as one row.
  During a drag that's ~4 rows a second instead of 60.
* Every 300 rows the room compacts: read the current max update id, encode the full doc, upsert the
  snapshot with `upto_id = that id`, delete updates `<= that id`. Rows appended while this runs have a
  higher id, survive the delete, and are replayed on the next load. Because Yjs updates are idempotent and
  commutative, applying an update that's also inside the snapshot is harmless, so there is no race to lose
  data in.
* Loading a board is one snapshot read plus at most ~300 small rows. A 2,000-object board is ~120 KB and
  syncs to a fresh client in well under a second (`performance` test).
* When the last person leaves, the room flushes, compacts and unloads after a minute.
* If a write fails the batch goes back in the buffer and is retried; we never drop an update.
* On SIGTERM (deploys) every room flushes before the process exits.

## Version history and restore

Versions are full doc snapshots in `board_versions`: autosaved every 10 minutes while a board changes, saved
by hand, and saved right before any restore. Restore is not a rewind. The server loads the old version into
a scratch doc, diffs it against the live doc, and writes the difference as one normal transaction. So
everyone sees it live, an offline client's edits still merge on top later, and a restore can itself be
restored away. Named versions are kept; autosaves are pruned to the latest 30 per board.

## The AI facilitator

```
editor clicks "Cluster"            ai_jobs row (queued)              worker
POST /boards/:id/ai  ──────────►   input = snapshot of the  ──────►  claims with FOR UPDATE SKIP LOCKED
                                   selected notes                    calls Gemini (JSON schema)
                                                                     validates with zod, repairs
                                                                     writes plan, NOTIFY ai_ready
sync server ◄──────────────────────────────────────────────────────┘
  applies the plan in ONE transaction, origin = {ai, jobId, requestedBy}
  stores the inverse, broadcasts AI_UPDATE + progress events
```

* **Async with progress.** The worker updates `progress` and `NOTIFY ai_progress`; every server instance
  relays that to its sockets. The panel shows a progress bar for everyone on the board.
* **The worker never touches the live doc.** It only produces a plan (`create[]`, `patch[]`, `comments[]`).
  The sync server applies it. So the worker can crash, be slow, or run on another machine without any risk
  to realtime editing.
* **It lands as a normal CRDT edit.** Everyone's canvas updates through the same path as a human edit.
* **Undoable for everyone.** Two layers:
  1. The person who asked gets the update tagged as `AI_UPDATE` with their user id. Their client applies it
     with the `MY_AI` origin, which their `Y.UndoManager` tracks. Ctrl+Z removes the AI's work, and only
     the AI's work, not someone else's edits that happened meanwhile (Yjs undo is selective by origin).
  2. Everyone else, or anyone later, can press "Revert for everyone". When the server applied the job it
     stored an inverse (ids it created, previous values of fields it changed). Revert replays that as a new
     transaction. Objects deleted since are skipped instead of resurrected.
     Clustering the same notes again removes the earlier run's emptied frames, and the inverse puts them back.
* **The model never does geometry.** For text-to-diagram Gemini returns nodes and edges only; a small layered
  layout (longest-path ranks, barycentre ordering) places them. For clustering it returns note ids per theme;
  we lay out frames and move the notes. LLMs are unreliable with coordinates and this keeps output tidy and
  deterministic.
* **It never lands on top of your work.** A diagram is laid out around the middle of the asker's screen, which may
  already be full of notes. Before applying a plan that only adds things, the server checks it against the live
  board; if the new group would overlap anything, all of it moves to the nearest clear side (right, below, left or
  above), keeping its shape (`src/ai/place.ts`). Clustering is exempt: its frames are meant to wrap the notes.
* **A summary always ends in next steps.** The response schema asks for 1 to 8 action items, so an empty list is a
  bad answer and gets retried, like any other answer that doesn't validate.
* **One layout, two front doors.** The graph layout lives in `packages/shared/src/layout.ts`. The worker
  feeds it Gemini's nodes and edges; the browser feeds it a parsed Mermaid flowchart
  (`packages/shared/src/mermaid.ts`). Same look, same editable result, and Mermaid needs no network.
* **Models come and go.** The worker keeps a short list of Gemini models and uses the first that answers,
  remembering it; a 404/400/403 or a zero free-tier quota moves it to the next one. (Google retired the first
  model we used for new keys, and the AI silently ran on the fallback until a live check caught it.)
* **Free tier reality.** Gemini's free tier allows a few requests a minute, per model. The worker runs 2 jobs
  at a time; a 429 that names the free tier (or a second 429 in a row) means that model's minute is used up, so it
  sits out for 60 s and the next model on the list answers (each has its own quota). Only if no model answers does it fall back
  to local heuristics (keyword grouping, an `A -> B -> C` parser) and say so in the job message. The feature
  degrades instead of failing.
* Jobs stuck in `running` for 3 minutes (worker died) go back to `queued`. Results that finished while no
  server was listening are applied at startup.

## Two server instances over Redis (bonus, running live)

```
                    ┌──────────── one free Render container ─────────────┐
 browsers ──wss──►  │ launch.ts balancer ──► server-1 ─┐                 │
 tests ──https──►   │   (by board id,     ──► server-2 ─┤◄─ Redis pub/sub ┼──► Render Key Value (free)
                    │                        AI worker ─┘                 │
                    └──────────────────────────────┬─────────────────────┘
                                                   ▼  Postgres (Supabase)
```

* Production runs **two separate server processes** (own memory, own rooms, own sockets) behind a tiny
  balancer in `launch.ts`. Each board has a home instance (hash of its id) and its REST calls and websockets
  go there, so boards are spread across instances and each stays warm on one. `/health` alternates between
  instances, and `?instance=N` pins a connection to a specific one.
* Any client can still be on any instance (a real load balancer may not route by board, an instance may
  restart and its clients reconnect elsewhere), so Redis keeps them in sync regardless. The test suite pins
  one client to each instance, in CI and against the live deployment, and checks they converge.
* Why not spread one board's websockets round-robin? That was the first version. It worked, but on the free
  tier's tiny CPU every board had to be loaded and kept by both instances, and a 2,000-object board took
  2.7 s to open instead of 0.6 s, breaking the 2-second requirement.
* Each room subscribes to `mirro:board:<id>`. Updates, awareness, events and role changes are published with
  the instance id and applied by the other instance. Only the instance that produced an update writes it to
  Postgres; the other just applies and relays it.
* **Why REST must be routed by board:** without it, "POST an object, then PATCH it" could land on two
  instances a few ms apart and the PATCH would 404 before Redis relayed the create. The test suite caught it.
* **Catch-up on load.** Instances record which boards they hold in a Redis set. When an instance opens a
  board another instance holds, it reads Postgres, then publishes a `hello` with its state vector and waits
  for the holder's `catchup` reply with anything not yet flushed, before serving the board. If nobody else
  holds it, there's no wait. Each instance also renews an "alive" key every 15 s, so one that crashed without
  cleaning up is ignored after 45 s instead of making its boards wait forever. (A fixed 250 ms wait was the first version; on the free tier's small CPU the
  holder could still be busy applying a 2,000-object write, and a client saw the board empty for a moment.
  The live test suite caught it.)
* **Compaction reads only the database** (snapshot + rows ≤ max id, merged in a fresh doc, under a per-board
  advisory lock). Encoding the in-memory doc, as the first version did, could drop an update the other
  instance had already written but that hadn't arrived over Redis yet.
* AI results are applied exactly once: `update ai_jobs set status='applying' where status='ready'` has one
  winner, and the AI update is relayed to the other instance tagged with the requester, so their Ctrl+Z still
  works wherever their socket is.
* Free-tier budgeting: four Node processes in 512 MB (servers are pre-bundled with esbuild and heap-capped;
  ~310 MB after a heavy test run) and 13 Postgres connections under the free pooler's limit (pools of 4/4/2
  plus one LISTEN each).
* CI runs exactly this setup (two instances + Redis) for every push, including a test that connects one
  client to each instance directly.

## Performance at 2,000 objects

* The renderer is Canvas2D, not DOM/SVG. It culls to the viewport, caches text wrapping per
  `(id, text, width)`, and below 35% zoom draws text as grey bars (unreadable anyway).
* `Scene` mirrors the Y.Doc into plain objects incrementally: a transaction only re-reads the objects it
  touched, and only re-sorts when `z` or membership changed.
* Pointer handling lives outside React. Panning never causes a React render.
* Measured in headless Chrome at 1440×900 with 2,000 objects: median frame 16.7 ms, p95 under 19 ms
  while panning, both zoomed out and in.
* Measured on the live deployment from a browser in India (Vercel → Render Singapore → Supabase Singapore),
  2,000 objects: page open to board drawn in 1.4 s when the board isn't in server memory, 0.6 s when it is.
  The page starts the websocket sync in parallel with the board-info request, so a board open costs one
  round trip, not two.
* The first sync of a big board is sent compressed (`MSG.ZIPPED`, above 16 KB): 2,000 objects go from 330 KB to
  62 KB. On a long-distance connection the transfer was half of the load time. The websocket's own compression
  would have done this, but Render's proxy strips it, which the live test showed by printing what was negotiated.

## People: workspaces and boards

* A **workspace** holds boards. Members join with an invite link and can edit every board in it; its creator is the owner.
* A **board** can also be shared on its own, with a link per role. A role set on the board wins over the one
  that comes from the workspace.
* Removing someone takes effect immediately. The server closes their open sockets (on every instance, over
  Redis) and ignores anything still in flight. It sends a `removed` event first, because Render's proxy
  held the close frame back for 20 s in the live tests; the client disconnects itself on that event. Removing a
  workspace member also revokes the invite link they came in with.

## Security notes

* Roles are resolved in one function (`access.ts`) and checked by every route and the socket upgrade.
* A board you can't access returns 404, not 403, so ids can't be probed.
* Mentions are re-checked server-side: you can only notify people who can open the board.
* Zod validates every body; PATCH has no defaults so it can't reset fields you didn't send (this was a real
  bug, see README).
* The eval hooks only exist when `EVAL_HOOKS=1`.

## Trade-offs

What I chose, what it cost, and why I accepted the cost.

| Choice | Instead of | What I gave up | Why it was worth it |
| --- | --- | --- | --- |
| Yjs CRDT, no server arbiter | OT or server-side locking | Two people dragging the same note: one value wins by a fixed rule, not by intent. Deleted items leave small tombstones in the doc | Offline edits and reconnects merge with no extra code, and every replica ends up identical |
| One `Y.Map` per object, `Y.Text` for text | one JSON value per object | More metadata per object | A move and a retype of the same note are both kept; two people typing in one note keep every character |
| API and sync server in one process | separate API service | They scale together | The test hooks write into the same `Y.Doc` the browsers read, so "goes through the same CRDT" is true by construction |
| Buffer writes for 250 ms, compact every 300 rows | write every update | An update can sit in memory for up to 250 ms (flushed on deploys; clients re-send on reconnect) | ~4 rows a second during a drag instead of 60, and a board loads from one snapshot plus a few rows |
| Restore as a diff applied as a normal edit | rewinding the document | Restore does more work | Everyone sees it live, offline edits still merge on top, and a restore can itself be undone |
| Route each board to a home instance | round-robin websockets | One very busy board can't spread across both instances | A 2,000-object board opens in 0.6 s instead of 2.7 s on the free tier |
| Canvas2D renderer | DOM or SVG shapes | Hit-testing and text layout are mine to write | Smooth panning at 2,000 objects |
| Gemini returns structure, my code places it | letting the model pick coordinates | Layouts are tidy rather than creative | Results are always valid, land beside existing notes instead of on them, and arrive as one undoable edit |
| AI worker as a second process in the same container | its own service | Shares memory with the servers | Fits the free hosting tier; it talks to the servers only through the job queue in Postgres, so it can move to its own service later |

## What I'd do next

* A spatial index (R-tree) for hit-testing past ~20k objects.
* Run the worker as its own service instead of a second process in the same container (free hosting limit).
