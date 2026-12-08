import { randomUUID } from '@/platform/randomUUID';

type Scalar = string | number | boolean;
type Properties = Readonly<Record<string, unknown>>;
type AnalyticsEvent = Readonly<{ id: string; at: number; name: string; actorId?: string; serviceName?: string; properties?: Record<string, Scalar> }>;

const BATCH_SIZE = 50;
// Retain up to 20 batches during slow delivery. Overflow drops new events without retrying.
export const HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS = 20 * BATCH_SIZE;
const FLUSH_DELAY_MS = 1000;
const REQUEST_TIMEOUT_MS = 3000;

export function isBrowserPrivacySignalBlocked(): boolean {
    const browser = typeof navigator === 'undefined' ? undefined : navigator as Navigator & { globalPrivacyControl?: boolean };
    return browser?.doNotTrack === '1' || browser?.globalPrivacyControl === true;
}

export function createHappierAnalyticsClient(options: Readonly<{
    url: string;
    key: string;
    serviceName?: string;
    respectDoNotTrack?: boolean;
    metadata?: Readonly<{ platform?: string; os?: string; appVersion?: string }>;
}>) {
    const queue: AnalyticsEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight: Promise<void> | undefined;
    let optedOut = false;
    let distinctId: string | undefined;

    function trackingDisabled() {
        return optedOut || (options.respectDoNotTrack !== false && isBrowserPrivacySignalBlocked());
    }

    function clearTimer(): void {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
    }

    async function send(events: AnalyticsEvent[]): Promise<void> {
        let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
        try {
            let signal: AbortSignal;
            if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
                signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
            } else {
                const controller = new AbortController();
                fallbackTimer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
                signal = controller.signal;
            }
            // Delivery is best effort. A failed HTTP status consumes the batch just like a rejection.
            await fetch(options.url, {
                method: 'POST',
                headers: { authorization: `Bearer ${options.key}`, 'content-type': 'application/json' },
                body: JSON.stringify({ events }),
                credentials: 'omit',
                signal,
            });
        } catch {
            // Analytics must never interrupt the app.
        } finally {
            if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
        }
    }

    function flush(): Promise<void> {
        clearTimer();
        if (inFlight) return inFlight;
        if (trackingDisabled()) queue.length = 0;
        if (!queue.length) return Promise.resolve();
        // Defer serialization and transport, even when capture crosses the batch threshold.
        inFlight = Promise.resolve().then(async () => {
            try {
                while (queue.length && !trackingDisabled()) await send(queue.splice(0, BATCH_SIZE));
                if (trackingDisabled()) queue.length = 0;
            } finally {
                inFlight = undefined;
            }
        });
        return inFlight;
    }

    function enqueue(name: string, actorId?: string, properties?: Properties): void {
        if (trackingDisabled() || !name || queue.length >= HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS) return;
        const attributes: Properties = { ...properties, ...options.metadata };
        const scalars = Object.fromEntries(Object.entries(attributes).filter(
            (entry): entry is [string, Scalar] => {
                const value = entry[1];
                return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
            },
        ));
        queue.push({
            id: randomUUID(), at: Date.now(), name,
            actorId,
            ...(options.serviceName ? { serviceName: options.serviceName } : {}),
            properties: Object.keys(scalars).length ? scalars : undefined,
        });
        if (inFlight) return;
        if (queue.length >= BATCH_SIZE) void flush();
        else if (timer === undefined) timer = setTimeout(() => { void flush(); }, FLUSH_DELAY_MS);
    }

    function optOut(): void {
        optedOut = true;
        queue.length = 0;
        clearTimer();
    }

    return {
        capture: (name: string, properties?: Properties) => enqueue(name, distinctId, properties),
        screen: (name: string, properties?: Properties) => enqueue('$screen', distinctId, { ...properties, $screen_name: name }),
        identify(id: string, properties?: Properties) {
            if (trackingDisabled() || !id) return;
            distinctId = id;
            enqueue('$identify', id, properties);
        },
        group: (type: string, key: string, properties?: Properties) =>
            enqueue('$group', distinctId, { ...properties, $group_type: type, $group_key: key }),
        flush,
        optIn: () => { optedOut = false; },
        optOut,
        reset() {
            distinctId = undefined;
            queue.length = 0;
            clearTimer();
        },
    };
}
