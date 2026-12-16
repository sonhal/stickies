# Board: Linear-style views on GitLab

A Linear-like board for a GitLab group's work items, built with SvelteKit 2 and Svelte 5.
Views show issues as a **List** or a **Board** (kanban). A separate **Prioritization** section shows them
through prioritization frameworks: **Priority × effort** today, more tools later.
Everyone signs in with their own GitLab account, sees only what GitLab lets them see, and can edit
issues from the board. A wall screen can run a **kiosk**, read-only or (with `KIOSK_EDIT`) able to edit.

![List view](docs/screenshots/list-light.png)

| | |
|---|---|
| ![Board](docs/screenshots/board-light.png) | ![Priority × effort matrix](docs/screenshots/matrix-dark.png) |
| ![Detail panel](docs/screenshots/panel-dark.png) | ![Command palette](docs/screenshots/palette-light.png) |
| ![Epics list](docs/screenshots/epics-light.png) | ![OR filters](docs/screenshots/filters-dark.png) |
| ![Keyboard shortcuts](docs/screenshots/shortcuts-light.png) | ![Command palette, dark](docs/screenshots/palette-dark.png) |

More in [`docs/screenshots/`](docs/screenshots/) (each in light and dark).

## What it does

- **Views** (Linear-style): filter chips built from your fields, grouping and sub-grouping, ordering,
  visible properties, sub-issues nested / flat / hidden, completed issues (All / Past day / Past week /
  Past month / None), empty groups. Default views live in [`src/lib/views.config.ts`](src/lib/views.config.ts).
  Filters match all or any, and any filter can get alternatives ("Priority is High **or** due this week").
  Everyone can save their own views in their browser, share a view as a link, and export/import JSON.
- **Issue pages:** every issue and epic has a full page at `/issue/<id>` (the number at the end of its
  GitLab id; a reference like `team/api%2312` works too), laid out like Linear's issue view: a breadcrumb
  bar with a ••• menu (Open in GitLab, Copy link, Copy ID, Delete), title, description and sub-issues, and a
  Properties column on the right that can be hidden. Everything edits in place. **Child items** follow
  GitLab's work item hierarchy as GitLab reports it (`allowedChildTypes`; GitLab's documented defaults on
  older versions): an epic holds epics and issues, an issue holds tasks, a task nothing, so the page offers
  "+ Add child item" (Epic / Issue), "+ Add task", or no button. Parent pickers only offer allowed parents. **Copy link** (side panel,
  page, or the link icon in Properties) copies that address; ⤢ in the side panel opens it. `Esc` goes back.
  The side panel itself is a quick look and isn't in the URL.
- **`?sidebar=hidden`** (optional) opens the board with the sidebar hidden, e.g. for a wall screen:
  `/kiosk/<KIOSK_KEY>?sidebar=hidden`. It isn't saved as anyone's preference, and stays in the URL through
  kiosk rotation and reloads until someone shows the sidebar. Without it, the sidebar is as you left it.
- **`/p/standup`**, the address of the removed Eisenhower board, redirects to `/p/priority-effort`, keeping the query.
- **Prioritization board filters live in the URL.** A board shows what its filter matches, done and canceled
  included. By default the Priority × effort board shows only the work in play: its config filter is
  `Status is any of inProgress` (a normal chip in the filter bar), so To do, done and canceled issues stay off
  it until someone widens the filter (e.g. `?status=inProgress,toDo`). The Parked and Completed boxes beside it
  ignore the status rules. Every filter-bar edit (any field, *Match all/any*, "or…" alternatives, *exclude*) goes into
  **`?f=`**, the whole filter compressed like a view's `?v=`, so reload, back/forward and a copied link show
  exactly the same board. **Reset filter** goes back to the config filter. A link whose `?f=` can't be read
  (cut off, edited by hand) shows the config filter and says so; it is validated like `?v=` (at most 40 rules,
  4 levels deep).
