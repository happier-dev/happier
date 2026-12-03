# `@happier-dev/analytics`

Zero-dependency, non-blocking client for **Happier Analytics** (`POST /v1/analytics/events`).
Works across **Web (HTML, Next.js, Vite)**, **React Native / Expo (iOS & Android)**, **Desktop (Electron / Tauri)**, **Node**, and **CLI** apps.

- **Zero dependencies**, < 2 KB gzipped.
- **Zero UI-thread blocking:** synchronous `capture()` enqueues in memory (~0.6 µs/call); serialization and network delivery run asynchronously in batches.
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
