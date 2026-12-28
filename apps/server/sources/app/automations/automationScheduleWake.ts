import { randomUUID } from 'node:crypto';
import { getRedisClient } from '@/storage/redis/redis';
import { warn } from '@/utils/logging/log';

type AutomationScheduleWakeListener = () => void;

const listeners = new Set<AutomationScheduleWakeListener>();

/** Committed due work is durable. The wake only prompts the schedule owner to read it. */
export function emitAutomationScheduleWake(): void {
    deliverDueWake('schedule');
    publishDueWake('schedule');
}

export function subscribeAutomationScheduleWake(listener: AutomationScheduleWakeListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const replyHandoffListeners = new Set<AutomationScheduleWakeListener>();

/** Committed ready/retry rows wake the reply handoff owner. */
export function emitAutomationReplyHandoffWake(): void {
    deliverDueWake('reply');
    publishDueWake('reply');
}

export function subscribeAutomationReplyHandoffWake(listener: AutomationScheduleWakeListener): () => void {
    replyHandoffListeners.add(listener);
    return () => replyHandoffListeners.delete(listener);
}

export type HostedPresetWakeHint = Readonly<{ kind: 'machine'; machineId: string; /** Committed work waits for it. */ acceptedWork?: true }>
    | Readonly<{ kind: 'run'; runId: string }>
    | Readonly<{ kind: 'run-stopped'; runId: string }>
    | Readonly<{ kind: 'lifecycle' }>;
type HostedPresetWakeListener = (hint?: HostedPresetWakeHint) => void;
const hostedPresetListeners = new Set<HostedPresetWakeListener>();
const hostedPresetRedisListeners = new Map<HostedPresetWakeListener, ((available: boolean) => void) | undefined>();
const hostedPresetChannel = 'happier:hosted-preset:wake';
const publisherId = randomUUID();
type HostedPresetRedisClient = Pick<ReturnType<typeof getRedisClient>, 'publish' | 'duplicate' | 'status' | 'on' | 'off' | 'options'>;
let hostedPresetPublisher: HostedPresetRedisClient | undefined;
let hostedPresetSubscriber: ReturnType<HostedPresetRedisClient['duplicate']> | null = null;
let hostedPresetSubscribed = false;
type WakeSubscriber = NonNullable<typeof hostedPresetSubscriber>;
const subscriptionRetries = new WeakMap<WakeSubscriber, Map<string, () => void>>();

export function cancelWakeSubscriptions(connection: WakeSubscriber, channel?: string): void {
    const retries = subscriptionRetries.get(connection);
    if (!retries) return;
    if (channel === undefined) {
        for (const cancel of retries.values()) cancel();
        retries.clear();
    } else {
        retries.get(channel)?.();
        retries.delete(channel);
    }
}

function cancelSubscriptionRetry(channel: string): void {
    if (hostedPresetSubscriber) cancelWakeSubscriptions(hostedPresetSubscriber, channel);
}

export function subscribeWakeChannel({ connection, channel, wanted, subscribed, failed }: {
    connection: WakeSubscriber;
    channel: string;
    wanted: () => boolean;
    subscribed: () => void;
    failed: () => void;
}): void {
    if (!wanted()) return;
    const retries = subscriptionRetries.get(connection) ?? new Map<string, () => void>();
    subscriptionRetries.set(connection, retries);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => clearTimeout(timer);
    retries.get(channel)?.();
    retries.set(channel, cancel);

    const active = () => retries.get(channel) === cancel && wanted();
    function subscribe(attempt: number): void {
        if (!active()) return;
        void connection.subscribe(channel).then(() => {
            if (!active()) return;
            retries.delete(channel);
            if (connection.status === 'ready') subscribed();
        }, () => {
            if (!active()) return;
            if (attempt === 1) failed();
            // The connection's ready event owns reconnect. Command refusal on a
            // healthy link uses the same retry strategy to restore the subscription.
            const delay = connection.status === 'ready' ? connection.options.retryStrategy?.(attempt) : undefined;
            if (typeof delay !== 'number') {
                retries.delete(channel);
                return;
            }
            timer = setTimeout(() => subscribe(attempt + 1), delay);
            timer.unref();
        });
    }
    subscribe(1);
}

function wakeHostedPresetRedisListeners(hint?: HostedPresetWakeHint): void {
    for (const listener of hostedPresetRedisListeners.keys()) listener(hint);
}

function setHostedPresetSubscribed(available: boolean): void {
    if (available === hostedPresetSubscribed) return;
    hostedPresetSubscribed = available;
    for (const listener of hostedPresetRedisListeners.values()) listener?.(available);
}

function subscribeHostedPresetChannel(connection: NonNullable<typeof hostedPresetSubscriber>): void {
    subscribeWakeChannel({
        connection,
        channel: hostedPresetChannel,
        wanted: () => connection === hostedPresetSubscriber && hostedPresetRedisListeners.size > 0,
        subscribed: () => {
            setHostedPresetSubscribed(true);
            wakeHostedPresetRedisListeners();
        },
        failed: () => warn({ module: 'hosted-preset-wake' }, 'Could not subscribe for hosted preset wakes'),
    });
}

/** Committed Home-owned preset Runs wake the hosted preset worker in this process. */
export function emitHostedPresetWake(hint?: HostedPresetWakeHint): void {
    for (const listener of hostedPresetListeners) listener(hint);
    if (process.env.REDIS_URL?.trim() || hostedPresetPublisher) {
        const message = hint ? JSON.stringify({ publisherId, hint }) : publisherId;
        publishWorkerWake(hostedPresetChannel, message);
    }
}

export function subscribeHostedPresetWake(listener: HostedPresetWakeListener, options: Readonly<{
    redisEnabled?: boolean;
    redisClient?: HostedPresetRedisClient;
    onRedisAvailabilityChange?: (available: boolean) => void;
}> = {}): () => void {
    hostedPresetListeners.add(listener);
    if (options.redisEnabled) {
        hostedPresetRedisListeners.set(listener, options.onRedisAvailabilityChange);
        if (hostedPresetRedisListeners.size === 1) {
            const connection = ensureWakeSubscriber(options.redisClient);
            if (connection.status === 'ready') subscribeHostedPresetChannel(connection);
        }
        options.onRedisAvailabilityChange?.(hostedPresetSubscribed);
    }
    return () => {
        hostedPresetListeners.delete(listener);
        hostedPresetRedisListeners.delete(listener);
        if (hostedPresetRedisListeners.size === 0) {
            cancelSubscriptionRetry(hostedPresetChannel);
            setHostedPresetSubscribed(false);
            if (hostedPresetSubscriber?.status === 'ready' && dueWake?.worker) {
                void hostedPresetSubscriber.unsubscribe(hostedPresetChannel).catch(() => undefined);
            }
            closeWakeSubscriberIfIdle();
        }
    };
}

type DueWake = 'schedule' | 'reply' | 'voice';
let dueWake: Readonly<{
    channel: string;
    publisher?: ReturnType<typeof startDueWakePublisher>;
    worker?: { wakeVoice: (deadlineMs?: number) => void; initial: (subscribed: boolean) => boolean };
}> | undefined;

function deliverDueWake(kind: DueWake, deadlineMs?: number): void {
    if (kind === 'voice') {
        dueWake?.worker?.wakeVoice(deadlineMs);
        return;
    }
    for (const listener of kind === 'schedule' ? listeners : replyHandoffListeners) listener();
}

let wakePublisher: ReturnType<typeof startDueWakePublisher> | undefined;

export function publishWorkerWake(channel: string, message: string): void {
    (wakePublisher ??= startDueWakePublisher()).publish(`${channel}\n${message}`);
}

function startDueWakePublisher() {
    const pending = new Map<string, number | null>();
    let client: HostedPresetRedisClient | undefined;
    let flushScheduled = false;
    let publishing: Promise<boolean> | undefined;
    let consecutiveFailures = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    function mergePending(kind: string, deadlineMs: number | null): void {
        const previous = pending.get(kind);
        pending.set(kind, previous === null || deadlineMs === null ? null : Math.min(previous ?? deadlineMs, deadlineMs));
    }

    function flush(): Promise<boolean> | undefined {
        const redis = hostedPresetPublisher ?? client ?? getRedisClient();
        if (client !== redis) {
            client?.off('ready', scheduleFlush);
            client = redis;
            if (!stopped) client.on('ready', scheduleFlush);
        }
        if (redis.status !== 'ready' || pending.size === 0) return;
        const first = pending.keys().next().value!;
        const separator = first.indexOf('\n');
        const channel = separator < 0 ? dueWake?.channel : first.slice(0, separator);
        const batch = separator < 0 ? [...pending].filter(([key]) => !key.includes('\n')) : [[first, null] as const];
        for (const [key] of batch) pending.delete(key);
        if (!channel) return;
        // Due work keeps the bare kind for old readers. Other channels repeat the exact original payload.
        const message = separator >= 0 ? first.slice(separator + 1)
            : batch.map(([kind, deadlineMs]) => deadlineMs === null ? kind : `${kind},${kind}:${deadlineMs}`).join(',');
        return redis.publish(channel, message).then(() => {
            publishing = undefined;
            consecutiveFailures = 0;
            scheduleFlush();
            return true;
        }, () => {
            publishing = undefined;
            for (const [kind, deadlineMs] of batch) mergePending(kind, deadlineMs);
            consecutiveFailures += 1;
            if (consecutiveFailures === 1) {
                warn({ module: 'worker-wake', channel }, 'Could not publish committed worker wake');
            }
            if (stopped || redis.status !== 'ready') return false;

            // A failed command on a ready link may never trigger another ready event.
            const delay = redis.options.retryStrategy?.(consecutiveFailures);
            if (typeof delay !== 'number') return false;
            retryTimer = setTimeout(() => {
                retryTimer = undefined;
                scheduleFlush();
            }, delay);
            retryTimer.unref();
            return false;
        });
    }

    function scheduleFlush(): void {
        if (stopped || flushScheduled || publishing || retryTimer || pending.size === 0) return;
        flushScheduled = true;
        queueMicrotask(() => {
            flushScheduled = false;
            if (!stopped) publishing = flush();
        });
    }

    return {
        publish(kind: string, deadlineMs: number | null = null) {
            mergePending(kind, deadlineMs);
            scheduleFlush();
        },
        async stop() {
            stopped = true;
            client?.off('ready', scheduleFlush);
            clearTimeout(retryTimer);
            if (publishing) await publishing;
            while (pending.size > 0 && await flush()) { /* drain ready publications */ }
            pending.clear();
        },
    };
}

function publishDueWake(kind: DueWake): void {
    dueWake?.publisher?.publish(kind);
}

export function emitHostedVoiceMintWake(deadlineMs?: number): void {
    dueWake?.publisher?.publish('voice', deadlineMs);
}

function subscribeDueWakeChannel(connection: NonNullable<typeof hostedPresetSubscriber>): void {
    const current = dueWake;
    const worker = current?.worker;
    if (!current || !worker) return;
    subscribeWakeChannel({
        connection,
        channel: current.channel,
        wanted: () => connection === hostedPresetSubscriber && dueWake === current,
        subscribed: () => {
            if (worker.initial(true)) return;
            // A subscriber that missed hints rejoins the existing durable scans.
            deliverDueWake('schedule');
            deliverDueWake('reply');
            deliverDueWake('voice');
        },
        failed: () => {
            worker.initial(false);
            warn({ module: 'due-work-wake' }, 'Could not subscribe for due-work wakes');
        },
    });
}

function ensureWakeSubscriber(redisClient?: HostedPresetRedisClient): NonNullable<typeof hostedPresetSubscriber> {
    if (hostedPresetSubscriber) return hostedPresetSubscriber;
    hostedPresetPublisher = redisClient;
    const connection = (redisClient ?? getRedisClient()).duplicate({ autoResubscribe: false });
    hostedPresetSubscriber = connection;
    connection.on('error', () => warn({ module: 'worker-wake' }, 'Worker wake transport unavailable'));
    connection.on('ready', () => {
        if (hostedPresetRedisListeners.size) subscribeHostedPresetChannel(connection);
        subscribeDueWakeChannel(connection);
    });
    connection.on('close', () => {
        if (connection !== hostedPresetSubscriber) return;
        cancelWakeSubscriptions(connection);
        setHostedPresetSubscribed(false);
        dueWake?.worker?.initial(false);
    });
    connection.on('message', (channel, message) => {
        if (channel === dueWake?.channel) {
            const kinds = message.split(',');
            for (const kind of kinds) {
                if (kind === 'schedule' || kind === 'reply') deliverDueWake(kind);
            }
            if (kinds.includes('voice')) {
                const token = kinds.find(kind => kind.startsWith('voice:'));
                const deadlineMs = token && Number(token.slice('voice:'.length));
                deliverDueWake('voice', typeof deadlineMs === 'number' && Number.isSafeInteger(deadlineMs) && deadlineMs > 0
                    ? deadlineMs : undefined);
            }
            return;
        }
        if (channel !== hostedPresetChannel) return;
        if (message === publisherId) return;
        try {
            const parsed: unknown = JSON.parse(message);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                && 'publisherId' in parsed && parsed.publisherId === publisherId) return;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'hint' in parsed
                && parsed.hint && typeof parsed.hint === 'object' && !Array.isArray(parsed.hint)
                && 'kind' in parsed.hint && parsed.hint.kind === 'machine'
                && 'machineId' in parsed.hint && typeof parsed.hint.machineId === 'string') {
                wakeHostedPresetRedisListeners({ kind: 'machine', machineId: parsed.hint.machineId,
                    ...('acceptedWork' in parsed.hint && parsed.hint.acceptedWork === true ? { acceptedWork: true } : {}) });
                return;
            }
            if (parsed && typeof parsed === 'object' && 'hint' in parsed
                && parsed.hint && typeof parsed.hint === 'object' && 'kind' in parsed.hint
                && (parsed.hint.kind === 'run' || parsed.hint.kind === 'run-stopped') && 'runId' in parsed.hint && typeof parsed.hint.runId === 'string') {
                wakeHostedPresetRedisListeners({ kind: parsed.hint.kind, runId: parsed.hint.runId });
                return;
            }
            if (parsed && typeof parsed === 'object' && 'hint' in parsed
                && parsed.hint && typeof parsed.hint === 'object' && 'kind' in parsed.hint
                && parsed.hint.kind === 'lifecycle') {
                wakeHostedPresetRedisListeners({ kind: 'lifecycle' });
                return;
            }
        } catch { /* Older publishers send only their UUID. */ }
        wakeHostedPresetRedisListeners();
    });
    return connection;
}