- **`?status=`** (optional) is a hand-written shorthand for a board's Status rules, for links and wall
  screens. It replaces the top-level Status rules of the filter (the config's, or the one in `?f=`) and shows
  as ordinary chips; the first edit in the filter bar folds it into `?f=`.
  - `/p/priority-effort?status=done`: only done issues. `?status=toDo`: only to do. `?status=toDo,inProgress`: either.
  - `?status=!toDo,!done`: everything **except** to do and done (canceled included). `!` and plain values combine.
  - `?status=all`: every status.
  - Values are status categories (`triage`, `toDo`, `inProgress`, `done`, `canceled`; case, spaces and dashes don't
    matter, `cancelled` works) or status names as GitLab shows them (`?status=In review`). Quote a name to keep it from
    being read as a category: `"Done"` is the status called Done, `done` is any done status.
  - Closed issues only go back `CLOSED_DAYS_MAX` days (30 by default), so "only done" means done in that window.
    Closed items without a status (older GitLab) count as done, as everywhere else on the board.
  - Works with the kiosk: `/kiosk/<KIOSK_KEY>?status=!done,!canceled` (and `?f=`) are passed on. `?status=` stays
    through kiosk rotation, so every board on the screen uses it; `?f=` belongs to one board and doesn't.
- **Layouts:** List, and Board (columns from any single-select field, status, people, parent or epic;
  optional swimlanes; drag to update).
- **Prioritization:** named tools in their own sidebar section, each an instance of a *tool type*:
  **Value vs effort** (Quick wins / Big bets / Fill-ins / Reconsider, with epic colors).
  The board standardizes on **Priority × effort**: the default instance takes value from Priority and effort
  from Effort. (The Eisenhower matrix, which took urgency from weight, was removed.) Axes come from any
  ordered field. Instances live in [`src/lib/prioritization.config.ts`](src/lib/prioritization.config.ts);
  see [Prioritization tools](#prioritization-tools).
- **Editing:** status, any custom field, assignees, parent epic, title, description (full Markdown, in the side
  panel), start/due date, labels (scoped labels stay exclusive), milestone, iteration, and *create issue* or *create epic* (in the group) pre-filled
  from the current view. The create dialog asks for **Priority** and **Effort** (the fields the
  prioritization tools use as value and effort axes), so a new issue lands on the matrix right away.
  Changes show at once and roll back with a message if GitLab refuses them.
  **Delete** an issue or epic from the side panel, the palette or `⌘/Ctrl Backspace`, always after a
  confirmation, and only offered when GitLab says you may (normally project Owners).
- **Weight is hidden.** The board prioritizes by Priority and Effort, so GitLab's weight isn't shown,
  filtered, sorted, grouped or edited (the server refuses weight writes); GitLab keeps the values.
  `settings.hiddenFields` in [`src/lib/views.config.ts`](src/lib/views.config.ts) lists the hidden fields:
  remove weight there to bring it back, or add others.
- **Descriptions** render as Markdown (the same renderer and sanitizer as comments, below) on the issue page,
  in the side panel and on epic pages. Long ones are cut at a line break with a
  "Read the rest in GitLab" link. One-line previews in lists stay plain text.
- **Comments:** the issue page and the side panel show an item's GitLab comments under the description
  (threads oldest first, replies indented, internal notes marked, "(edited)" on edited ones). You can add
  a comment or reply (`⌘/Ctrl Enter` sends), and **edit** or **delete** the comments GitLab lets you change
  (your own, or any as a maintainer; delete asks first). Loaded from GitLab with your own token when you
  open the item; system notes ("changed the status") are left out. The 100 most recent threads are shown;
  older ones link to GitLab.
  - **Markdown** is rendered (GitLab Flavored Markdown's common parts: emphasis, code, lists, task lists,
    tables, quotes, links) with `marked`, then sanitized with DOMPurify against a strict allowlist: no
    images, media, iframes, forms, styles or event handlers; links only to http(s) and mailto, opening in a
    new tab. Images become links, and relative links (uploads) point at GitLab. GitLab references
    (`#12`, `@name`) stay plain text. The CSP (`script-src 'self'`) is a further layer.
  - Quick actions in a comment or an edit (`/close`, `/move` …) are escaped so GitLab shows them instead of
    running them, as for descriptions.
  - Every change is checked against the item: a reply only goes into that item's threads, and an edit or
    delete only touches a note the server just read from that item's comments.
  - The **kiosk** never shows internal notes (a wall screen is for the room), and shows comments read-only
    unless `KIOSK_EDIT` is on; then it can comment like a signed-in user, as `GITLAB_TOKEN`'s user.
- **Labels:** `/labels` (sidebar → *Labels*, or *Manage labels* in the palette) lists the labels of the board's
  group or of one of its projects, and lets you **create**, **rename**, **recolour**, **describe** and **delete**
  them (delete asks first and says how many open issues have the label; GitLab removes it from every item).
  An issue's label picker also offers **Create group label "…"** for a name that doesn't exist yet: the label
  is created in the group with a preset colour and put on the issue.
  - Only the group's **own** labels and each project's **own** labels can be changed: the server checks that a
    label belongs to the group or project the request names before it changes it. Labels of parent groups
    and subgroups are left to GitLab. Archived projects aren't listed.
  - Done with your own token through GitLab's REST labels API (GraphQL can't update or delete labels), so
    GitLab decides who may manage labels (normally Planner/Reporter and up). Same checks as every write
    (same origin, JSON, rate limit). Signed-in users only: the **kiosk** can't manage labels, even with `KIOSK_EDIT`.
  - A change from the board marks **every viewer's** cached schema out of date, so it shows on everyone's next
    load (the 60 s poll), not after `SCHEMA_CACHE_SECONDS`.
- **Refresh** (top right, or *Refresh from GitLab* in the palette) reloads issues **and** labels, fields,
  milestones and projects from GitLab right away, skipping the caches, so changes made in GitLab itself (a
  renamed label, a new custom field option) show at once. It is throttled to once every 5 s per user. The
  automatic poll every 60 s still uses the caches: changes made in GitLab show there after `CACHE_SECONDS`
  (items) or `SCHEMA_CACHE_SECONDS` (labels and fields).
- **Projects and epics with progress:** the sidebar lists projects with open work and open epics;
  `/epics` lists epics with progress from GitLab's rolled-up counts, with search, filters (status, assignee,
  label), sortable columns and grouping (status, assignee, parent epic), kept in the URL; `/epics/<id>` shows an epic's issues
  through any view.
- **Custom fields are discovered at runtime.** No code or default config depends on a field name or option
  value. A new, renamed, reordered or removed field or option shows up after the next schema refresh
  (≤ 10 minutes, or at once with **Refresh**). A view that refers to a field that's gone still loads: the rule shows as a struck-through
  "field removed" chip and is ignored.
- **Keyboard:** press `?` for the full list. `⌘/Ctrl K` command palette · `j`/`k` or `↑`/`↓` move · `Enter`/`o` open ·
  `Esc` close · `/` search · `f` add a filter · `c` create · `s` status · `a` assignees · `i` assign to me · `l` labels ·
  `⌘/Ctrl Z` undo the last change · `⌘/Ctrl Backspace` delete (asks first) · `g` then `1`–`9`/`e`/`h` go to a view, epics, home · `[` hide/show the sidebar ·
  on a board, `h`/`j`/`k`/`l` or arrows move between cards and columns, `Alt`+`←`/`→` (or `Shift`+`h`/`l`) moves the selected
  card · in a 2×2 matrix, click a note to open it in the side panel, `Alt`+arrows move the selected note. The list lives in
  [`src/lib/client/shortcuts.ts`](src/lib/client/shortcuts.ts).

