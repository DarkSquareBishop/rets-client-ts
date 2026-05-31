# RETS implementation notes: Brooklyn MLS (BMLS) & Garden State MLS (GSMLS)

Notes distilled from `mls-server` (v1) and `mls-server-v2`, intended for a custom RETS client rewrite or vendor onboarding.

---

## Shared transport behavior (v2 `RetsTransport`)

Both providers use the same wrapper around `rets-client`, with **provider-specific session and pagination rules** on top.

| Setting         | BMLS                                        | GSMLS                                                                       |
| --------------- | ------------------------------------------- | --------------------------------------------------------------------------- |
| HTTP method     | `GET`                                       | `GET`                                                                       |
| RETS version    | `RETS/1.7.2` (default)                      | **`RETS/1.8` (required)**                                                   |
| User-Agent      | optional (defaults to `ben-bay-realty/2.0`) | **required** (`GSMLS_USER_AGENT`)                                           |
| UA password     | not used                                    | **required** (`GSMLS_USER_AGENT_PASSWORD`) → `RETS-UA-Authorization` header |
| Response format | `COMPACT-DECODED`                           | `COMPACT-DECODED`                                                           |
| Offset          | **1-based** (`offset: 1`)                   | **1-based**                                                                 |
| Query type      | `DMQL2` (via rets-client)                   | `DMQL2`                                                                     |

### Truncated XML retry (both, especially GSMLS)

- GSMLS search responses often use `transfer-encoding: chunked` with no `content-length`.
- Parser error: `"Unexpected end of xml stream"` when the server cuts the stream before `</RETS>`.
- **Intermittent** — same query can fail repeatedly then succeed; not a query bug.
- v2 retries up to **6 times** with backoff `500ms × attempt`, only for that error string.
- Retries currently reuse the **same login session** within one operation (possible improvement: re-login per retry).

### Do not port v1's GSMLS `httpAuth` hack

v1 had hardcoded Digest headers, static cookies, and nonces. v2 passes UA creds through config; validated working with standard `rets-client` auth (see `scripts/gsmls-smoke.js`).

---

## Garden State MLS (GSMLS)

### Endpoints & auth

```
Login:  https://r_idx.gsmls.com/rets_idx/login.do
Logout: https://r_idx.gsmls.com/rets_idx/logout.do  (explicit logout expected)
```

- **Two-layer auth:** HTTP Digest (username/password) + **`RETS-UA-Authorization`** (hash of `userAgent`, `userAgentPassword`, request ID, session ID, RETS version).
- Browser login to `login.do` always fails with `ReplyCode="20037"` — browsers cannot send UA auth. Not a credential test.
- Credentials are valid when UA auth is implemented correctly.

### Session model — critical

- **Only one active RETS session per credential set.**
- v2 enforces `gsmlsSessionLock` (global async mutex) across all GSMLS operations.
- v2 uses **`paginatePerRequest`**: login → one query/page → logout, **for every page** (matches v1 `login2` + `autoLogout` pattern).
- BMLS-style “keep one session open across pagination” is **wrong for GSMLS** — causes HTTP 401 on concurrent/overlapping logins.
- Any other process using the same creds (v1 server, smoke script, debug endpoint) will cause 401s until the prior session expires (~30–60s).

### Resource / class layout

Metadata resources observed: `AGENT`, `IMG`, `MEDIA`, `OFFICE`, `OPENHOUSE`, `PROPERTY`, `TOURS`.

| Operation   | SearchType  | Class                                             | Notes                                      |
| ----------- | ----------- | ------------------------------------------------- | ------------------------------------------ |
| Listings    | `Property`  | **`RES` / `COM` / `BUS` / `LND` / `MUL` / `RNT`** | Class = table tag, not a generic “Listing” |
| Photos      | `Media`     | `IMG`                                             | CDN URLs, not binary objects               |
| Open houses | `OpenHouse` | `OH`                                              |                                            |

**Six property tables must all be queried for discover sync.** Listings live in different classes by type.

### Identifier fields

| Field                             | Role                                                                      |
| --------------------------------- | ------------------------------------------------------------------------- |
| **`LSTNGSYSID`**                  | Internal matrix ID → `ListingKey`. Used for hydrate, photos, open houses. |
| **`LISTINGID`**                   | Public MLS number → `ListingId`. Lookup: `(LISTINGID=…)`                  |
| **`__gsmlsTable`** (app-internal) | Which Property class (`RES`, etc.) — **required for hydrate**             |

Hydrate query: `(LSTNGSYSID={listingKey})` on the correct Property class.

Example: `LSTNGSYSID=5416647` in `RES` → `LISTINGID=4014171`.

### Discover (changed listings) quirks