function closeWakeSubscriberIfIdle(): void {
    if (!hostedPresetSubscriber || hostedPresetRedisListeners.size || dueWake?.worker) return;
    const connection = hostedPresetSubscriber;
    hostedPresetSubscriber = null;
    hostedPresetPublisher = undefined;
    cancelWakeSubscriptions(connection);
    connection.disconnect();
}

/** One split-role connection owner. API processes publish and the singleton worker subscribes. */
export function startSplitRoleWakes(channelPrefix: string, voiceWake?: (deadlineMs?: number) => void) {
    let resolve!: () => void;
    const ready = new Promise<void>((complete) => { resolve = complete; });
    let initializing = true;
    const worker = voiceWake && {
        wakeVoice: voiceWake,
        initial(subscribed: boolean) {
            if (!initializing) return false;
            initializing = false;
            resolve();
            return subscribed;
        },
    };
    const channel = `${channelPrefix}#due-work`;
    const publisher = worker ? undefined : (wakePublisher ??= startDueWakePublisher());
    const current = { channel, publisher, worker };
    dueWake = current;
    if (worker) {
        const connection = ensureWakeSubscriber();
        if (connection.status === 'ready') subscribeDueWakeChannel(connection);
    } else {
        resolve();
    }
    return {
        ready,
        async stop() {
            if (dueWake !== current) return;
            cancelSubscriptionRetry(channel);
            worker?.initial(false);
            if (worker && hostedPresetRedisListeners.size && hostedPresetSubscriber?.status === 'ready') {
                void hostedPresetSubscriber.unsubscribe(current.channel).catch(() => undefined);
            }
            if (publisher && wakePublisher === publisher) {
                wakePublisher = undefined;
                await publisher.stop();
            }
            if (dueWake === current) dueWake = undefined;
            closeWakeSubscriberIfIdle();
        },
    };
}