## Run it

```sh
cp .env.example .env      # fill in the GitLab and sign-in settings (see below)
npm install
npm run dev               # http://localhost:5173
```

Production (Node server via `@sveltejs/adapter-node`):

```sh
npm run build
ORIGIN=https://board.example.internal PORT=3000 npm start
```

`ORIGIN` must be the public URL people open. It's used to build the OAuth redirect URI and for the
same-origin checks on sign-out and on every write.

### Docker

The [`Dockerfile`](Dockerfile) builds the app and ships only `build/` and the production dependencies,
running as the unprivileged `node` user on port 3000. `.git` isn't copied into the image, so pass the
commit as `BOARD_VERSION`; it's shown at the bottom of the sidebar (otherwise it reads `dev`).

```sh
docker build --build-arg BOARD_VERSION=$(git rev-parse --short HEAD) -t board .
docker run -p 3000:3000 --env-file .env -e ORIGIN=https://board.example.internal board
```

In CI: `--build-arg BOARD_VERSION=$CI_COMMIT_SHORT_SHA` (GitLab) or `--build-arg BOARD_VERSION=${GITHUB_SHA::8}`
(GitHub Actions). The value is also set as the image's `org.opencontainers.image.revision` label.

### Try it without GitLab

`scripts/fake-gitlab.mjs` is a tiny fake GitLab (OAuth + the GraphQL operations the board sends, with
demo data, writes kept in memory). It's what the smoke tests and screenshots use.

```sh
node scripts/fake-gitlab.mjs &                     # http://localhost:4010
. scripts/dev-env.sh && npm run dev                # board on http://localhost:5173, signs in with no password
```

`FAKE_GITLAB_EXTRA=60 node scripts/fake-gitlab.mjs` adds 60 generic issues (spread over every priority,
effort, weight and status), to see how views and matrices look with real volume.
`FAKE_GITLAB_YEAR=1` adds a year of history (closed and canceled issues, two landed epics, merged merge
requests, reactions and comments) for the team's year in review at `/wrapped`. Nothing in the board links
there; it's an easter egg. `/wrapped/2025` shows an earlier year. The fake team moved groups in July: the first
half of its year is in `acme/legacy`, so set `WRAPPED_GROUPS=acme/legacy` to see all of it.

## Environment variables

