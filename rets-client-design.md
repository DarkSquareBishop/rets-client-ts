# rets-client-ts — Design

A clean-room rewrite of [`zacronos/rets-client`](https://github.com/zacronos/rets-client)
in modern TypeScript. The original is ~1,700 lines of CoffeeScript (compiled to `dist/`,
with hand-maintained `.d.ts` files) built on deprecated dependencies (`request`,
`bluebird`, `node-expat`, `formidable` internals). This rewrite keeps the parts that
work (a SAX streaming core with a thin buffered wrapper) and drops everything else.

Guiding principle: **clean and simple.** A thin typed layer over `got` + a SAX parser,
plain `async/await` and async iterators. No DI containers, no clever metaprogramming,
no speculative abstraction.

---

## Decisions (locked)

| #   | Decision          | Choice                                                          |
| --- | ----------------- | --------------------------------------------------------------- |
| 1   | Runtime           | **Node 20+** (native `Symbol.asyncDispose`, stable web streams) |
| 2   | Module format     | **ESM only** (`"type": "module"`)                               |
| 3   | HTTP client       | **`got`** (cookie jar, hooks, streams)                          |
| 4   | Logging           | **`pino`** (structured, redaction, pluggable)                   |
| 5   | Approach          | **Clean redesign** (async iterators, `await using`)             |
| 6   | Search formats    | **Both `COMPACT` and `COMPACT-DECODED`**                        |
| 7   | HTTP auth         | **Both Basic and Digest**, plus `RETS-UA-Authorization`         |
| 8   | HTTP retries      | **Off by default** (see retry nuance below)                     |
| 9   | Multipart parsing | **`busboy`**                                                    |
| 10  | Lint / format     | **oxlint + oxfmt** (not Biome, not ESLint/Prettier)             |

---

## Background: what RETS is

RETS (Real Estate Transaction Standard) is a legacy XML-over-HTTP protocol for pulling
listing/roster data from MLS systems, now being superseded by RESO Web APIs
([Spark RETS Overview](https://sparkplatform.com/docs/rets/overview)). The protocol flow:

1. **Login** — `GET`/`POST` to a login URL with HTTP auth (Basic/Digest) and optionally
   `RETS-UA-Authorization`. Returns a key/value blob of **capability URLs** (Search,
   GetObject, GetMetadata, Logout, …) and a `RETS-Session-ID` cookie.
2. **Search** — DMQL2 queries; results are tab-delimited rows wrapped in XML
   (`COMPACT` = coded values, `COMPACT-DECODED` = human-readable lookups).
3. **GetObject** — binary images, often as `multipart/*` responses; or URL references
   when `Location=1`.
4. **GetMetadata** — schema (resources, classes, tables, lookups).
5. **Logout**.

Sessions are cookie-based, so `got`'s `cookieJar` handles `RETS-Session-ID` automatically
— we drop all the manual cookie-regex code from the original `auth.coffee`.

---

## Stack

```
Runtime deps:
  got            # HTTP, cookie jar, retries, hooks, streams
  tough-cookie   # cookie jar backing store (got peer)
  saxes          # typed pure-JS SAX parser (replaces node-expat)
  busboy         # multipart parser for GetObject (replaces formidable internals)
  pino           # structured logging

Dev:
  typescript     # 5.x, module: NodeNext, target: ES2022
  tsup           # ESM-only bundle + .d.ts
  vitest         # tests
  oxlint         # lint
  oxfmt          # format
```

Dropped from the original: `request`, `request-debug`, `bluebird`, `node-expat`,
`base64-stream`, `bufferstream`, `stream-buffers`, `through2`, `coffeescript`, `ts-node`.

---

## File layout

Flat and obvious. No `clientModules` vs `utils` split; the streaming function _is_ the
core, and the buffered variant is a small `for await` collector in the same file.

```
src/
  index.ts          # exports: createClient, RetsClient, errors, types, provider profiles
  client.ts         # login → capability URLs → logout; holds got instance + logger + session
  config.ts         # ClientConfig type, applyDefaults(), UA-auth header helper
  transport.ts      # builds the got instance (auth, cookies, headers, hooks → logging)
  search.ts         # search() buffered + searchStream() async iterator
  objects.ts        # getObjects/getAllObjects/getPreferredObjects + multipart (busboy)
  metadata.ts       # getMetadata + typed helpers (resources/classes/tables/lookups)
  session.ts        # session lifecycle + single-flight mutex (GSMLS) + UA-auth recompute
  parse/
    sax.ts          # saxes wrapper → async iterator of RETS rows/events (COMPACT[-DECODED])
    multipart.ts    # busboy-based object splitter
    headers.ts      # header normalization (camelCase, objectData)
    replyCodes.ts   # reply code → tag map
  providers/
    index.ts        # built-in profiles: gsmls, bmls (see provider profiles below)
  errors.ts         # RetsError + subclasses (native `cause`)
  types.ts          # public types
test/
  fixtures/         # recorded XML/multipart responses
  *.test.ts
```

Target: ~6–8 small files of real logic, four runtime deps.

---

## Public API

```ts
import { createClient } from "rets-client-ts";

const client = await createClient({
  loginUrl: "https://rets.example.com/login",
  username: "user",
  password: "pass",
  userAgent: "my-app/1.0",
  // optional: userAgentPassword, version, method, timeout, proxyUrl, logger, retry, sessionMode
});

// buffered search
const { rows, count, maxRowsExceeded } = await client.search(
  "Property",
  "RESI",
  "(ModificationTimestamp=2024-01-01+)",
  { limit: 100, offset: 1, format: "COMPACT-DECODED" },
);

// streaming search — memory-safe replication
for await (const row of client.searchStream("Property", "RESI", query)) {
  await db.upsert(row);
}

// optional auto-pagination (off by default) — advances offset on maxRowsExceeded
for await (const row of client.searchAll("Property", "RESI", query, { limit: 200 })) {
  await db.upsert(row);
}

// objects (images): always an async iterator, even for single results
for await (const obj of client.getObjects("Property", "Photo", { "123": "*" })) {
  if (obj.error) log.warn(obj.error);
  else if (obj.location)
    urls.push(obj.location); // Location=1
  else await fs.writeFile(`${obj.contentId}.jpg`, obj.data);
}

// metadata
const resources = await client.getResources();

await client.logout();
```

### Auto-logout via `await using`

Node 20 + TS 5.2 explicit resource management replaces the original
`getAutoLogoutClient`:

```ts
await using client = await createClient(config);
// client[Symbol.asyncDispose]() runs logout() automatically when scope exits
```

### Simplifications vs. original

- `getObjects` **always** yields an async iterator (single + multipart unified), dropping
  the `alwaysGroupObjects` flag and the dual single/multipart return shape.
- Streaming is the core; buffered methods just collect the iterator.
- One typed config object validated up front (clear error messages), not a loose bag.
- UA-auth MD5 hashing lives in **one** helper (`config.ts`), not duplicated in two places.

---

## Search formats: COMPACT and COMPACT-DECODED

Both are tab-delimited; the wire shape is identical (`<COLUMNS>` row + `<DATA>` rows
separated by a `<DELIMITER>`-declared character). The only difference is whether lookup
values are coded or decoded.

- `format` is a per-call option: `"COMPACT" | "COMPACT-DECODED"` (default
  `"COMPACT-DECODED"`).
- The SAX parser handles both identically; format only changes the request query param.
- Raw mode: `searchStream(..., { raw: true })` skips column/delimiter splitting and yields
  raw `DATA` text lines (mirrors the original `rawData` path) for callers that want to
  parse themselves.

---

## Auth: Basic, Digest, and RETS-UA-Authorization

Two independent layers — get this distinction right (it bit v1 in the notes):

1. **HTTP auth** (transport level): Basic or Digest, via `got`.
   - Basic: `got`'s `username`/`password` with challenge-response (`sendImmediately:false`
     equivalent). Covers BMLS and Spark/flexmls.
   - Digest: needed by some servers (GSMLS uses HTTP Digest _and_ UA auth). `got` has no
     native Digest, so `transport.ts` implements a small Digest handler in a
     `beforeRequest`/`afterResponse` hook (parse `WWW-Authenticate`, compute response,
     retry once with `Authorization`). **MD5 + `qop=auth` only** — anything else
     (`MD5-sess`, SHA-256, missing/other `qop`) throws a clear `RetsParamError` instead of
     guessing. Kept minimal and contained.

2. **`RETS-UA-Authorization`** (application level): an MD5 hash header, required by GSMLS.
   Formula (from BMLS/GSMLS notes, validated against v2):

   ```
   a1     = md5(userAgent + ":" + userAgentPassword)
   header = "Digest " + md5(a1 + ":" + "" + ":" + requestId + ":" + sessionId + ":" + retsVersion)
   ```

   - `sessionId` comes from the `RETS-Session-ID` cookie after login (empty string on the
     first login request). Because the hash depends on `sessionId`, it must be **recomputed
     per request** once a session cookie exists — handled in `session.ts` reading the value
     out of the `got` cookie jar and injected via a `beforeRequest` hook.

> Do **not** port v1's GSMLS hack (hardcoded Digest headers, static cookies, static
> nonces). Pass UA creds through config and compute the header dynamically.

---

## Sessions & the GSMLS single-session constraint

This is the hard part, and it's provider-specific. Two session modes:

| Mode                   | Behavior                                                                                                                                              | Used by                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `persistent` (default) | One login, session kept open across all pages/operations, explicit `logout()`.                                                                        | BMLS, Spark, most servers |
| `per-request`          | login → one operation/page → logout, **for every page**; serialized by a single-flight mutex so only one session exists per credential set at a time. | **GSMLS**                 |

GSMLS rules captured from the notes:

- **Only one active RETS session per credential set.** Overlapping logins with the same
  creds → HTTP 401 until the prior session expires (~30–60s).
- v2 enforces a global async mutex (`gsmlsSessionLock`) across all GSMLS operations and
  paginates per request (login/query/logout each page).
- The client exposes explicit `login()` / `logout()` and, in `per-request` mode, wraps
  each operation in: acquire mutex → login → op → logout → release.

The mutex lives in `session.ts` as a tiny promise-chain lock (no dependency), held in a
`Map<string, Promise>` **keyed per credential set** (`username + ":" + loginUrl`, derived
in `config.ts`). Different accounts run concurrently; only same-credential operations
serialize. `client.ts` checks `config.sessionMode` to decide whether each operation runs
standalone or inside the login/logout wrapper.

---

## Retry policy

Decision #8: **`got` HTTP-level retries off by default.** RETS POST searches are not
safely retryable (duplicate rows). `got` retry is opt-in via `config.retry` for callers
who know their operation is idempotent (e.g. login, metadata).

**Separate, opt-in operation-level retry for truncated XML** (from the notes — common on
GSMLS chunked responses):

- Symptom: `transfer-encoding: chunked`, no `content-length`, stream cut before `</RETS>`
  → parser throws `RetsParseError("Unexpected end of xml stream")`.
- Intermittent: same query fails then succeeds; not a query bug.
- Config: `config.truncatedXmlRetry = { attempts: 0, backoffMs: 500 }` (default `attempts:
0` = off; GSMLS profile sets `attempts: 6`).
- Backoff: `backoffMs × attempt`. Only retries on that specific parse error.
- In `per-request`/GSMLS mode, each retry does a **fresh login** (notes flag reusing the
  session as a possible cause; fresh login is safer).

This keeps the default conservative (decision #8) while still handling the real-world
GSMLS failure mode.

---

## Objects / photos — two pathways

The notes show MLSs deliver photos two completely different ways; the client supports both
surfaces:

1. **Binary via GetObject** (BMLS `Property/LargePhoto`): `multipart/*` response parsed by
   busboy into per-part objects, each with `headerInfo` + `data` buffer, or `error`, or
   `location` (when `Location=1`). `ObjectData: "*"` requests extra metadata headers
   (`order`, `originalFilename`, …) parsed into `headerInfo.objectData`.
2. **CDN URLs via Search** (GSMLS `Media/IMG`): photos are just search rows with an
   `IMAGEURL` path fragment; the consumer builds the full URL
   (`https://imagehost2.gsmls.com/pubhigh` + `IMAGEURL`) and sorts by `IMAGESEQ`. No
   GetObject involved — this is plain `searchStream`.

The client doesn't try to unify these; pathway 2 is just a normal search.

---

## Provider profiles

Rather than one-size-fits-all, ship small built-in profiles that preset the quirks. A
profile is plain config defaults, not a subclass.

```ts
import { createClient, providers } from "rets-client-ts";

const gsmls = await createClient({
  ...providers.gsmls, // version, sessionMode, UA-auth on, retry, format
  loginUrl: env.GSMLS_LOGIN_URL,
  username: env.GSMLS_USER,
  password: env.GSMLS_PASSWORD,
  userAgent: env.GSMLS_USER_AGENT,
  userAgentPassword: env.GSMLS_USER_AGENT_PASSWORD,
});
```

| Concern             | `providers.gsmls`         | `providers.bmls`                        |
| ------------------- | ------------------------- | --------------------------------------- |
| RETS version        | `RETS/1.8`                | `RETS/1.7.2`                            |
| HTTP method         | `GET`                     | `GET`                                   |
| UA auth             | **required**              | none                                    |
| Session mode        | **`per-request`** + mutex | `persistent`                            |
| Truncated-XML retry | `attempts: 6`             | `attempts: 6` (less common, same logic) |
| Offset base         | 1-based                   | 1-based                                 |
| Format              | `COMPACT-DECODED`         | `COMPACT-DECODED`                       |

> Profiles set transport/session behavior only. Resource/class names, identifier fields,
> DMQL strings, pagination limits, and discover strategy are **caller** concerns (they
> differ per integration and per office) — documented in `rets-bmls-gsmls-notes.md`, not
> baked into the client.

### Caller-side specifics (reference, not client code)

From `rets-bmls-gsmls-notes.md` — these belong in the consuming application:

- **GSMLS**: Property class = table tag (`RES`/`COM`/`BUS`/`LND`/`MUL`/`RNT`, query all 6);
  listing key `LSTNGSYSID`, public # `LISTINGID`; discover = `LASTMODIFIED={today}+`;
  pagination 200 / OH 100 / IMG 30; hydrate `(LSTNGSYSID={key})` on correct table.
- **BMLS**: single `Property/Listing`; listing key `Matrix_Unique_ID`, public # `MLSNumber`;
  double-paren DMQL `((field=value))`; discover = `LastChangeTimestamp={date}+`; page size
  400; photos via `getObject` `LargePhoto`; open-house fields lowercase
  (`matrix_unique_id`, `Listing_MUI`) — **preserve vendor casing as returned**.

---

## Logging & observability

Simple, centralized, not heavy.

- `config.logger?: pino.Logger | false`. Default
  `pino({ level: process.env.RETS_LOG_LEVEL ?? "info" })`; `false` silences.
- All logging flows through **`got` hooks** in `transport.ts` (one place, every call):
  - `beforeRequest`: attach `requestId` (`crypto.randomUUID()`), log method + RETS op +
    redacted query.
  - `afterResponse`: log status, duration, content-type, content-length.
  - `beforeRetry` / `beforeError`: log retries and failures.
- **Child loggers** per operation: `logger.child({ op, resource, class, requestId })`.
- **Redaction** via pino `redact`: `authorization`, `password`, `RETS-UA-Authorization`,
  `Cookie`, `set-cookie`.
- Row/byte counts and `replyCode` / `replyTag` logged at `debug`.
- **OpenTelemetry: deferred.** The hooks file is the clean seam to add spans later as an
  optional peer dep. Not in v1 (keeps it simple).

---

## Error model

Keep the original hierarchy (it was good); modernize with native `cause` and consistent
context. Also fixes the original bug where `queryOptions.coffee` called
`RetsParamError('search', 'msg')` against a one-arg constructor.

```ts
class RetsError extends Error {} // base
class RetsServerError extends RetsError {} // non-200 HTTP
class RetsReplyError extends RetsError {} // ReplyCode != 0 / 20208
class RetsParseError extends RetsError {} // XML / multipart failure (incl. truncated stream)
class RetsParamError extends RetsError {} // bad arguments
class RetsPermissionError extends RetsError {} // login OK but missing capability URLs
```

Each carries `{ retsMethod, requestId, replyCode?, replyTag?, httpStatus?, queryOptions? }`
and sets `cause` to the underlying error. `RetsReplyError` maps `replyCode` → `replyTag`
via `parse/replyCodes.ts`.

---

## Parsing core (`parse/sax.ts`)

The heart of the rewrite — preserve the original's streaming SAX model on `saxes`:

- Reads the outer `<RETS ReplyCode ReplyText>`; non-`0`/`20208` → `RetsReplyError`.
- Tracks `<COLUMNS>`, `<DELIMITER>` (hex-encoded char), `<DATA>`, `<COUNT>`, `<MAXROWS>`,
  and (for metadata) the metadata element tag.
- Splits `DATA` on the delimiter against the `COLUMNS` header → row object (same
  off-by-one trimming the original does: ignore leading/trailing empty fields around the
  delimiter).
- Surfaces results as an **async iterator** of typed events
  (`status | columns | count | data | done | error`); `searchStream` yields `data` rows,
  the buffered `search` collects them.
- `<MAXROWS/>` sets `maxRowsExceeded` so callers can paginate by advancing `offset` by the
  number of rows actually received (per notes, advance by `page.length`, not fixed limit).

---

## Build order

1. `config.ts`, `types.ts`, `errors.ts`, `transport.ts` (got instance: auth incl. Digest,
   cookie jar, UA-auth hook, logging hooks).
2. `session.ts` (mutex, per-request vs persistent, UA-auth recompute) + `client.ts`
   (login/logout/capability URLs/`asyncDispose`).
3. `parse/sax.ts` (COMPACT + COMPACT-DECODED row iterator).
4. `search.ts`, then `metadata.ts`, then `objects.ts` + `parse/multipart.ts` (busboy).
5. `providers/index.ts` (gsmls, bmls profiles).
6. Tests per module against recorded fixtures; validate the GSMLS smoke sequence
   (login → getResources → search) and BMLS persistent pagination + `getObject` photos.

---

## Resolved decisions (formerly open questions)

1. **Digest scope** — implement **MD5 + `qop=auth`** only. This is what GSMLS uses; we do
   not support `MD5-sess` or SHA-256 in v1. The Digest handler in `transport.ts` parses
   `WWW-Authenticate`, and if `qop` is absent or not `auth` (or `algorithm` is not MD5),
   it throws a clear `RetsParamError` rather than guessing. Extending to other algorithms
   is a localized change in that one handler if a future server needs it.
2. **`per-request` mutex scope** — **per credential set**, keyed by
   `username + ":" + loginUrl`. Two different GSMLS accounts can run concurrently; only
   operations sharing the same credentials are serialized. The lock registry is a
   `Map<string, Promise>` in `session.ts`; the key is derived in `config.ts` so it stays
   consistent.
3. **Pagination helper** — ship an **optional `searchAll()`**, **off by default** (callers
   use `search`/`searchStream` unless they opt in). It auto-advances `offset` by the number
   of rows actually received whenever `maxRowsExceeded` is set, until a page is not
   truncated. Page size and stop conditions come from the caller's options; the helper owns
   only the offset-advance loop, since limits/strategy are provider-specific.
