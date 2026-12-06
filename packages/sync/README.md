# papaya-sync

Where each of your browsers pushes its Papaya library, and looks at the others'. It works like
`git push`: every browser is its own project, pushes only as itself, and reads the other browsers'
pushes. Nothing is merged, and every push is kept.

It runs on Bun with SQLite: at home as a systemd user service (port 28018), and later on
Cloudflare from the same code.

## Run it here

```sh
pnpm install
cd packages/sync
PAPAYA_SYNC_EMAIL_OUTBOX=/tmp/papaya-outbox.jsonl bun bin/papaya-sync serve   # codes land in the outbox
bun bin/papaya-sync users add you@example.com
bun test
```

Data lives in `~/.local/share/papaya-sync/papaya-sync.db`, settings in
`~/.config/papaya-sync/service.json` (0600). Set `PAPAYA_SYNC_CONFIG_DIR`, `PAPAYA_SYNC_DATA_DIR` and
`PAPAYA_SYNC_STATE_DIR` to keep a test instance apart.

## The command line

| Command                                           | What it does                                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `serve [--service] [--port] [--hostname]`         | Run the service in the foreground; `--service` writes the registration file              |
| `users list \| add <email> \| remove <email>`     | The allowlist. Removing someone signs out their browsers and keeps their pushes          |
| `browsers list \| revoke <id> [--user <email>]`   | Someone's browsers and their latest push; sign one out at once                           |
| `service status`                                  | Running or not, where, at which commit, and what it holds                                |
| `service update [--force]`                        | Pull this checkout's branch, install, build the dashboard, restart, wait till it answers |
| `service install \| uninstall`                    | The systemd user unit (`systemd/papaya-sync.service`)                                    |
| `service remote <none\|tailnet>`                  | This machine only, or your tailnet too                                                   |
| `service proxies <range…> \| --clear`             | Which reverse proxies' X-Forwarded-For to believe (your Caddy's address, say)            |
| `service url <url>`                               | Where your browsers reach it                                                             |
| `service email --from <sender> --key-from <file>` | Resend; the file holds the key, or JSON with `resendApiKey`                              |

The admin commands change the database directly (safe while the service runs), so there is no
admin password and nothing to manage over the network.

## Running it as a service

On a Linux machine with Bun, Node and pnpm: a checkout (here in `~/.local/share/papaya-sync/src`),
linked into Bun's global bin, run by systemd as a user service. For HTTPS, put a reverse proxy in
front (Caddy, say) that answers your tailnet only, and tell papaya-sync to believe its
X-Forwarded-For.

```sh
git clone https://github.com/gcavanunez/papaya-bar.git ~/.local/share/papaya-sync/src
cd ~/.local/share/papaya-sync/src && pnpm install --frozen-lockfile && pnpm run build:web
(cd packages/sync && bun link)
papaya-sync service remote tailnet
papaya-sync service proxies 192.0.2.10                     # your reverse proxy's address
papaya-sync service url https://sync.example.com
papaya-sync service email --from "Papaya <papaya@mail.example.com>" --key-from <file>
papaya-sync users add you@example.com
papaya-sync service install
```

To update, after a push to the branch the checkout follows:

```sh
papaya-sync service update        # or over ssh: ssh <server> '~/.bun/bin/papaya-sync service update'
```

It refuses a checkout with changes of its own, pulls (fast-forward only) and lists what came in,
runs `pnpm install --frozen-lockfile` and `pnpm run build:web`, restarts the unit
and waits until the new process answers at the new commit. A step that fails says why; the
service keeps running what it ran. With nothing new it says so and stops, unless what runs is
behind or `--force`. To follow another branch, `git switch` it in the checkout first.

Logs: `journalctl --user -u papaya-sync`; each code sent
leaves a line with Resend's id for it, never the code.

## The dashboard

The service's own address (say `https://sync.example.com/`) is a read-only dashboard, for any
device on the tailnet: your phone, say. Sign in with an emailed code, then pick a browser: its
sessions, their tabs and their History, on the same Sessions pages as the extension's.

It's an app, `packages/web`, showing the Sessions pages from `@papaya/features` (shared with the
extension) in `@papaya/ui`'s design. `pnpm run build:web` makes `packages/web/dist`, which
papaya-sync serves (from the checkout by default; `webRoot` in service.json says otherwise) at
every address outside `/api`. The app signs in and reads pushes through the API, as the
extension does, with the dashboard's cookie instead of a browser's token. Without a build, the
address says so, and how to build it.