| Variable | Default | |
|---|---|---|
| `GITLAB_URL` | `https://gitlab.com` | Your GitLab (gitlab.com or self-managed). Must be https except on localhost. |
| `GITLAB_GROUP` | (required) | Group full path (`acme/platform`) or numeric id; an id is resolved to its path once via the REST API. The sidebar lists the projects inside this group. |
| `GITLAB_OAUTH_CLIENT_ID` / `_SECRET` | | The GitLab application for user sign-in (scope **`api`**, see below). |
| `SESSION_SECRET` | (required) | 32+ characters. Encrypts the session cookie. Changing it signs everyone out. |
| `SESSION_MAX_AGE_DAYS` | **`1`** | How long a sign-in lasts. Short because every session holds an `api` token. |
| `GITLAB_TOKEN`, `KIOSK_KEY` | | Kiosk screen: a service token (**`read_api` only**, or `api` with `KIOSK_EDIT`), and the 24+ character link key. |
| `KIOSK_EDIT` | `false` | `true`: the kiosk can edit issues, using `GITLAB_TOKEN`, which must then have the `api` scope. |
| `KIOSK_VIEWS` | `priority-effort` | Comma-separated config view ids and prioritization tool ids the kiosk shows, first one first (e.g. `priority-effort,epics`). The old `standup` id still works and opens `priority-effort`. |
| `KIOSK_ROTATE_SECONDS` | `0` | Kiosk: switch to the next of `KIOSK_VIEWS` after N seconds without input (pauses while someone uses the screen). 0 = stay. |
| `CLOSED_DAYS_MAX` | `30` | Closed items older than this aren't fetched. Caps the "Completed issues" option. |
| `ITEMS_MAX` | `5000` | Most open items fetched (and, separately, most recently closed ones), newest-updated first. Past it the board shows a warning. Loading takes about 3 s per 100 items on first load. |
| `CACHE_SECONDS` | `30` | Per-viewer item cache. |
| `SCHEMA_CACHE_SECONDS` | `600` | Per-viewer field schema cache (custom fields, statuses, projects, labels…). **Refresh** skips it; a label change made from the board ends it for every viewer. |
| `WRITE_RATE_PER_MINUTE` | `60` | Writes per signed-in user per minute. |
| `GITLAB_ITEMS_MODE` | `group` | `group`: one `group.workItems(includeDescendants)` query. `projects`: one query per project, if your GitLab's group query doesn't return project issues (the introspection script tells you). |
| `GITLAB_LABEL_FILTER` | | Only items that have ALL these labels (comma-separated titles). |
| `WRAPPED_GROUPS` | | More groups (paths or numeric ids, comma-separated) whose issues and merge requests count in the year in review at `/wrapped`, e.g. the groups a team used before moving to `GITLAB_GROUP`. Each is read with its subgroups; one inside another on the list is read once. The board never shows them. Read with each viewer's own token (the kiosk's `GITLAB_TOKEN`, `read_api` is enough): a group someone can't see is left out with a note. |
| `BOARD_VERSION` | git commit | **Build time.** The version shown at the bottom of the sidebar. By default the short commit hash of the checkout being built (`-dirty` if it has uncommitted changes); set it when building without a `.git` directory, e.g. `BOARD_VERSION=$(git rev-parse --short HEAD) npm run build`, or the Docker build arg (see [Docker](#docker)). |

## Sign-in and token scopes

### Users: GitLab OAuth with the `api` scope

1. In GitLab, open **Group → Settings → Applications** and add an application:
   - **Redirect URI:** `https://<your board>/auth/callback` (add `http://localhost:5173/auth/callback` for dev)
   - **Confidential:** yes
   - **Scopes:** **`api`** only
2. Put the Application ID and Secret in `GITLAB_OAUTH_CLIENT_ID` / `GITLAB_OAUTH_CLIENT_SECRET`.
3. Set `SESSION_SECRET` to 32+ random characters (`openssl rand -base64 48`).

**Why `api`?** Editing from the board (status, custom fields, assignees, …) needs a write scope, and GitLab
has no write scope limited to issues. `api` lets the token do anything the user can do through the API,
so the board limits what it does with it:

| Risk | What the board does |
|---|---|
| A stolen session cookie gives a powerful token | The cookie is AES-256-GCM sealed (HKDF-derived key), `HttpOnly`, `Secure`, `SameSite=Lax`. Sessions last `SESSION_MAX_AGE_DAYS` (default **1 day**). Sign-out revokes both tokens in GitLab. |
| A board bug is used to call arbitrary GitLab APIs | There is **no GraphQL proxy**. The browser sends `{ itemId, field, value }`; the server validates it against the viewer's own FieldRegistry and items (the option must belong to the field, the field must apply to the item's type, titles ≤ 255 chars, no parent cycles, one label per `scope::`…) and only then builds one of **three allowlisted mutations** (`workItemUpdate` with specific widgets, `workItemCreate`, and `workItemDelete`, whose only input is the id of an item on the viewer's own board, sent as `{ itemId }` to `/api/items/delete`). |
| Cross-site requests (CSRF) | Write endpoints only accept same-origin JSON (`Origin` must match `ORIGIN`). Sign-out is a POST covered by SvelteKit's origin check. |
| A runaway client | `WRITE_RATE_PER_MINUTE` (default 60) per user, in memory. |
| XSS would act as the user | Strict CSP (no inline or third-party scripts; all libraries are bundled), all GitLab content rendered as text, no `{@html}`, links filtered to http(s). |
| Misconfigured GitLab application | The board refuses a user token whose scope isn't exactly `api` (broader, e.g. `api sudo`, or narrower, e.g. `read_api`). |

GitLab still enforces permissions with each user's own token: a Guest who can't edit gets
"You don't have permission to change this", and the change is rolled back.

How the flow works:

```
browser ──/auth/login──▶ board: makes state + PKCE verifier, stores them in a sealed 10-min cookie
        ◀──303──────────  redirect to GitLab /oauth/authorize (code_challenge=S256, scope=api)
        ──user approves in GitLab──▶ GitLab ──303──▶ /auth/callback?code&state
board: checks state (constant time) → POST /oauth/token with code + verifier + client secret
       → checks the token's scope is exactly "api" → GET /api/v4/user → seals the session cookie
every request: if the access token expires within 60 s, refresh it (GitLab rotates the refresh token)
```

- **Tokens stay server-side.** The page only receives the user's display name and numeric id
  (the id keys their saved views in localStorage).
- **PKCE + state**, single-use flow cookie, no open redirects (`returnTo` only accepts same-site paths),
  fixed error messages on the sign-in page.

### Wall screen: kiosk mode

Set `GITLAB_TOKEN` (a group access token with **`read_api` only**, Reporter role, with an expiry) and
`KIOSK_KEY` (24+ random characters). Open `https://<your board>/kiosk/<KIOSK_KEY>` once on the screen. It
stores a 30-day kiosk cookie and redirects to the board. Add `?sidebar=hidden` to that link for a
full-width screen, and `&status=…` to choose the statuses they show (see `?status=` above; a board's full filter, `&f=…`,
is passed on too: copy it from the board's address bar).

- By default the kiosk is **read-only**: write endpoints refuse kiosk sessions, and the board checks (via
  `GET /personal_access_tokens/self`) that `GITLAB_TOKEN` has exactly `read_api`; it refuses to load with
  a broader token.
- **Editing kiosk** (`KIOSK_EDIT=true`), for a team screen where you go through a prioritization or an epic
  and update issues as you talk: the kiosk gets the same editing as a signed-in user (comments too), through the same
  write guard (origin check, mutation allowlist, rate limit; all kiosk screens share one bucket). Edits go
  to GitLab with `GITLAB_TOKEN`, so GitLab records them as the token's owner (for a group access token, its
  bot user), not as the person at the screen. The token must have `api`; the board refuses one with
  `sudo` or `admin_mode`. Give the group access token the lowest role that can edit your issues, and an
  expiry. Anyone with the kiosk link, or at the screen, can edit while this is on.
- Its sidebar lists what `KIOSK_VIEWS` lists (default `priority-effort`): config view ids and prioritization tool
  ids, in that order. The first one is the kiosk's home page; it can switch between them from the sidebar
  and rotate through them (`KIOSK_ROTATE_SECONDS`). Links to other config views and tools, and pages built
  on them (an epic page lists its issues through `project`), still open. No personal views, nothing in storage.
- Rotation pauses while someone uses the screen: it moves on only after `KIOSK_ROTATE_SECONDS` with no
  input, and never while an edit is saving, a dialog is open or someone is typing. A kiosk left on a page
  outside the rotation (an epic, an issue) goes back to the first page after 5 minutes without input.
- To go through an epic: open it under **Epics**, then **Prioritize → <tool>** shows that tool with only
  the epic's issues (`/p/<tool>?epic=<id>`, a link you can bookmark or share).
- Unset `KIOSK_KEY` to turn kiosk mode off; existing kiosk cookies stop working immediately.

## Views

### Default views: `src/lib/views.config.ts`

Default views are typed and validated by the unit tests, so a broken view fails CI. Fields are referenced by
key or by name:

```ts
{ field: 'native:status' }          // built-in fields: native:status, native:assignees, native:labels, native:weight,
                                    // native:dueDate, native:startDate, native:milestone, native:iteration,
                                    // native:project, native:parent, native:epic, native:type, native:createdAt,
                                    // native:updatedAt. native:epic is the nearest epic above an item (read-only)
{ name: 'Priority' }                // a custom field, matched by name (case-insensitive)
{ field: 'custom:7', name: 'Priority' }  // by GitLab custom field id, name as a fallback (what saved views store)
```

Resolution tries the key first, then the name, so `{ name: 'Priority' }` works on any GitLab that has a
"Priority" field, and a saved view keeps working when the field is renamed. If a field or option doesn't
exist, the view still loads and shows a notice.

Filters are a declarative tree (no `eval`, no regex): `and(rule('Priority', 'anyOf', ['High']), …)`.
Option values can be option ids or labels. Special values: `me`, `today`, `today+7`, `today-30`, and for
status `category:triage | toDo | inProgress | done | canceled`.

**Option order.** The board assumes options are listed **high → low** in GitLab (Critical, High, Medium,
Low). If a field is the other way round, set it once in `settings.fieldSettings`
(`{ field: { name: 'Effort' }, rankDirection: 'firstLowest' }`), or per view, per prioritization tool
(`rankDirection`) or per axis.

Board-wide settings in the same file: app title, default rank direction, `epicColors` (pin an epic to one of
the 8 color slots by its numeric work item id, shown in the legend tooltip), `refreshSeconds`.

### Personal views (localStorage)

- Stored under `board.views.v1.<gitlabUserId>`, so two people sharing a computer don't see each other's
  views. Only view definitions are stored, never issue data.
- Every access is wrapped in try/catch; with storage blocked or full the board still works with config
  views and says views can't be saved. Views are validated on load; a corrupt entry is skipped.
- **Save** / **Save as new view** / **Reset**, **Duplicate**, **Rename**, **Delete**, **Move up/down**
  (sidebar order), **Copy share link** (`?v=` holds the view, lz-string compressed; the recipient can
  "Save to my views"), **Export / import JSON** (to move views between browsers, or to propose one for the
  repo config).
- Any change to a view is kept in the URL (`?v=`), so reload, back/forward and sharing all keep it.
- Views don't follow you between browsers or devices; use export/import or share links.


## Prioritization tools

The **Prioritization** section in the sidebar shows the issues through a prioritization framework. Each entry
is an *instance* of a *tool type*, opened at `/p/<id>`.

| Tool type | Axes | Quadrants |
|---|---|---|
| `valueEffort` | `effort` (x, small on the left) × `value` (y) | Quick wins · Big bets · Fill-ins · Reconsider |

Instances are defined in [`src/lib/prioritization.config.ts`](src/lib/prioritization.config.ts) (config only;
there are no personal ones). The default is **Priority × effort** (value from Priority, effort from Effort).
The fields on the instances' value and effort axes are also what the create dialog asks for.

```ts
{
  id: 'priority-effort', name: 'Priority × effort', type: 'valueEffort',
  // The filter alone decides what shows, done and canceled included: leave out the Status rule to show every
  // status. Users change it in the filter bar (kept in ?f=) or with ?status= (see above).
  // The work in play only: In progress (Blocked, In review … too: the whole category).
  filter: and(rule('native:type', 'anyOf', ['Issue']), rule('native:status', 'anyOf', ['category:inProgress'])),
  value:  { field: { name: 'Priority' }, split: 'half', title: 'Priority' },
  effort: { field: { name: 'Effort' }, split: 'half' },
  // optional: title / lowLabel / highLabel / invert / rankDirection per axis, quadrants: { lowHigh: { name, hint } … }
}
```

Axes take any ordered field and use the option's **position** in GitLab's order, never its value:

- `split: 'half'` (default): the top half of the options is "high"; with an odd count the middle one goes high
  (`oddMiddle: 'low'` to flip).
- `split: { atOption: 'High' }`: this option and above. Falls back to `'half'` with a warning if it's renamed.
- `split: { threshold: 3 }`: numbers ≥ 3.
- `split: { withinDays: 14 }`: dates within 14 days, or overdue.

The filter bar works on a tool page as on a view, but the change isn't saved or put in the URL ("Reset filter"
returns to the config). There's no Display menu: the tool's config decides the layout.

**Adding a tool type** (e.g. MoSCoW, RICE, WSJF): add its instance shape to
[`src/lib/prioritization/types.ts`](src/lib/prioritization/types.ts) and a definition to `TOOL_TYPES` in
[`tools.ts`](src/lib/prioritization/tools.ts). A 2×2 type only needs `toMatrix()`; a type drawn differently
gets its own `renderer` value and component in `ToolPage.svelte`. Nothing in views changes.

**How it's drawn: a sticky-note canvas.** When both axes are option fields (Priority × Effort), the
board is one plane with a faint band for each option: a row per y option (highest on top) and a column
per x option (least effort on the left), with the quadrants as tinted regions of whole bands on top. Each
issue is a sticky note in the cell of its two values: the full title (up to 4 lines, 15 px), epic color,
reference, status dot and assignees. With four efforts × four priorities, about 20 notes fit on a 1080p screen
with the sidebar hidden (`?sidebar=hidden`, as on a kiosk); with the sidebar shown the last row scrolls a little.

- **The big picture, not the details.** The board is for the issues in play, read by their titles (so
  write good ones): beside it are only the epic legend and the Parked and Completed boxes. **Click a note**
  to open its details (fields, description, comments) in the side panel; `Esc` closes it.
- **Drag a note anywhere.** It follows the mouse, the cell under it and its row and column labels light
  up, and on drop it snaps into that cell and the changed values are saved to GitLab at once (like any
  edit: optimistic, rolled back with a message if GitLab refuses, `Ctrl/⌘ Z` undoes). `Esc` or dropping
  outside the plane cancels. A note that moved pulses once so everyone sees where it went.
- **`Alt+↑/↓`** moves the selected note one priority up or down, **`Alt+←/→`** to less or more effort.
- **Double-click empty space** in a cell for a blank note: type a title, `Enter` creates the issue in GitLab
  with that cell's values (and the page's, e.g. `?epic=`) in the first *In progress* status, so it stays on the
  board; `Esc` cancels. With several projects, a picker on the
  note chooses the project (it remembers the last one).
