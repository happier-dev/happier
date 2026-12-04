import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { observeEventLoopOperation, startEventLoopFreezeWatch } from './eventLoopFreezeWatch.ts';

test('a process freeze is reported once with operation context, even after the operation returns', async () => {
    const warnings = [];
    let receiveWarning;
    const warning = new Promise((resolve) => { receiveWarning = resolve; });
    const stop = startEventLoopFreezeWatch('daemon', (fields) => {
        warnings.push(fields);
        receiveWarning(fields);
    });
    try {
        await delay(120);
        assert.equal(warnings.length, 0);
        await observeEventLoopOperation('retained_notice_scan', async () => {
            const until = performance.now() + 350;
            while (performance.now() < until) {
                // A slow asynchronous operation does not block the event loop.
            }
        });
        const fields = await Promise.race([
            warning,
            delay(3_000, undefined, { ref: false }),
        ]);
        assert.ok(fields, 'expected a structured warning for the 350 ms freeze');
        assert.equal(fields.processRole, 'daemon');
        assert.equal(fields.operation, 'retained_notice_scan');
        assert.ok(fields.maxDelayMs >= 200);
        await delay(1_100);
        assert.equal(warnings.length, 1, 'a completed interval must not be reported again');
    } finally {
        stop();
    }
});
