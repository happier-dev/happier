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

const hostedPresetListeners = new Set<AutomationScheduleWakeListener>();
const hostedPresetRedisListeners = new Set<AutomationScheduleWakeListener>();
const hostedPresetChannel = 'happier:hosted-preset:wake';
const publisherId = randomUUID();
type HostedPresetRedisClient = Pick<ReturnType<typeof getRedisClient>, 'publish' | 'duplicate'>;
let hostedPresetPublisher: HostedPresetRedisClient | undefined;
let hostedPresetSubscriber: ReturnType<HostedPresetRedisClient['duplicate']> | null = null;

function wakeHostedPresetRedisListeners(): void {
    for (const listener of hostedPresetRedisListeners) listener();
}

function subscribeHostedPresetChannel(connection: NonNullable<typeof hostedPresetSubscriber>): void {
    void connection.subscribe(hostedPresetChannel).then(() => {
        if (connection === hostedPresetSubscriber) wakeHostedPresetRedisListeners();
    }, () => {
        if (connection === hostedPresetSubscriber) warn({ module: 'hosted-preset-wake' }, 'Could not subscribe for hosted preset wakes');
    });
}

/** Committed Home-owned preset Runs wake the hosted preset worker in this process. */
export function emitHostedPresetWake(): void {
    for (const listener of hostedPresetListeners) listener();
    if (process.env.REDIS_URL?.trim() || hostedPresetPublisher) {
        void (hostedPresetPublisher ?? getRedisClient()).publish(hostedPresetChannel, publisherId).catch(() => warn(
            { module: 'hosted-preset-wake' }, 'Could not publish hosted preset wake',
        ));
    }
}

export function subscribeHostedPresetWake(listener: AutomationScheduleWakeListener, options: Readonly<{
    redisEnabled?: boolean;
    redisClient?: HostedPresetRedisClient;
}> = {}): () => void {
    hostedPresetListeners.add(listener);
    if (options.redisEnabled) {
        hostedPresetRedisListeners.add(listener);
        if (!hostedPresetSubscriber) {
            hostedPresetPublisher = options.redisClient;
            const connection = (options.redisClient ?? getRedisClient()).duplicate({ autoResubscribe: false });
            hostedPresetSubscriber = connection;
            connection.on('error', () => warn({ module: 'hosted-preset-wake' }, 'Hosted preset wake transport unavailable'));
            connection.on('ready', () => subscribeHostedPresetChannel(connection));
            connection.on('message', (channel, origin) => {
                if (channel === hostedPresetChannel && origin !== publisherId) wakeHostedPresetRedisListeners();
            });
            if (connection.status === 'ready') subscribeHostedPresetChannel(connection);
        }
    }
    return () => {
        hostedPresetListeners.delete(listener);
        hostedPresetRedisListeners.delete(listener);
        if (hostedPresetSubscriber && hostedPresetRedisListeners.size === 0) {
            hostedPresetSubscriber.disconnect();
            hostedPresetSubscriber = null;
            hostedPresetPublisher = undefined;
        }
    };
}