- **Parked.** Issues with the tool's `parkedStatus` (default `Parked`, matched by name) leave the matrix and
  are listed in a **Parked** box under the epic legend: a small card each (title, priority, effort), scrolling
  after about six, to read over at standup or planning. Drop a note on the box to park it (its status becomes
  Parked); drag a card from the box onto a cell to pick it up again (status becomes the first *In progress*
  status, or the first other *To do* one if there is none, with that cell's priority and effort). The box ignores
  the board's status rules, so it lists parked issues even though the board shows only In progress. Create the status in GitLab first (one of the group's work item
  statuses), in the **To do** category: it stays an open issue, so it is always loaded however long it is parked
  (closed ones only go back `CLOSED_DAYS_MAX` days). Until the status exists the box says so. Leave
  `parkedStatus` out of the config for no box.
- **How long it's been In progress.** A note whose status is in GitLab's *In progress* category carries
  tally marks: one per whole week, the fifth struck through the other four, at most three groups (then a
  `+`). All of a note's marks share one colour that gets redder with age, fastest in the first weeks and still
  creeping up after the marks stop at 15 (fully red at half a year), so work that has sat for a while
  stands out across the room. Moving between statuses in that category (In progress → In review, Blocked)
  keeps the clock running; leaving it (To do, Done) restarts it. Other notes have no marks, and a note under
  a week has none yet. GitLab keeps no "since" date on the status, so the board reads it from the item's
  activity (the system note GitLab adds on each status change, e.g. "set status to **In progress**"), only
  for In progress notes, through `/api/items/progress`, cached per item and status
  ([`progress.ts`](src/lib/server/gitlab/progress.ts)). It matches the status *name* after the word
  "status", not one exact sentence; if an item's activity has no such entry (e.g. it went In progress
  before your GitLab had statuses), it shows no marks. The issue id moved off the note to make room: it is
  in the note's tooltip and the side panel.
