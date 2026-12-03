# `@happier-dev/analytics`

Zero-dependency, non-blocking client for **Happier Analytics** (`POST /v1/analytics/events`).
Works across **Web (HTML, Next.js, Vite)**, **React Native / Expo (iOS & Android)**, **Desktop (Electron / Tauri)**, **Node**, and **CLI** apps.

- **Zero dependencies.**
- **Non-blocking delivery:** `capture()` enqueues in memory. Serialization and network delivery run asynchronously in batches.
- **Zero idle timers:** no background intervals when the queue is empty.
- **Failure-safe:** bounded 3 s request timeout (`AbortSignal.timeout` with fallback), bounded queue, silent error containment so analytics can never stall or crash your app.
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

Call `identify(actorId)` when the product needs stable, cross-day attribution.
Use an opaque app-specific ID and avoid emails, names, credentials, or personal
data in event fields. The actor ID is an analytics label supplied by the
emitter. It does not authenticate the visitor.

The client honors browser Do Not Track and Global Privacy Control by default.
`respectDoNotTrack: false` disables the client-side check. The collector always
honors `DNT: 1` and `Sec-GPC: 1` on authorized requests. It returns HTTP 200 with
`{ "ok": true, "accepted": 0, "skipped": "dnt" }`.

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

Removing a collector assignment stops ingestion and preserves stored product
events. Analytics expires after 365 days by default, independently of the
Machine's capture/log retention days. Set `HAPPIER_ANALYTICS_RETENTION_DAYS`
on the collector host to a positive whole number of days.

The default analytics store is daemon-local SQLite with WAL. Set
`HAPPIER_TELEMETRY_ANALYTICS_CLICKHOUSE_URL` on the collector host to use a
ClickHouse HTTP(S) endpoint, for example
`https://clickhouse.example:8443/?database=analytics`. Use a database dedicated
to this telemetry installation. The configured connection must be able to
create, read, insert, and alter the analytics table. ClickHouse applies the
analytics window through the table TTL during merges. Switching the URL
selects a different store. Existing rows stay in their original store.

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

| Environment variable | Default |
| --- | ---: |
| `HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND` | 100 |
| `HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST` | 1,000 |
| `HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_EVENTS` | 1,000,000 |
| `HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_BYTES` | 1 GiB |

The clients assign each event an ID and timestamp when it is captured.
If you send batches directly, preserve the event IDs and timestamps on retry.
For events without IDs, reuse an `Idempotency-Key` header and the same event
order on retry. Deduplication is scoped to the Environment and lasts while
the original event is retained. A ClickHouse response counts inserted rows.
Insights queries deduplicate retry copies before counting events.