The session is a cookie (HttpOnly, SameSite=Lax; `__Host-` and Secure behind Caddy's HTTPS),
lasting 30 days from its last use and stored only as a hash. It reads, and signs browsers or
itself out; it can't push. Anything riding on it that isn't a read must come from the
dashboard's own pages.

A new build of the app needs no restart (its files are read when asked); a new papaya-sync does.

## Signing in

People on the allowlist ask for a 6-character code, emailed through
Resend, and type it in Papaya. Codes last 15 minutes, work once and only for the request they were
sent for; five wrong tries burn one, and an address gets five per 15 minutes. An address off the
list gets the same answer and no email. A right code gives that browser its own token (`pb_…`),
returned once and stored only as its SHA-256; every other request carries it as
`Authorization: Bearer pb_…`.

## The API

The contract is `packages/protocol` (Effect's `HttpApi`): every endpoint with the schema of what
it takes and answers, and its errors. The server implements it (`src/handlers.ts`,
`src/auth-handlers.ts`), and the extension and the dashboard call it through the client made from
it, so none of them can drift. papaya-sync shows it at `/api/docs`, and as OpenAPI at
`/api/openapi.json`.

JSON in and out. Errors are `{ _tag, message, … }` with a status: 400 `InvalidInput` (anything
that doesn't decode says why) or `CodeRejected` (with `final`), 401 `Unauthorized`, 403
`Forbidden` (off the network, another site, or the dashboard asking to push), 404 `NotFound`,
409 `StalePush` (with `head`) or `MissingEntries` (with `missing`), 413 `TooLarge` (bodies over
8 MB), 429 `TooManyRequests`, 502 `EmailError`. Any origin may call it (CORS `*`).

Who may call what is checked once, before routing (`src/http.ts`, `src/access.ts`): anyone may
ask what this is and sign in or out; a browser's token may do everything else; the dashboard's
cookie may do everything but push.

| Request                                       | Body → answer                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /api/info`                               | → `{ service, version }`                                                                         |
| `POST /api/auth/code`                         | `{ email, browser: { name } }` → `{ pending, expires }`                                          |
| `POST /api/auth/verify`                       | `{ pending, code, browser: { id, name } }` → `{ token, user, browser }`                          |
| `GET /api/auth`                               | → `{ user, browser }` (`browser` is null for the dashboard)                                      |
| `DELETE /api/auth`                            | Sign this browser out                                                                            |
| `POST /api/web/code`                          | `{ email }` → `{ expires }`, and the cookie that redeems the code (the dashboard)                |
| `POST /api/web/verify`                        | `{ code }` → `{ user }`, and the session cookie                                                  |
| `POST /api/web/sign-out`                      | Sign the dashboard out                                                                           |
| `GET /api/browsers`                           | → this account's browsers, this one first, each with its latest push (`head`)                    |
| `DELETE /api/browsers/:id`                    | Sign another browser out                                                                         |
| `GET /api/browsers/:id/pushes?before=&limit=` | → its pushes, newest first                                                                       |
| `GET /api/pushes/:id`                         | → `{ push, index }`                                                                              |
| `POST /api/entries/missing`                   | `{ ids }` → `{ missing }`: the saved tabs the server hasn't got                                  |
| `POST /api/entries`                           | `{ entries: { id: content } }` → `{ stored, kept }`                                              |
| `POST /api/entries/read`                      | `{ ids }` → `{ entries, missing }`                                                               |
| `POST /api/pushes`                            | `{ parent, name, epoch, revision, schemaVersion, openSessionId, entries, index }` → 201 the push |
| `POST /api/live/ticket`                       | `{ browser }` → `{ path, writer, expires }`: open that browser's live library once (below)       |

A push goes as git sends one: ask which saved tabs are missing, upload them (in batches under
8 MB), then commit. The commit names its `parent`, the push it follows; if that isn't the browser's
latest (a copied profile pushed in between) it's refused with `StalePush`, and if it refers to
saved tabs not uploaded yet, with `MissingEntries`. Saved tabs never change, so one uploaded twice
keeps the first.

## Live libraries

Besides its pushes, each browser keeps its library live on papaya-sync, so your other browsers and
the dashboard see it change as it changes (`src/live.ts`). It's TinyBase's own sync: a
`MergeableStore` of the library's index per browser, synchronized over a WebSocket by TinyBase's
`WsServer`, which runs on Bun's WebSockets through a small adapter and keeps each browser's store
in the service's SQLite file, a `live_…` table each.

A WebSocket is opened at `/api/live/socket?ticket=…`, with a ticket from `POST /api/live/ticket`:
one use, within a minute, for one of your browsers. The browser itself may write its own library;
anyone else (your other browsers, the dashboard) only follows it, and TinyBase refuses what they
write. The extension's background worker writes: on each change it uploads the saved tabs the
server hasn't got, then sends the index, and closes the WebSocket after 30 quiet seconds. Pushes
go on as before, and still keep every version; the live library is only the latest.

## How pushes are kept

Saved tabs are stored once per account, by id, gzipped. A push stores its index as the change from
the push before (rows replaced or gone), with the whole index every 32 pushes, or when the change
isn't under half of it, so reading any push replays at most 31 changes. The server doesn't read the
rows, so it keeps working whatever the library's schema becomes.

## Cloudflare later

Everything but the Bun shell is shared. The seams:

- Storage: `src/sql.ts`, four synchronous calls; `src/sql-bun.ts` runs them on bun:sqlite. A
  Durable Object's SQLite is synchronous too.
- Email: `src/email.ts`, Resend over `fetch`.
- HTTP: `src/http.ts` is a `Request → Response` handler; `src/server.ts` wraps it in Bun.serve with
  the tailnet rule (`src/network.ts`), which a Worker wouldn't use.