- **Completed.** Under Parked, a **Completed** box lists the issues completed in the last `completedDays`
  (default 7) days, newest first, with when ("today", "yesterday", "3 days ago"): a quick reference at standup.
  It uses the page's own filter and scope (the same epic, type and project rules) with only the status rules
  left out, since the board itself hides done issues. Only *Done*-category statuses count; *Won't do* is not
  listed. Drop a note on the box to complete it (status becomes the first *Done* status, which closes the
  issue in GitLab); drag a card back onto a cell to reopen it (status becomes the first *In progress* status, with
  that cell's values). Closed issues only load `CLOSED_DAYS_MAX` days back (default 30), so keep
  `completedDays` at or under that. Leave `completedDays` out of the config for no box. On a 1080p screen
  the box can sit below the fold of the right panel, which scrolls on its own: scroll the panel down first,
  then drag.
- Read-only screens (the kiosk without `KIOSK_EDIT`) can't drag or create; a field that can't be edited
  turns dragging off. A matrix with a number or date axis has no fixed values to snap to and is drawn as
  the 2×2 quadrant board instead, with one-line cards. Logic: [`src/lib/query/canvas.ts`](src/lib/query/canvas.ts),
  drawing: [`StickyCanvas.svelte`](src/lib/components/StickyCanvas.svelte).

**Older matrix views.** Views used to have a Matrix layout. A personal view or share link that still has it
opens as a list with a notice pointing to Prioritization; saving the view clears the notice.

## Completed and canceled items

Like Linear: each view has a **Completed issues** option (All / Past day / Past week / Past month / None).
"Completed" and "canceled" come from the **status category** (done / canceled); items without a status
(older GitLab, or types without the status widget) count as completed when closed. Completed items are drawn
muted at the bottom of their group. The board fetches closed items from the last `CLOSED_DAYS_MAX` days.

## Epic colors

8 colors. Each epic prefers slot `(id mod 8) + 1`, and older epics win clashes, so an epic keeps its color
from day to day. A 9th concurrent epic is drawn as "Other epics". An item's color comes from its top-most
ancestor (epic → issue → task). Color is never the only cue: the legend isolates an epic, and the panel and
lists name it in text.

## Things to verify against your GitLab

The GraphQL shapes for work items, custom fields and statuses changed during GitLab 17.x–18.x, and this
board was built without access to your instance. Everything shape-specific is in three files:
[`queries.ts`](src/lib/server/gitlab/queries.ts), [`normalize.ts`](src/lib/server/gitlab/normalize.ts) and
[`mutations.ts`](src/lib/server/gitlab/mutations.ts), each marked `VERIFY(phase0)`. Optional parts
(statuses, custom fields, date custom fields, rolled-up counts, iterations) are only queried if a
`__type` probe finds them, so an older GitLab gives a smaller board, not an error.

**Run the introspection script** with a **read-only** token (`read_api`, a personal or group access token):

```sh
GITLAB_URL=https://gitlab.example.com GITLAB_GROUP=acme/platform GITLAB_TOKEN=glpat-… \
  npm run introspect -- --out introspect-out --sample 20
# Node 22.18+ runs TypeScript directly; on older Node: npx tsx scripts/introspect.ts …
GITLAB_FIXTURES=introspect-out npx vitest run src/lib/server/gitlab/fixtures-live.test.ts
```

It only sends queries. It prints the GitLab version (REST `/version` and GraphQL `metadata`), the token's
scopes, which optional types exist, the fields/inputs/enums of every type below, your custom field
definitions (with option order), allowed statuses per type with categories, a sample of open and closed work
items, and whether `group.workItems(includeDescendants: true)` returns project issues. It writes scrubbed
fixtures (titles, descriptions, people, URLs and paths replaced; field names, option values and status names
kept) to `introspect-out/`. The second command runs the normalizer over them and prints what the board would see.

What to check (each is a `VERIFY(phase0)` in the code):

1. `group.workItems(includeDescendants: true, types: [EPIC, ISSUE, TASK], sort: UPDATED_DESC)` returns
   project-level issues. If not, set `GITLAB_ITEMS_MODE=projects`.
2. For project items `namespace { fullPath }` is the project path; for epics it's the group.
3. `WorkItemWidgetStatus.status { id name color category }` and the category enum values
   (`TRIAGE`, `TO_DO`, `IN_PROGRESS`, `DONE`, `CANCELED`; the normalizer also accepts other spellings).
4. Allowed statuses: `group.workItemTypes.nodes.widgetDefinitions` → `WorkItemWidgetDefinitionStatus.allowedStatuses`.
5. Custom field definitions: `group.customFields(active: true) { id name fieldType active selectOptions { id value } workItemTypes { id name } }`,
   with `selectOptions` in the order set in GitLab, and the `fieldType` enum (`SINGLE_SELECT`, `MULTI_SELECT`,
   `NUMBER`, `TEXT`, `DATE`). Unknown types are shown read-only as text.
6. Custom field values: `WorkItemWidgetCustomFields.customFieldValues` with `customField { id name fieldType }` and
   `WorkItemSelectFieldValue.selectedOptions { id value }`, `WorkItemNumberFieldValue.value`,
   `WorkItemTextFieldValue.value`, `WorkItemDateFieldValue.value`.
7. Custom field ids look like `gid://gitlab/Issuables::CustomField/<n>` (used as `customFieldId` when writing).
8. Epic progress: `WorkItemWidgetHierarchy.rolledUpCountsByType { workItemType { name } countsByState { all closed } }`.
   Without it, progress counts the epic's children on the board.
9. Iterations: the iteration widget (`iteration { id title startDate dueDate iterationCadence { id title } }`) and
   `group.iterations(includeAncestors: true, state: opened)` (Premium).
10. Mutation inputs (check `WorkItemUpdateInput` / `WorkItemCreateInput` in `introspect-out/types.json`):
    `statusWidget { status }`, `customFieldsWidget [{ customFieldId, selectedOptionIds | numberValue | textValue | dateValue }]`,
    `assigneesWidget { assigneeIds }`, `labelsWidget { addLabelIds removeLabelIds }` (update) / `{ labelIds }` (create),
    `hierarchyWidget { parentId }` (`null` removes), `milestoneWidget { milestoneId }`, `iterationWidget { iterationId }`,
    `weightWidget { weight }`, `startAndDueDateWidget { startDate | dueDate, isFixed }` (one date at a time),
    and `workItemCreate(input: { namespacePath, workItemTypeId, title, description, …widgets })`.
11. Epics have no child epics (D8). The script reports "epic→epic" parents if it finds any.
12. Deleting: `workItemDelete(input: { id })` (payload `errors` only) and `WorkItem.userPermissions { deleteWorkItem }`
    (both checked against gitlab.com's schema). Worth trying once on a test project: delete a parent and check
    its children stay, unlinked.

If something differs, fix it in those three files and refresh the fixtures in
`src/lib/server/gitlab/fixtures/` from `introspect-out/` (the normalizer tests use them).

## Security notes

- **Per-viewer caches.** Items (30 s) and the field schema (10 min) are cached per signed-in user, never shared,
  because two people can have different GitLab permissions. Kiosk screens share one entry. A write updates
  the writer's cache entry in place; others see it on their next refresh. A label change from the board
  only marks every viewer's schema as out of date; each viewer then reloads it with their own token.
- **No tokens in the browser**, sealed cookies, `cache-control: private, no-store` on data.
- **Text, or sanitized Markdown.** Descriptions and comments are rendered as Markdown only through
  `renderMarkdown` (`marked`, then DOMPurify against a strict allowlist; see Comments above), the board's one
  `{@html}`. Each item carries its description twice: as plain text (cut at 2,500 characters, for previews and
  search) and as Markdown (HTML comments removed, cut at a line break near 6,000 characters) for the side panel,
  the issue page and epic pages. Until the browser has rendered the Markdown (server
  render, hydration) the plain text shows. Every other GitLab value (titles, custom field text, labels) is
  rendered as text. Colors from GitLab are only used if they're plain hex.
- **Strict CSP** in `svelte.config.js`: same-origin scripts (with nonces) and styles; no frames. All
  libraries are bundled; nothing loads from a CDN. Images are same-origin too, except **profile pictures**:
  avatars show the `avatarUrl` GitLab reports for each person, so `img-src` also allows `GITLAB_URL`'s origin
  and Gravatar (`secure.gravatar.com`, `www.gravatar.com`), added at run time in `src/hooks.server.ts`. The
  browser loads those pictures straight from GitLab/Gravatar (with no referrer). Only http(s) URLs are kept;
  people without one, or whose picture doesn't load (e.g. object storage on another host), get initials.
- **Validated views** from every source (config, localStorage, URL, import) with a valibot schema and limits
  (depth, rule count, string lengths); a fuzz test throws random JSON at the parser and the query engine.
- **On errors** the board keeps the last good data for network/5xx errors, and drops it on 401/403.
- **No quick actions in descriptions.** GitLab runs quick actions (`/move`, `/assign`, `/label` …) written at the
  start of a line in a description it saves, which would get around the board's write allowlist. On create and on
  edit the server escapes them (`\/move`): the text still shows as `/move` in GitLab, but nothing runs. Code
  (fenced blocks and indented lines) is left as written, since GitLab doesn't run quick actions there.
- **Description edits never overwrite someone else's.** The editor loads the full Markdown from GitLab and sends
  back a hash of the text it started from; the server re-reads GitLab's text before saving and refuses (409) if it
  changed. The editor keeps the user's text, and unsaved drafts survive switching issues (in memory only).
- **Bounded work per description.** Only the first 20,000 characters of a description are converted to text,
  and every pattern in the converter is bounded, so a huge or hostile description (GitLab allows 1 MB) can't
  stall the server for every viewer. A test feeds it 1 MB attack strings with a time limit.
- **Permission errors are recognized** whether GitLab reports them inside the mutation result or as a
  top-level GraphQL error (its usual "resource not available" shape): the user sees "You don't have
  permission" and the change is undone.
- **Deleting** goes through the same guard as every write (signed-in user, or the kiosk only with `KIOSK_EDIT`, same origin,
  JSON, rate limit), and the item must be on the viewer's board. The board only *offers* it when GitLab's
  `userPermissions.deleteWorkItem` is true, but that is a hint for the UI: the server always asks GitLab,
  which decides with the user's own token (a refusal shows "You don't have permission to delete this").
  A delete is not optimistic and not undoable: the item stays until GitLab confirms, after a confirmation
  dialog. What happens to children: GitLab removes the parent links with the parent, so issues and tasks
  under a deleted item stay, without a parent, and the board shows them that way at once. For an epic's
  child **epics**, older GitLab versions deleted them too; the confirmation says so, and the next refresh
  shows what your GitLab did.
- **Edits that cross on the wire.** Each edit carries a sequence number per item and field; a late response
  never overrides a newer edit, and a failed edit rolls back to what GitLab last confirmed.

### Running more than one replica

Token refreshes, caches and the write rate limit are in memory. With several Node processes, use sticky
sessions or move them to Redis.

## Tests

```sh
npm test          # unit tests (vitest)
npm run check     # svelte-check / TypeScript
npm run lint      # ESLint (typescript-eslint + eslint-plugin-svelte)
```

CI (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main`, as four parallel jobs:
`npm run check -- --fail-on-warnings`, `npm run lint`, `npm test`, and a production build followed by the Playwright smoke
test (`tests/smoke.cjs`) against `scripts/fake-gitlab.mjs`. A failed smoke run uploads its screenshots and
server logs as the `smoke-failure` artifact.

Unit tests cover: field resolution (renamed field, removed option, reordered options, unknown type),
the matrix split with 2/3/4/7 options and rank direction, filter/group/sort and the completed window,
view validation, migration and fuzzing, share links, localStorage views (corrupt and blocked storage), the
normalizer against fixtures, the write path (invalid option id, field not applicable to the type, read-only
fields, kiosk refused, cross-origin refused, rate limit, scoped labels, parent cycles), label management
(where labels may be changed, own-label check, GitLab's refusals, kiosk refused), the board caches (Refresh,
its throttle, schema invalidation after a label change), board drops, epic
progress, the token scope check (a sign-in token whose scope isn't exactly `api` is refused), sessions and PKCE.

Smoke tests (Playwright, against the fake GitLab):

```sh
node scripts/fake-gitlab.mjs &
. scripts/dev-env.sh && npm run build && ORIGIN=http://localhost:3000 PORT=3000 node build &
BOARD_URL=http://localhost:3000 node tests/smoke.cjs        # sign-in, matrix, list, edits, rollback, create,
                                                            # board drag + keyboard, epics, palette, saved views, kiosk
BOARD_URL=http://localhost:3000 node tests/screenshots.cjs  # regenerates docs/screenshots/
```

## Dependencies

Added for this version (all bundled into the client or server build; nothing loaded at runtime from elsewhere):

- **valibot** (runtime): validates view definitions and write requests. Small and tree-shakable.
- **lz-string** (runtime): compresses a view into the `?v=` share link.
- **@types/node** (dev): `npm run check` failed without it.
- **graphql** (dev, tests only): `queries.validate.test.ts` runs the work item query through the real
  GraphQL validator against a GitLab-shaped schema, because the fake GitLab doesn't validate queries.

Playwright and Chromium are only used by the optional smoke/screenshot scripts and aren't dependencies.

## Requirements

A recent GitLab (18.x) with the Work Items API. Custom fields and statuses need GitLab Premium or Ultimate;
weights, epics and iterations are paid-tier too. Node 20.19+ (22.18+ to run the introspection script without tsx).
