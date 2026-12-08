import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { observeEventLoopOperation, startEventLoopFreezeWatch } from './eventLoopFreezeWatch.ts';

test('a process freeze is reported once with operation context, even after the operation returns', async () => {
    const warnings = [];
    let receiveWarning;
    const warning = new Promise((resolve) => { receiveWarning = resolve; });
    const beforeWatchMs = Date.now();
    const stop = startEventLoopFreezeWatch('daemon', (fields) => {
        warnings.push(fields);
        receiveWarning(fields);
    }, { readActiveOperations: () => ['session.spawn', 'machine.describe'] });
    try {
        await delay(120);
        assert.equal(warnings.length, 0);
        await observeEventLoopOperation('retained_notice_scan', async () => {
            const until = performance.now() + 350;
            while (performance.now() < until) {
                // A slow asynchronous operation does not block the event loop.
            }
        });
        for (const operation of ['launch_prepare', 'runner_preload']) {
            await observeEventLoopOperation(operation, async () => {
                const until = performance.now() + 140;
                while (performance.now() < until) {
                    // Short synchronous phases can contribute to one longer stall.
                }
            });
        }
        const fields = await Promise.race([
            warning,
            delay(3_000, undefined, { ref: false }),
        ]);
        assert.ok(fields, 'expected a structured warning for the 350 ms freeze');
        assert.equal(fields.processRole, 'daemon');
        assert.deepEqual(fields.operations, ['retained_notice_scan', 'launch_prepare', 'runner_preload', 'session.spawn', 'machine.describe']);
        assert.ok(fields.maxDelayMs >= 200);
        assert.ok(fields.sampleStartedAtMs >= beforeWatchMs && fields.sampleStartedAtMs <= Date.now() - 350);
        await delay(1_100);
        assert.equal(warnings.length, 1, 'a completed interval must not be reported again');
    } finally {
        stop();
    }
});

test('does not fire sampling timers while idle and disarms again after observed work settles', async () => {
    let samples = 0;
    const warnings = [];
    const stop = startEventLoopFreezeWatch('session-host', (fields) => {
        warnings.push(fields);
    }, {
        onSample: () => {
            samples += 1;
        },
    });
    try {
        // Completely idle: 0 timer ticks across more than one report interval.
        await delay(1_250);
        assert.equal(samples, 0, 'idle watch must not wake on a 1s interval');

        // A quick async operation arms the watch for one sample window, then disarms back to idle.
        await observeEventLoopOperation('runner_preload', async () => {
            await delay(20);
        });
        await delay(1_250);
        assert.equal(samples, 1, 'watch should flush once for the completed operation');

        // After settling back to idle, no further periodic ticks may fire.
        await delay(1_250);
        assert.equal(samples, 1, 'watch must disarm to 0 idle wakeups after flushing');
        assert.equal(warnings.length, 0);

        // Re-arming for a later operation still detects a post-await event-loop stall.
        await observeEventLoopOperation('later_async_stall', async () => {
            await delay(40);
            const until = performance.now() + 260;
            while (performance.now() < until) {
                // Synchronous block after an async turn.
            }
        });
        await delay(1_250);
        assert.equal(warnings.length, 1, 're-armed watch must detect post-await stalls');
        assert.deepEqual(warnings[0].operations, ['later_async_stall']);
        assert.ok(warnings[0].maxDelayMs >= 200);
    } finally {
        stop();
    }
});
