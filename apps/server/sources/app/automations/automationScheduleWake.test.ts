import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

import { emitAutomationReplyHandoffWake, emitAutomationScheduleWake, emitHostedVoiceMintWake, startSplitRoleWakes } from './automationScheduleWake';

const { getRedisClient } = vi.hoisted(() => ({ getRedisClient: vi.fn() }));
vi.mock('@/storage/redis/redis', () => ({ getRedisClient }));

let stop: (() => void) | undefined;
afterEach(() => stop?.());

function startPublisher() {
    const redis = Object.assign(new EventEmitter(), {
        status: 'ready',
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