- **Ignores the `since` parameter** — v1 parity queries only **`LASTMODIFIED=today+`** (today's date, `YYYY-MM-DD+`).
- Dedup handled downstream by `DiffService`, not by widening the RETS date window.
- Runs modified query across **all 6 tables**; **per-table errors are swallowed** (partial results OK).
- **Ben Bay union:** additional query on `RES`: `(OFFICEID=5929)` with select `LSTNGSYSID,LASTMODIFIED` — best-effort, errors swallowed.
- Stub select: `LSTNGSYSID,LASTMODIFIED`.

### Pagination limits

| Query             | Limit |
| ----------------- | ----- |
| Property listings | 200   |
| Open houses       | 100   |
| Media/IMG         | 30    |

Pagination: advance offset by **`page.length`**, not fixed limit, when `maxRowsExceeded`.

### Open houses

- Query: `(OPENHOUSESTARTTIME={today}+)` where `today` = `YYYY-MM-DD`.
- Key field: `OPENHOUSEID`.
- Listing link: `LSTNGSYSID`.

### Photos — CDN, not binary

- Query `Media/IMG` with `(LSTNGSYSID={listingKey})`, limit 30.
- Records have **`IMAGEURL`** (path fragment, not full URL).
- Full URL: `https://imagehost2.gsmls.com/pubhigh` + `IMAGEURL`.
- Sort by `IMAGESEQ`. **Never uploaded to S3** in v1/v2.

### DMQL examples

```
(LSTNGSYSID=5416647)
(LISTINGID=4014171)
(LASTMODIFIED=2026-05-31+)
(OFFICEID=5929)
(OPENHOUSESTARTTIME=2026-05-31+)
```

---

## Brooklyn MLS (BMLS / BNYMLS)

### Endpoints & auth

```
Login: https://matrixrets.bnymls.com/rets/login.ashx
```

- **Username + password only** — no UA password, no `RETS-UA-Authorization`.
- Default RETS version `1.7.2`.
- Env: `BROOKLYNMLS_URL`, `BROOKLYNMLS_USER`, `BROOKLYNMLS_PASSWORD`.

### Session model

- **Standard RETS** — one login per `withSession` / pagination run.
- v2 `paginate()` keeps a **single session open** across all pages in a sync (unlike GSMLS).
- No global session lock needed (multiple sessions appear tolerated, or at least not documented as forbidden).
- Explicit logout URL **not** configured.

### Resource / class layout

| Operation   | SearchType  | Class                                          |
| ----------- | ----------- | ---------------------------------------------- |
| Listings    | `Property`  | **`Listing`**                                  |
| Open houses | `OpenHouse` | **`OpenHouse`**                                |
| Photos      | `Property`  | **`LargePhoto`** (via `getObject`, not search) |

### Identifier fields

| Field                  | Role                              |
| ---------------------- | --------------------------------- |
| **`Matrix_Unique_ID`** | Internal matrix ID → `ListingKey` |
| **`MLSNumber`**        | Public MLS number → `ListingId`   |

Hydrate query: `((Matrix_Unique_ID={listingKey}))` — note **double parentheses** (v1/v2 convention).

By MLS number: `((MLSNumber={listingId}))`.

### Discover quirks

- Uses **`since` lookback**: `((LastChangeTimestamp={YYYY-MM-DD}+))`.
- Stub select: `Matrix_Unique_ID,MLSNumber,LastChangeTimestamp,PhotoModificationTimestamp`.
- **Ben Bay union** — three separate queries (not one):
  - Active: `((status=A),(ListOfficeName=*Ben Bay*),~(PropertyType=RNT))`
  - Pending: `((status=P),(ListOfficeName=*Ben Bay*),~(PropertyType=RNT))`
  - Closed: `((status=C),(ListOfficeName=*Ben Bay*),~(PropertyType=RNT))`
- Ben Bay select: `Matrix_Unique_ID,LastChangeTimestamp,PhotoModificationTimestamp`.
- **Timestamp mismatch note:** stub uses `LastChangeTimestamp`; full record prefers `MatrixModifiedDT ?? LastChangeTimestamp` — rare extra hydrates possible.

### Pagination

- **Max page size: 400** (v1 comment: “max limit is 400”).
- v2 default page size: 400.
- Single-session pagination across pages.

### Open houses

- Query: `ActiveYN=1` on `OpenHouse/OpenHouse`.
- Open house key: **`matrix_unique_id`** (lowercase in DMQL queries and raw records).
- Listing link: **`Listing_MUI`**.
- Field casing is inconsistent between listings (`Matrix_Unique_ID`) and open houses (`matrix_unique_id`) — preserve as returned.

### Photos — binary via getObject

- `objects.getAllObjects("Property", "LargePhoto", listingKey, { alwaysGroupObjects: true, ObjectData: "*" })`.
- Returns **binary buffers** with metadata in `headerInfo.objectData` (`order`, `originalFilename`, etc.).
- **Uploaded to S3** in v2 (`MediaSyncService`); not stored as vendor CDN URLs.

### DMQL examples

```
((Matrix_Unique_ID=12345))
((MLSNumber=ABC123))
((LastChangeTimestamp=2026-05-24+))
((status=A),(ListOfficeName=*Ben Bay*),~(PropertyType=RNT))
ActiveYN=1                                    # open houses (no parens)
((matrix_unique_id=OH-KEY))                   # open house by key
```

---

## Side-by-side summary

| Concern                     | GSMLS                                                 | BMLS                                       |
| --------------------------- | ----------------------------------------------------- | ------------------------------------------ |
| RETS version                | 1.8                                                   | 1.7.2                                      |
| UA auth                     | **Required**                                          | None                                       |
| Session concurrency         | **1 session only** — mutex + login/logout per request | Multi-page session OK                      |
| Property classes            | 6 tables (`RES`…`RNT`)                                | Single `Listing`                           |
| Listing key field           | `LSTNGSYSID`                                          | `Matrix_Unique_ID`                         |
| Public MLS #                | `LISTINGID`                                           | `MLSNumber`                                |
| Hydrate needs extra context | **`tableTag` required**                               | No                                         |
| Discover time filter        | Today only (`LASTMODIFIED`)                           | Lookback (`LastChangeTimestamp`)           |
| Ben Bay discover            | `(OFFICEID=5929)` on RES                              | 3 status queries with office name wildcard |
| Photos                      | `Media/IMG` → CDN URLs                                | `LargePhoto` → binary → S3                 |
| Truncated XML               | Common, retry                                         | Less reported but same retry logic         |
| Page size                   | 200 / 100 / 30                                        | 400                                        |

---

## Implications for a custom RETS client

1. **Provider profiles, not one-size-fits-all.** GSMLS and BMLS differ on version, UA auth, session lifecycle, class naming, photo delivery, and discover strategy.

2. **GSMLS session manager is the hard part.** Expose explicit `login()` / `logout()`, enforce single-flight (mutex), and default to short-lived sessions. Document that overlapping clients with same creds cause 401.

3. **Implement `RETS-UA-Authorization` correctly for GSMLS.** Formula used in v1 native client (for reference):

   ```
   a1 = md5(userAgent + ":" + userAgentPassword)
   header = "Digest " + md5(a1 + "::" + requestId + ":" + sessionId + ":" + retsVersion)
   ```

   `sessionId` comes from `RETS-Session-ID` cookie after login. Empty on first login request.

4. **Chunked response handling + retry.** Treat `"Unexpected end of xml stream"` as retryable; consider fresh login between retries.

5. **Search API shape.** v2 passes `(searchType, class, dmqlQuery, { limit, offset, format, select })`. For GSMLS Property searches, **`class` is the table tag** (`RES`), not `Property`.

6. **DMQL formatting.** Both vendors use DMQL2; double-parens `((field=value))` common on BMLS; GSMLS often single-paren. Date filters use `YYYY-MM-DD+` suffix.

7. **Two photo pathways.** Search-based CDN URLs (GSMLS `Media/IMG`) vs `getObject` multipart binary (BMLS `LargePhoto`). Your client needs both surfaces.

8. **Metadata is a good smoke test.** `getResources()` exercises login + UA auth + a follow-up call in one session — same sequence as `scripts/gsmls-smoke.js`.

9. **Avoid v1 native client pitfalls.** Custom axios/digest implementation hit 401s under session contention while `rets-client` worked with identical creds. If rewriting, validate against the smoke script's login → resources → search sequence before replacing `rets-client`.

10. **Field casing.** Preserve vendor casing in raw records; BMLS open house fields are notably lowercase (`matrix_unique_id`, `Listing_MUI`).

---

## Code references (v2)

| Topic                     | Path                                     |
| ------------------------- | ---------------------------------------- |
| Shared RETS transport     | `src/transports/rets/rets.transport.ts`  |
| GSMLS transport           | `src/transports/rets/gsmls.transport.ts` |
| BMLS transport            | `src/transports/rets/bmls.transport.ts`  |
| GSMLS fetch/discover      | `src/providers/common/gsmls-fetch.ts`    |
| BMLS fetch/discover       | `src/providers/common/bmls-fetch.ts`     |
| GSMLS smoke script        | `scripts/gsmls-smoke.js`                 |
| ADR: GSMLS CDN vs BMLS S3 | `docs/decisions.md` (ADR-006)            |
| ADR: drop v1 RETS hacks   | `docs/decisions.md` (ADR-002)            |
