import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

import { emitAutomationReplyHandoffWake, emitAutomationScheduleWake, emitHostedPresetWake, emitHostedVoiceMintWake, startSplitRoleWakes,
    subscribeAutomationReplyHandoffWake, subscribeAutomationScheduleWake } from './automationScheduleWake';

import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';

const { getRedisClient } = vi.hoisted(() => ({ getRedisClient: vi.fn() }));
vi.mock('@/storage/redis/redis', () => ({ getRedisClient }));

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
    await stop?.();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

function startPublisher() {
    const redis = Object.assign(new EventEmitter(), {
        status: 'ready',
        options: { retryStrategy: (attempt: number) => attempt * 50 },
        publish: vi.fn<(channel: string, message: string) => Promise<number>>().mockResolvedValue(1),
    });
    getRedisClient.mockReturnValue(redis);
    ({ stop } = startSplitRoleWakes('test-deployment'));
    return redis;
}

it('publishes the retained due-work kinds when only the API publisher reconnects', async () => {
    const redis = startPublisher();
    redis.status = 'reconnecting';
    emitAutomationScheduleWake();
    emitAutomationScheduleWake();
    emitAutomationReplyHandoffWake();
    emitHostedVoiceMintWake();
    await Promise.resolve();
    expect(redis.publish).not.toHaveBeenCalled();

    redis.status = 'ready';
    redis.emit('ready');
    await Promise.resolve();
    expect(redis.publish.mock.calls).toEqual([['test-deployment#due-work', 'schedule,reply,voice']]);
});

it('flushes wakes queued behind an in-flight publish before shutdown returns', async () => {
    const redis = startPublisher();
    let finishPublish!: (subscribers: number) => void;
    redis.publish.mockReturnValueOnce(new Promise(resolve => { finishPublish = resolve; }));
    emitAutomationScheduleWake();
    await Promise.resolve();
    expect(redis.publish).toHaveBeenCalledWith('test-deployment#due-work', 'schedule');

    emitAutomationReplyHandoffWake();
    const stopping = stop?.();
    finishPublish(1);
    await stopping;
    expect(redis.publish).toHaveBeenLastCalledWith('test-deployment#due-work', 'reply');
});

it('carries the earliest committed Voice mint deadline through Redis and reconciles on subscriber catch-up', async () => {
    vi.useFakeTimers();
    const redis = startPublisher();
    const earlierDeadline = Date.now() + 30_000;
    const laterDeadline = earlierDeadline + 30_000;
    redis.status = 'reconnecting';
    emitHostedVoiceMintWake(laterDeadline);
    emitHostedVoiceMintWake(earlierDeadline);
    emitHostedVoiceMintWake(laterDeadline);
    await vi.advanceTimersByTimeAsync(0);
    expect(redis.publish.mock.calls).toEqual([]);

    redis.status = 'ready';
    redis.emit('ready');
    await vi.advanceTimersByTimeAsync(0);
    expect(redis.publish.mock.calls).toHaveLength(1);
    const [channel, message] = redis.publish.mock.calls[0]!;
    await stop?.();

    const connection = Object.assign(new EventEmitter(), {
        status: 'ready',
        subscribe: vi.fn<(channel: string) => Promise<number>>().mockResolvedValue(1),
        disconnect: vi.fn(),
    });
    getRedisClient.mockReturnValue({ duplicate: () => connection });
    const committedDeadlines: Array<number | undefined> = [];
    const worker = startSplitRoleWakes('test-deployment', (deadlineMs?: number) => committedDeadlines.push(deadlineMs));
    stop = worker.stop;
    await vi.advanceTimersByTimeAsync(0);
    connection.emit('message', channel, message);
    // The undated token also reaches any worker still running the preceding decoder.
    expect(message.split(',')).toContain('voice');
    expect(committedDeadlines).toEqual([undefined, earlierDeadline]);

    connection.emit('message', channel, 'voice');
    expect(committedDeadlines).toEqual([undefined, earlierDeadline, undefined]);
    connection.emit('close');
    connection.emit('ready');
    await vi.advanceTimersByTimeAsync(0);
    expect(committedDeadlines).toEqual([undefined, earlierDeadline, undefined, undefined]);
});

