import { randomUUID } from 'node:crypto';
import { getRedisClient } from '@/storage/redis/redis';
import { warn } from '@/utils/logging/log';

type AutomationScheduleWakeListener = () => void;

const listeners = new Set<AutomationScheduleWakeListener>();

/** Content-free process-local hint; indexed trigger rows remain durable truth. */
export function emitAutomationScheduleWake(): void {
    for (const listener of listeners) listener();
}

export function subscribeAutomationScheduleWake(listener: AutomationScheduleWakeListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const replyHandoffListeners = new Set<AutomationScheduleWakeListener>();

/** Committed ready/retry rows wake the worker in the API process that wrote them. */
export function emitAutomationReplyHandoffWake(): void {
    for (const listener of replyHandoffListeners) listener();
}

export function subscribeAutomationReplyHandoffWake(listener: AutomationScheduleWakeListener): () => void {
    replyHandoffListeners.add(listener);
    return () => replyHandoffListeners.delete(listener);
}

export type HostedPresetWakeHint = Readonly<{ kind: 'machine'; machineId: string }>
    | Readonly<{ kind: 'run-stopped'; runId: string }>
    | Readonly<{ kind: 'lifecycle' }>;
type HostedPresetWakeListener = (hint?: HostedPresetWakeHint) => void;
const hostedPresetListeners = new Set<HostedPresetWakeListener>();
const hostedPresetRedisListeners = new Map<HostedPresetWakeListener, ((available: boolean) => void) | undefined>();
const hostedPresetChannel = 'happier:hosted-preset:wake';
const publisherId = randomUUID();
type HostedPresetRedisClient = Pick<ReturnType<typeof getRedisClient>, 'publish' | 'duplicate'>;
let hostedPresetPublisher: HostedPresetRedisClient | undefined;
let hostedPresetSubscriber: ReturnType<HostedPresetRedisClient['duplicate']> | null = null;
let hostedPresetSubscribed = false;

function wakeHostedPresetRedisListeners(hint?: HostedPresetWakeHint): void {
    for (const listener of hostedPresetRedisListeners.keys()) listener(hint);
}

function setHostedPresetSubscribed(available: boolean): void {
    if (available === hostedPresetSubscribed) return;
    hostedPresetSubscribed = available;
    for (const listener of hostedPresetRedisListeners.values()) listener?.(available);
}

function subscribeHostedPresetChannel(connection: NonNullable<typeof hostedPresetSubscriber>): void {
    void connection.subscribe(hostedPresetChannel).then(() => {
        if (connection !== hostedPresetSubscriber || connection.status !== 'ready') return;
        setHostedPresetSubscribed(true);
        wakeHostedPresetRedisListeners();
    }, () => {
        if (connection === hostedPresetSubscriber) warn({ module: 'hosted-preset-wake' }, 'Could not subscribe for hosted preset wakes');
    });
}

/** Committed Home-owned preset Runs wake the hosted preset worker in this process. */
export function emitHostedPresetWake(hint?: HostedPresetWakeHint): void {
    for (const listener of hostedPresetListeners) listener(hint);
    if (process.env.REDIS_URL?.trim() || hostedPresetPublisher) {
        const message = hint ? JSON.stringify({ publisherId, hint }) : publisherId;
        void (hostedPresetPublisher ?? getRedisClient()).publish(hostedPresetChannel, message).catch(() => warn(
            { module: 'hosted-preset-wake' }, 'Could not publish hosted preset wake',
        ));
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
        if (!hostedPresetSubscriber) {
            hostedPresetPublisher = options.redisClient;
            const connection = (options.redisClient ?? getRedisClient()).duplicate({ autoResubscribe: false });
            hostedPresetSubscriber = connection;
            connection.on('error', () => warn({ module: 'hosted-preset-wake' }, 'Hosted preset wake transport unavailable'));
            connection.on('ready', () => subscribeHostedPresetChannel(connection));
            connection.on('close', () => {
                if (connection === hostedPresetSubscriber) setHostedPresetSubscribed(false);
            });
            connection.on('message', (channel, message) => {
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
                        wakeHostedPresetRedisListeners({ kind: 'machine', machineId: parsed.hint.machineId });
                        return;
                    }
                    if (parsed && typeof parsed === 'object' && 'hint' in parsed
                        && parsed.hint && typeof parsed.hint === 'object' && 'kind' in parsed.hint
                        && parsed.hint.kind === 'run-stopped' && 'runId' in parsed.hint && typeof parsed.hint.runId === 'string') {
                        wakeHostedPresetRedisListeners({ kind: 'run-stopped', runId: parsed.hint.runId });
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
            if (connection.status === 'ready') subscribeHostedPresetChannel(connection);
        }
        options.onRedisAvailabilityChange?.(hostedPresetSubscribed);
    }
    return () => {
        hostedPresetListeners.delete(listener);
        hostedPresetRedisListeners.delete(listener);
        if (hostedPresetSubscriber && hostedPresetRedisListeners.size === 0) {
            const connection = hostedPresetSubscriber;
            hostedPresetSubscriber = null;
            setHostedPresetSubscribed(false);
            connection.disconnect();
            hostedPresetPublisher = undefined;
        }
    };
}
