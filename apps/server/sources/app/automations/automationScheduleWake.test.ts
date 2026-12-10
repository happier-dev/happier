import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

import { emitAutomationReplyHandoffWake, emitAutomationScheduleWake, emitHostedVoiceMintWake, startSplitRoleWakes } from './automationScheduleWake';

const { getRedisClient } = vi.hoisted(() => ({ getRedisClient: vi.fn() }));
vi.mock('@/storage/redis/redis', () => ({ getRedisClient }));

let stop: (() => void) | undefined;
afterEach(() => {
    stop?.();
    vi.useRealTimers();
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
    stop?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(redis.publish).toHaveBeenCalledTimes(4);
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
    stop?.();
    redis.status = 'ready';
    redis.emit('ready');
    await Promise.resolve();
    expect(redis.publish).toHaveBeenCalledTimes(2);
});