it('retries rejected publishes with backoff while the Redis connection stays ready', async () => {
    vi.useFakeTimers();
    const redis = startPublisher();
    redis.publish.mockRejectedValueOnce(new Error('Redis temporarily refused PUBLISH'));
    redis.publish.mockRejectedValueOnce(new Error('Redis still refuses PUBLISH'));
    emitAutomationScheduleWake();
    await vi.advanceTimersByTimeAsync(0);
    expect(redis.publish).toHaveBeenCalledTimes(1);

    emitAutomationReplyHandoffWake();
    await vi.advanceTimersByTimeAsync(49);
    expect(redis.publish).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(redis.publish).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(51);
    expect(redis.publish.mock.calls).toEqual([
        ['test-deployment#due-work', 'schedule'],
        ['test-deployment#due-work', 'schedule,reply'],
        ['test-deployment#due-work', 'schedule,reply'],
    ]);

    redis.publish.mockRejectedValueOnce(new Error('Redis temporarily refused PUBLISH'));
    emitHostedVoiceMintWake();
    await vi.advanceTimersByTimeAsync(0);
    expect(redis.publish).toHaveBeenCalledTimes(4);
    await stop?.();
    expect(redis.publish.mock.calls.at(-1)).toEqual(['test-deployment#due-work', 'voice']);
    await vi.advanceTimersByTimeAsync(50);
    expect(redis.publish).toHaveBeenCalledTimes(5);
});

it.each([
    { channel: 'happier:hosted-preset:wake',
        emit: () => emitHostedPresetWake({ kind: 'machine', machineId: 'new-computer', acceptedWork: true }),
        hint: { hint: { kind: 'machine', machineId: 'new-computer', acceptedWork: true } } },
    { channel: 'happier:home-growth:changed',
        emit: () => publishHomeWorkerWake('growth', 'new-run'), hint: { runId: 'new-run' } },
])('repeats a refused first publication to $channel without a reconnect', async ({ channel, emit, hint }) => {
    vi.stubEnv('REDIS_URL', 'redis://fixture.invalid');
    vi.useFakeTimers();
    const redis = startPublisher();
    const received = vi.fn();
    redis.publish.mockRejectedValueOnce(new Error('Redis temporarily refused PUBLISH'));
    redis.publish.mockImplementation(async (name, message) => {
        received(name, JSON.parse(message));
        return 1;
    });
    emit();
    await vi.advanceTimersByTimeAsync(49);
    expect(redis.publish).toHaveBeenCalledTimes(1);
    expect(received).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(received).toHaveBeenCalledExactlyOnceWith(channel, expect.objectContaining(hint));
    expect(redis.publish.mock.calls[1]).toEqual(redis.publish.mock.calls[0]);
});

it('recovers a wake rejected during disconnect without carrying it into a stopped API lifecycle', async () => {
    const redis = startPublisher();
    redis.publish.mockImplementationOnce(async () => {
        redis.status = 'reconnecting';
        throw new Error('Redis connection lost');
    });
    emitAutomationScheduleWake();
    await Promise.resolve();
    await Promise.resolve();
    redis.status = 'ready';
    redis.emit('ready');
    await Promise.resolve();
    expect(redis.publish.mock.calls).toEqual([
        ['test-deployment#due-work', 'schedule'],
        ['test-deployment#due-work', 'schedule'],
    ]);

    redis.status = 'reconnecting';
    emitAutomationReplyHandoffWake();
    await Promise.resolve();
    await stop?.();
    redis.status = 'ready';
    redis.emit('ready');
    await Promise.resolve();
    expect(redis.publish).toHaveBeenCalledTimes(2);
});

it('reconciles all due work after Redis rejects SUBSCRIBE on a connection that stays ready', async () => {
    vi.useFakeTimers();
    const connection = Object.assign(new EventEmitter(), {
        status: 'ready',
        options: { retryStrategy: (attempt: number) => attempt * 50 },
        subscribe: vi.fn<(channel: string) => Promise<number>>().mockResolvedValue(1),
        disconnect: vi.fn(),
    });
    connection.subscribe.mockRejectedValueOnce(new Error('Redis temporarily refused SUBSCRIBE'));
    getRedisClient.mockReturnValue({ duplicate: () => connection });
    const seen: string[] = [];
    const unsubscribeSchedule = subscribeAutomationScheduleWake(() => seen.push('schedule'));
    const unsubscribeReply = subscribeAutomationReplyHandoffWake(() => seen.push('reply'));
    const split = startSplitRoleWakes('test-deployment', () => seen.push('voice'));
    stop = split.stop;
    try {
        await vi.advanceTimersByTimeAsync(49);
        expect(seen).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        // A commit can miss the subscription while Redis accepts no SUBSCRIBE.
        expect(seen).toEqual(['schedule', 'reply', 'voice']);
        connection.emit('message', 'test-deployment#due-work', 'schedule');
        expect(seen).toEqual(['schedule', 'reply', 'voice', 'schedule']);
    } finally {
        unsubscribeReply();
        unsubscribeSchedule();
    }
});
