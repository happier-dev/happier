import { randomUUID } from 'node:crypto';

import { cancelWakeSubscriptions, publishWorkerWake, subscribeWakeChannel } from '@/app/automations/automationScheduleWake';
import { getRedisClient } from '@/storage/redis/redis';
import { warn } from '@/utils/logging/log';

const channels = {
    monitor: 'happier:home-monitor:changed',
    discord: 'happier:home-discord:bindings-changed',
    deployment: 'happier:home-deployments:changed',
    directory: 'happier:home-directory:changed',
    growth: 'happier:home-growth:changed',
    'billing-grants': 'happier:home-billing-grants:changed',
} as const;
type Topic = keyof typeof channels;
type Listener = Readonly<{ wake: (runId?: string) => void; redisEnabled: boolean }>;
const listeners = new Map<string, Set<Listener>>();
const publisherId = randomUUID();
let subscriber: ReturnType<typeof getRedisClient> | null = null;

function hasRemoteListeners(channel: string): boolean {
    return [...(listeners.get(channel) ?? [])].some(listener => listener.redisEnabled);
}

function wakeRemoteListeners(channel: string, runId?: string): void {
    for (const listener of listeners.get(channel) ?? []) if (listener.redisEnabled) listener.wake(runId);
}

function subscribeToChannel(connection: ReturnType<typeof getRedisClient>, channel: string): void {
    subscribeWakeChannel({
        connection,
        channel,
        wanted: () => connection === subscriber && hasRemoteListeners(channel),
        // The channel can have missed a commit. Each owner reads its durable state.
        subscribed: () => wakeRemoteListeners(channel),
        failed: () => warn({ module: 'home-workers', channel }, 'Could not subscribe for Home worker wakes'),
    });
}

const keyedTopics = new Set<Topic>(['growth', 'deployment', 'monitor']);

/** Local and cluster-wide hints for worker state committed to the Home database. */
export function publishHomeWorkerWake(topic: Topic, runId?: string): void {
    const channel = channels[topic];
    const hint = keyedTopics.has(topic) ? runId : undefined;
    for (const listener of listeners.get(channel) ?? []) listener.wake(hint);
    if (process.env.REDIS_URL?.trim()) {
        const payload = hint ? JSON.stringify({ origin: publisherId, runId: hint }) : publisherId;
        publishWorkerWake(channel, payload);
    }
}

/** Recover durable Home work after an API may have lost its commit wake. */
export function publishAllHomeWorkerWakes(): void {
    for (const topic of Object.keys(channels) as Topic[]) publishHomeWorkerWake(topic);
}

/** The Home workers share one Redis subscription connection. */
export function subscribeHomeWorkerWake(topic: Topic, wake: (runId?: string) => void, redisEnabled: boolean): () => void {
    const channel = channels[topic];
    const alreadySubscribed = hasRemoteListeners(channel);
    const listener = { wake, redisEnabled };
    const channelListeners = listeners.get(channel) ?? new Set<Listener>();
    listeners.set(channel, channelListeners);
    channelListeners.add(listener);

    if (redisEnabled && !subscriber) {
        const connection = getRedisClient().duplicate({ autoResubscribe: false });
        subscriber = connection;
        connection.on('error', () => warn({ module: 'home-workers' }, 'Home worker wake transport unavailable'));
        connection.on('close', () => cancelWakeSubscriptions(connection));
        connection.on('ready', () => {
            for (const name of listeners.keys()) if (hasRemoteListeners(name)) subscribeToChannel(connection, name);
        });
        connection.on('message', (name, payload) => {
            let origin = payload;
            let runId: string | undefined;
            if (payload.startsWith('{')) {
                try {
                    const decoded: unknown = JSON.parse(payload);
                    if (decoded && typeof decoded === 'object' && 'origin' in decoded && typeof decoded.origin === 'string') {
                        origin = decoded.origin;
                        if ('runId' in decoded && typeof decoded.runId === 'string') runId = decoded.runId;
                    }
                } catch { /* A malformed hint still requests a durable-state scan. */ }
            }
            if (origin !== publisherId) wakeRemoteListeners(name, runId);
        });
    }
    if (redisEnabled && !alreadySubscribed && subscriber?.status === 'ready') subscribeToChannel(subscriber, channel);

    return () => {
        if (!channelListeners.delete(listener)) return;
        if (channelListeners.size === 0) listeners.delete(channel);
        if (!redisEnabled || !subscriber || hasRemoteListeners(channel)) return;
        cancelWakeSubscriptions(subscriber, channel);
        if (![...listeners.keys()].some(hasRemoteListeners)) {
            subscriber.disconnect();
            subscriber = null;
        } else {
            void subscriber.unsubscribe(channel).catch(() => warn(
                { module: 'home-workers', topic }, 'Could not unsubscribe from Home worker wakes',
            ));
        }
    };
}
