# `@happier-dev/analytics`

Zero-dependency, non-blocking client for **Happier Analytics** (`POST /v1/analytics/events`).
Works across **Web (HTML, Next.js, Vite)**, **React Native / Expo (iOS & Android)**, **Desktop (Electron / Tauri)**, **Node**, and **CLI** apps.

- **Zero dependencies.**
- **Non-blocking delivery:** `capture()` enqueues in memory. Serialization and network delivery run asynchronously in batches.
- **Zero idle timers:** no background intervals when the queue is empty.
- **Failure-safe:** bounded 3 s request timeout (`AbortSignal.timeout` with fallback), bounded queue, silent error containment so analytics can never stall or crash your app. While the page stays open, a batch that got no answer or a server error is sent again with the next one, under the same event IDs.
- **Multi-surface ready:** pass `serviceName` (`'website'`, `'docs'`, `'app-ios'`, `'app-desktop'`, `'cli'`, `'server'`) so all surfaces flow into one unified Happier Environment.

## Quick start

```ts
import { createAnalyticsClient } from '@happier-dev/analytics';

const analytics = createAnalyticsClient({
  url: 'https://t.example.dev/v1/analytics/events',
  key: 'pub_…', // events-only public key (or private Bearer token on server)
  serviceName: 'app-ios',
  serviceVersion: '1.4.2',
});

analytics.pageview('/pricing');
analytics.capture('signup_completed', { plan: 'pro' });
analytics.identify(anonymousUserId, { theme: 'dark' });
```

## Identity and privacy

Browser events without an explicit `actorId` get an Environment-scoped pseudonym
derived on the collector from the request IP and user agent using a salt that
rotates daily in UTC. The collector stores the pseudonym and coarse dimensions.
Visits on different days cannot be joined using that pseudonym. The salt is
in memory, so a collector restart also starts a fresh set of visitor IDs.
Native and server events without a browser identity or explicit actor are
counted as events without a visitor ID.
Page views and events from known crawlers and headless browsers are not counted.

Call `identify(actorId)` when the product needs stable, cross-day attribution.
A server that handles many people names the person on each event instead:
`capture('signup_completed', { plan: 'pro' }, { actorId: user.id })`.
Use an opaque app-specific ID and avoid emails, names, credentials, or personal
data in event fields. The actor ID is an analytics label supplied by the
emitter. It does not authenticate the visitor.

The client honors browser Do Not Track and Global Privacy Control by default.
`respectDoNotTrack: false` disables the client-side check. The collector always
honors `DNT: 1` and `Sec-GPC: 1` on authorized requests. It returns HTTP 200 with
`{ "ok": true, "accepted": 0, "skipped": "dnt" }`.

The browser client sends only the referring hostname on the first pageview.
Use public labels such as `linkedin` or `launch-1-43` for UTM campaign fields.
The client and collector drop labels over 128 characters and values shaped like
emails, URLs, or credentials. Direct ingestion also reduces referrers to
hostnames before storing events.

Authorized callers can export a half-open time window with
`happier.telemetry/actions/events/export`. Supply `serverId`, `environmentId`,
`since` and `until` in epoch milliseconds, a page `limit`, and optionally
`format: 'ndjson'` (JSON is the default). Use the response's `nextOffset` as
the next request's `offset` until it is null. Use a completed time window for
a stable export while the collector is receiving new events.

Environment managers can delete an actor's retained events with
`happier.telemetry/actions/events/delete-actor`, using the same address and
the exact `actorId`. The Action returns the number of deleted events.
Deletion does not block future events for that actor.

## Collector configuration

Removing a collector assignment stops ingestion. When the collector reconciles
the change, it deletes that Environment's Analytics partition from its store.
While the assignment remains active, Analytics expires after 365 days by
default, independently of the Machine's capture/log retention days. Set
`HAPPIER_ANALYTICS_RETENTION_DAYS` on the collector host to a positive whole
number of days.

The default analytics store is daemon-local SQLite with WAL. Set
`HAPPIER_TELEMETRY_ANALYTICS_CLICKHOUSE_URL` on the collector host to use a
ClickHouse HTTP(S) endpoint, for example
`https://clickhouse.example:8443/?database=analytics`. Use a database dedicated
to this telemetry installation. The configured connection must be able to
create, read, insert, and alter the analytics table. ClickHouse applies the
analytics window through the table TTL during merges. Switching the URL
selects a different store. Existing rows stay in their original store.

## Hosted analytics in Happier 0.3 development

Set `HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL` on the Happier server to enable
the hosted endpoints. Point every server replica at the same dedicated
ClickHouse database. On a self-hosted Home, set `HAPPIER_ANALYTICS_RETENTION_DAYS`
on every replica to override the 365-day table TTL, including on Homes with paid
plans. Happier Cloud uses its advertised 90-day window. The SQL user needs access to create and alter
the analytics table, insert events, and run reads and actor deletes.
With the hosted URL absent, the endpoints return
`503 hosted_analytics_not_configured`. Self-hosted collectors use their own
store configuration and default to SQLite WAL.

The monthly event allowance controls billing and admission, not capacity. Size
your ClickHouse deployment for the events you keep, and verify that you can
restore its data on a separate node. The smallest size, 2 GiB, is good for up to
1 million stored events. Each server process runs its ClickHouse reads one
after another, so people wait for each other instead of running out of memory,
and arriving events never wait for a read. The benchmark measured 30-day reads
with the shipped configuration on a shared worker with 2 GiB and 2 CPUs.
The fixtures each covered 88 days, with half the events in the Environment being
read and about 80–95 events arriving per second during the runs.

| Stored events | Whole Product page, one person (median / p95) | Four people at once (median / p95) |
| --- | --- | --- |
| 1 million | 2.4 / 2.9 seconds | 5.0 / 9.7 seconds |
| 10 million | 17.7 / 21.1 seconds | 41.5 / 79.6 seconds |

All eight pages passed in each 30-day test and every inserted event was kept.
At 10 million events, eight of eight pages and eight of eight scheduled trend
reads also passed when each wave ran four pages and four trends together.
Over 88 days, the current funnel trend hit ClickHouse's 1.50 GiB total server
memory limit on every page at 10 million events. ClickHouse kept running. The
person sees that the part is unavailable and can retry.
To plan another size, run the
[benchmark](../../scripts/benchmarks/analytics-store/benchmark.ts) with its
`--memory`, `--cpus` and `--events` options. Homes that
already run ClickHouse with the low-RAM configuration keep their old memory
share until you copy the current template and restart ClickHouse.

Set the variables in `CLICKHOUSE_ANALYTICS_ENVIRONMENT` from the
[template](../plugins/telemetry/src/analytics/clickhouseTemplate.ts) on the
ClickHouse container. Without them, repeated reads over long periods can make the
system end ClickHouse on a 2 GiB container.

Send `{ "events": [...] }` to `POST /v1/hosted/analytics/events` with the
Environment's `pub_…` key as a bearer credential or the `key` query parameter.
Use the query parameter for cross-origin browser clients, since an OPTIONS
preflight omits the Authorization header. Browser origins must match a
verified HTTPS Domain for that Environment. An origin-less request uses the
listener's per-IP rate budget. `DNT: 1` or `Sec-GPC: 1` skips events before
usage is reserved.

The Account or owning Team's `hostedAnalyticsEventsPerMonth` allowance is
charged before the ClickHouse write. A completed constraint rejection refunds
the events ClickHouse confirms are absent, while any rows that were stored
remain charged. If the response is lost, the charge is held until the write's
outcome can be verified. Retrying with stable event IDs reconciles the original
charge and avoids charging twice for an event already stored.

Set `HAPPIER_ANALYTICS_VISITOR_SALT_SECRET` to the same dedicated secret on all
replicas so daily rotating visitor hashes remain consistent across restarts.
Happier Cloud preflight and ingestion require this setting. Reads remain available
if the salt is missing.

Both self-hosted collectors (`GET /v1/analytics/script.js`) and Happier Cloud
(`GET /v1/hosted/analytics/script.js`) serve the canonical minified browser
bundle built from [the private visitor script](../visitor-script/src/auto.ts). The tag uses
the public `@happier-dev/analytics` client and supports
`<script defer src=".../script.js" data-key="pub_..."></script>`,
UTM capture, SPA referrer suppression, Web Vitals RUM, DNT/GPC, and
`pagehide` `sendBeacon` delivery.

`POST /v1/hosted/analytics/query` takes
`{ "operation": "trend", "input": { "serverId": "...", "environmentId": "...", "since": 0, "until": 60000, "bucketMs": 60000 } }`
with a Happier Account bearer credential. Other operations are `breakdown`,
`funnel`, `retention`, `live`, `names`, `properties`, `export`, and `deleteActor`.
All use the named Environment's analytics partition. Deleting an actor
requires Environment management or data-write authority. A funnel can use a
saved Plain Environment definition or caller-supplied `steps` for private
definitions the server cannot open.

The [ClickHouse template](../plugins/telemetry/src/analytics/clickhouseTemplate.ts)
includes a low-RAM configuration and a backup and restore recipe for S3 or R2.
A table backup contains all hosted tenants. Restrict its bucket to operators
and set backup expiration to match your retention policy.

## Ingest bounds and retries

`POST /v1/analytics/events` accepts up to 100 events and 256 KiB of body data
(for gzip, both compressed and decoded). Each serialized event can be up to
15 KiB. Properties are limited to 32 entries and 4 KiB serialized. The
limits are 128 characters each for `name`, `actorId`, `serviceName`,
and `serviceVersion`, 1,024 each for `path` and `referrer`, 64 for property
keys, and 512 for property string values. Invalid input returns HTTP 400.
Byte-limit violations return HTTP 413.

The collector charges validated requests against each Environment's
rate and UTC calendar-month quotas. HTTP 429 responses carry a `Retry-After`
value in seconds and a `rate_limited` or `monthly_quota_exceeded` code.
Each collector listener tracks quotas in memory. Restarting it resets its
counters. Configure positive whole-number overrides on the collector host.
The Environment's captured activity shows how many events its own collector
refused.

| Environment variable | Default |
| --- | ---: |
| `HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND` | 300 |
| `HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST` | 3,000 |
| `HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_EVENTS` | no limit |
| `HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_BYTES` | no limit |

The clients assign each event an ID and timestamp when it is captured.
If you send batches directly, preserve the event IDs and timestamps on retry.
For events without IDs, reuse an `Idempotency-Key` header and the same event
order on retry. Deduplication is scoped to the Environment and lasts while
the original event is retained. A ClickHouse response counts inserted rows.
Insights queries deduplicate retry copies before counting events.
