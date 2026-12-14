import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit';
import { createSyncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';

import {
    markNativeCryptoWorkerQueueActive,
    markNativeCryptoWorkerQueueQuiescent,
    resetNativeCryptoWorkerQueueLifecycleForTests,
    runNativeCryptoWorkerQueuedBatch,
} from './nativeCryptoWorkerQueue';
import {
    normalizeNativeCryptoWorkerRouting,
    resetNativeCryptoWorkerCapabilityCacheForTests,
    runNativeCryptoWorkerBatch,
} from './nativeCryptoWorkerRouting';
import {
    NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON,
    NativeCryptoWorkerUnavailableError,
    type NativeCryptoWorkerCapability,
} from './types';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

const unavailableCapability: NativeCryptoWorkerCapability = {
    available: false,
    failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing,
};

const availableCapability: NativeCryptoWorkerCapability = {
    available: true,
    failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.ok,
    nativeVersion: 1,
};

async function getPromiseSettlement<T>(promise: Promise<T>): Promise<PromiseSettledResult<T> | null> {
    let settlement: PromiseSettledResult<T> | null = null;
    promise.then(
        (value) => {
            settlement = { status: 'fulfilled', value };
        },
        (reason: unknown) => {
            settlement = { status: 'rejected', reason };
        },
    );
    await Promise.resolve();
    return settlement;
}

describe('normalizeNativeCryptoWorkerRouting', () => {
    it('pins canonical defaults', () => {
        expect(normalizeNativeCryptoWorkerRouting()).toMatchObject({
            mode: 'off',
            maxBatchSize: 64,
            minBatchSize: 1,
            minPayloadBytes: 512,
            timeoutMs: 5000,
            logFallbacks: false,
            telemetryEnabled: false,
            streamingSampleRate: 1,
            capabilityStalenessMs: 300_000,
        });
    });

    it('clamps invalid values without accepting unsafe mode strings', () => {
        expect(normalizeNativeCryptoWorkerRouting({
            mode: 'require',
            maxBatchSize: 0,
            minBatchSize: 0,
            minPayloadBytes: -1,
            timeoutMs: 0,
            streamingSampleRate: 2,
            capabilityStalenessMs: 10,
        })).toMatchObject({
            mode: 'require',
            maxBatchSize: 1,
            minBatchSize: 1,
            minPayloadBytes: 0,
            timeoutMs: 100,
            streamingSampleRate: 1,
            capabilityStalenessMs: 1000,
        });

        expect(normalizeNativeCryptoWorkerRouting({ mode: 'unexpected' as never }).mode).toBe('off');
        expect(normalizeNativeCryptoWorkerRouting()).not.toHaveProperty('internalParallelism');
    });

    it('clamps production dispatch ranges to the documented table', () => {
        expect(normalizeNativeCryptoWorkerRouting({
            maxBatchSize: 999,
            minPayloadBytes: 999_999,
            timeoutMs: 50,
            capabilityStalenessMs: 9_999_999,
        })).toMatchObject({
            maxBatchSize: 512,
            minPayloadBytes: 65_536,
            timeoutMs: 100,
            capabilityStalenessMs: 3_600_000,
        });
    });
});

describe('runNativeCryptoWorkerBatch', () => {
    beforeEach(() => {
        resetNativeCryptoWorkerCapabilityCacheForTests();
    });

    it('uses reference work without probing native when mode is off', async () => {
        const probe = vi.fn(async () => availableCapability);
        const nativeRun = vi.fn(async () => ['native']);
        const referenceRun = vi.fn(async () => ['reference']);

        const result = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'off' },
            itemCount: 4,
            payloadBytes: 50_000,
            probe,
            nativeRun,
            referenceRun,
        });

        expect(result).toEqual({ status: 'ok', source: 'reference', items: ['reference'] });
        expect(probe).not.toHaveBeenCalled();
        expect(nativeRun).not.toHaveBeenCalled();
        expect(referenceRun).toHaveBeenCalledTimes(1);
    });

    it('falls back in auto mode when native is unavailable', async () => {
        const result = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto' },
            itemCount: 4,
            payloadBytes: 50_000,
            probe: async () => unavailableCapability,
            nativeRun: async () => ['native'],
            referenceRun: async () => ['reference'],
        });

        expect(result).toEqual({ status: 'ok', source: 'reference', items: ['reference'] });
    });

    it('falls back in auto mode when the native capability probe exceeds the routing timeout', async () => {
        vi.useFakeTimers();
        try {
            const result = runNativeCryptoWorkerBatch({
                operation: 'decryptSecretboxJson',
                routing: { mode: 'auto', timeoutMs: 100, minPayloadBytes: 0 },
                itemCount: 4,
                payloadBytes: 50_000,
                probe: () => createDeferred<NativeCryptoWorkerCapability>().promise,
                nativeRun: async () => ['native'],
                referenceRun: async () => ['reference-after-probe-timeout'],
            });

            await Promise.resolve();
            expect(await getPromiseSettlement(result)).toBeNull();

            await vi.advanceTimersByTimeAsync(100);
            expect(await getPromiseSettlement(result)).toEqual({
                status: 'fulfilled',
                value: {
                    status: 'ok',
                    source: 'reference',
                    items: ['reference-after-probe-timeout'],
                },
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not blame a healthy worker when a JS long task made the routing deadline fire late', async () => {
        // The bound detects a hung native worker. A completion waiting behind a blocked JS thread is not one.
        const timeoutMs = 100;
        const capabilityKey = {};
        let settleNative: ((items: string[]) => void) | undefined;
        let references = 0;
        const result = runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', timeoutMs, minPayloadBytes: 0 },
            itemCount: 4,
            payloadBytes: 50_000,
            capabilityCacheKey: capabilityKey,
            probe: async () => availableCapability,
            nativeRun: () => new Promise<string[]>((resolve) => { settleNative = resolve; }),
            referenceRun: async () => { references += 1; return ['reference']; },
        });
        while (!settleNative) await new Promise((resolve) => setTimeout(resolve, 0));
        // Delivered just after the deadline: both are due when the thread frees, the deadline first.
        setTimeout(() => settleNative?.(['native']), timeoutMs + 1);
        const blockedUntil = performance.now() + timeoutMs * 3;
        while (performance.now() < blockedUntil) { /* the JS thread's long task */ }

        await expect(result).resolves.toEqual({ status: 'ok', source: 'native', items: ['native'] });
        expect(references).toBe(0);
        resetNativeCryptoWorkerCapabilityCacheForTests();
    });

    it('does not degrade the capability when a deliberate suspension outlasts the routing timeout', async () => {
        // `timeoutMs` is a dispatch budget, not a wall clock over the app being
        // backgrounded: the queue suspends regular dispatch on purpose, so the
        // native run must not be started — and timed — until dispatch resumes.
        resetNativeCryptoWorkerQueueLifecycleForTests();
        markNativeCryptoWorkerQueueQuiescent();
        vi.useFakeTimers();
        try {
            let nativeRuns = 0;
            const result = runNativeCryptoWorkerBatch({
                operation: 'decryptSecretboxJson',
                routing: { mode: 'auto', timeoutMs: 100, minPayloadBytes: 0 },
                itemCount: 4,
                payloadBytes: 50_000,
                probe: async () => availableCapability,
                nativeRun: async () => { nativeRuns += 1; return ['native']; },
                referenceRun: async () => ['reference-after-suspension'],
            });

            await vi.advanceTimersByTimeAsync(500);
            expect(nativeRuns).toBe(0);
            expect(await getPromiseSettlement(result)).toBeNull();

            await markNativeCryptoWorkerQueueActive();
            await vi.advanceTimersByTimeAsync(1);
            expect(await getPromiseSettlement(result)).toEqual({
                status: 'fulfilled',
                value: { status: 'ok', source: 'native', items: ['native'] },
            });
        } finally {
            vi.useRealTimers();
            resetNativeCryptoWorkerQueueLifecycleForTests();
            resetNativeCryptoWorkerCapabilityCacheForTests();
        }
    });

    it('rejects in require mode when the native capability probe exceeds the routing timeout', async () => {
        vi.useFakeTimers();
        try {
            const result = runNativeCryptoWorkerBatch({
                operation: 'decryptSecretboxJson',
                routing: { mode: 'require', timeoutMs: 100, minPayloadBytes: 0 },
                itemCount: 4,
                payloadBytes: 50_000,
                probe: () => createDeferred<NativeCryptoWorkerCapability>().promise,
                nativeRun: async () => ['native'],
                referenceRun: async () => ['reference'],
            });

            await Promise.resolve();
            expect(await getPromiseSettlement(result)).toBeNull();
            await vi.advanceTimersByTimeAsync(100);
            const settlement = await getPromiseSettlement(result);
            expect(settlement?.status).toBe('rejected');
            if (settlement?.status === 'rejected') {
                expect(settlement.reason).toEqual(expect.objectContaining({
                    message: 'native crypto worker timed out',
                }));
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('fails in require mode when native is unavailable', async () => {
        await expect(runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'require' },
            itemCount: 4,
            payloadBytes: 50_000,
            probe: async () => unavailableCapability,
            nativeRun: async () => ['native'],
            referenceRun: async () => ['reference'],
        })).rejects.toMatchObject({
            code: 'native_crypto_worker_unavailable',
            failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing,
        });
    });

    it.each(['probe', 'dispatch'] as const)('opens the next X-Wing box after a %s timeout', async (phase) => {
        vi.useFakeTimers();
        try {
            const options = {
                operation: 'openXWingBoxV1' as const,
                opensXWing: true,
                routing: { mode: 'require' as const },
                itemCount: 1,
                payloadBytes: 1200,
                capabilityCacheKey: {},
                probe: async () => availableCapability,
                nativeRun: async () => ['opened'],
                referenceRun: async () => { throw new Error('Unexpected portable open'); },
            };
            const timedOut = runNativeCryptoWorkerBatch({
                ...options,
                ...(phase === 'probe'
                    ? { probe: () => createDeferred<NativeCryptoWorkerCapability>().promise }
                    : { nativeRun: () => createDeferred<readonly string[]>().promise }),
            });
            const refusal = expect(timedOut).rejects.toBeInstanceOf(Error);
            await vi.advanceTimersByTimeAsync(5000);
            await refusal;

            await expect(runNativeCryptoWorkerBatch(options)).resolves.toEqual({
                status: 'ok', source: 'native', items: ['opened'],
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['required X-Wing', 'ordinary'] as const)(
        'settles the next %s batch after a native dispatch never returns',
        async (nextKind) => {
            vi.useFakeTimers();
            vi.stubGlobal('__DEV__', false);
            try {
                const worker = {};
                const scope = { accountId: 'account', serverId: 'server', generation: 1 };
                const probe = vi.fn(async () => availableCapability);
                const dispatch = vi.fn(async (items: readonly string[]) => {
                    if (items.includes('hung') || nextKind === 'ordinary') {
                        return createDeferred<readonly string[]>().promise;
                    }
                    return items.map((item) => `native:${item}`);
                });
                const run = (item: string, opensXWing: boolean) => runNativeCryptoWorkerBatch({
                    operation: 'decryptDataKeyEnvelopeV1',
                    opensXWing,
                    routing: { mode: 'auto' },
                    itemCount: 1,
                    payloadBytes: 1200,
                    capabilityCacheKey: worker,
                    probe,
                    nativeRun: (signal) => runNativeCryptoWorkerQueuedBatch({
                        owner: worker, operation: 'decryptDataKeyEnvelopeV1', scope,
                        maxBatchSize: 1, items: [item], signal, dispatch,
                    }),
                    referenceRun: async () => {
                        if (opensXWing) throw new Error('Unexpected portable open');
                        return [`reference:${item}`];
                    },
                });

                const first = expect(run('hung', true)).rejects.toBeInstanceOf(NativeCryptoWorkerUnavailableError);
                await vi.advanceTimersByTimeAsync(5000);
                await first;
                expect(dispatch).toHaveBeenCalledTimes(1);

                const required = nextKind === 'required X-Wing';
                const next = run('next', required);
                await vi.advanceTimersByTimeAsync(0);
                expect(await getPromiseSettlement(next)).toEqual({
                    status: 'fulfilled',
                    value: required
                        ? { status: 'ok', source: 'native', items: ['native:next'] }
                        : { status: 'ok', source: 'reference', items: ['reference:next'] },
                });
                expect(probe).toHaveBeenCalledTimes(required ? 2 : 1);
            } finally {
                vi.unstubAllGlobals();
                vi.useRealTimers();
            }
        },
    );

    it('keeps ordinary work on JS after a successful required X-Wing recovery probe', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('__DEV__', false);
        try {
            const worker = {};
            const scope = { accountId: 'account', serverId: 'server', generation: 1 };
            const probe = vi.fn(async () => availableCapability);
            const dispatch = vi.fn(async (items: readonly string[]) => {
                if (!items.includes('xwing')) return createDeferred<readonly string[]>().promise;
                return ['opened'];
            });
            const run = (item: string, opensXWing: boolean) => runNativeCryptoWorkerBatch({
                operation: 'decryptDataKeyEnvelopeV1',
                opensXWing,
                routing: { mode: 'auto' },
                itemCount: 1,
                payloadBytes: 1200,
                capabilityCacheKey: worker,
                probe,
                nativeRun: (signal) => runNativeCryptoWorkerQueuedBatch({
                    owner: worker, operation: 'decryptDataKeyEnvelopeV1', scope,
                    maxBatchSize: 1, items: [item], signal, dispatch,
                }),
                referenceRun: async () => {
                    if (opensXWing) throw new Error('Unexpected portable open');
                    return ['reference'];
                },
            });

            const ordinaryResult = { status: 'ok', source: 'reference', items: ['reference'] };
            const first = run('ordinary-first', false);
            await vi.advanceTimersByTimeAsync(5000);
            await expect(first).resolves.toEqual(ordinaryResult);
            await expect(run('xwing', true)).resolves.toEqual({ status: 'ok', source: 'native', items: ['opened'] });

            const next = run('ordinary-next', false);
            await vi.advanceTimersByTimeAsync(0);
            expect(await getPromiseSettlement(next)).toEqual({ status: 'fulfilled', value: ordinaryResult });
            expect(dispatch.mock.calls.map(([items]) => items)).toEqual([['ordinary-first'], ['xwing']]);
        } finally {
            vi.unstubAllGlobals();
            vi.useRealTimers();
        }
    });

    it('routes a fixed-size iOS envelope even when both generic floors would decline it', async () => {
        const result = await runNativeCryptoWorkerBatch({
            operation: 'decryptDataKeyEnvelopeV1',
            routing: { mode: 'auto', minBatchSize: 2 },
            itemCount: 1,
            payloadBytes: 505,
            probe: async () => ({ ...availableCapability, supportedOperations: ['decryptDataKeyEnvelopeV1'] }),
            nativeRun: async () => ['opened-by-worker'],
            referenceRun: async () => ['opened-inline'],
        });

        expect(result).toEqual({ status: 'ok', source: 'native', items: ['opened-by-worker'] });
    });

    it('falls back if an admitted iOS envelope runs past the native dispatch deadline', async () => {
        vi.useFakeTimers();
        try {
            const result = runNativeCryptoWorkerBatch({
                operation: 'decryptDataKeyEnvelopeV1',
                routing: { mode: 'auto', timeoutMs: 100 },
                itemCount: 1,
                payloadBytes: 505,
                probe: async () => availableCapability,
                nativeRun: () => createDeferred<readonly string[]>().promise,
                referenceRun: async () => ['opened-inline'],
            });

            await vi.advanceTimersByTimeAsync(99);
            expect(await getPromiseSettlement(result)).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            expect(await getPromiseSettlement(result)).toEqual({
                status: 'fulfilled',
                value: { status: 'ok', source: 'reference', items: ['opened-inline'] },
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('uses reference work for JSON batches below payload threshold', async () => {
        const probe = vi.fn(async () => availableCapability);
        const nativeRun = vi.fn(async () => ['native']);
        const referenceRun = vi.fn(async () => ['reference']);

        const result = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', minPayloadBytes: 512 },
            itemCount: 3,
            payloadBytes: 128,
            probe,
            nativeRun,
            referenceRun,
        });

        expect(result.source).toBe('reference');
        expect(probe).not.toHaveBeenCalled();
        expect(nativeRun).not.toHaveBeenCalled();
    });

    it('returns cancelled when a signal aborts queued native work before dispatch', async () => {
        const owner = {};
        const scope = { accountId: 'account', serverId: 'server', generation: 1 };
        const firstDispatch = createDeferred<readonly string[]>();
        const controller = new AbortController();
        const dispatches: string[][] = [];
        let dispatchCount = 0;
        const dispatch = async (items: readonly string[]) => {
            dispatches.push([...items]);
            dispatchCount += 1;
            if (dispatchCount === 1) {
                return await firstDispatch.promise;
            }
            return items.map((item) => `native:${item}`);
        };
        const first = runNativeCryptoWorkerQueuedBatch({
            owner,
            operation: 'decryptSecretboxJson',
            scope,
            maxBatchSize: 1,
            items: ['first'],
            dispatch,
        });
        await Promise.resolve();
        expect(dispatches).toEqual([['first']]);

        const referenceRun = vi.fn(async () => ['reference']);
        const result = runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', minPayloadBytes: 0 },
            itemCount: 1,
            payloadBytes: 1,
            signal: controller.signal,
            probe: async () => availableCapability,
            nativeRun: () => runNativeCryptoWorkerQueuedBatch({
                owner,
                operation: 'decryptSecretboxJson',
                scope,
                maxBatchSize: 1,
                items: ['second'],
                signal: controller.signal,
                dispatch,
            }),
            referenceRun,
        });
        await Promise.resolve();
        controller.abort();

        firstDispatch.resolve(['native:first']);

        await expect(first).resolves.toEqual(['native:first']);
        await expect(result).resolves.toEqual({ status: 'cancelled', source: 'cancelled', items: [] });
        expect(referenceRun).not.toHaveBeenCalled();
        expect(dispatches).toEqual([['first']]);
    });

    it('drops cancelled batches before dispatch', async () => {
        const controller = new AbortController();
        controller.abort();
        const nativeRun = vi.fn(async () => ['native']);
        const referenceRun = vi.fn(async () => ['reference']);

        const result = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto' },
            itemCount: 4,
            payloadBytes: 50_000,
            signal: controller.signal,
            probe: async () => availableCapability,
            nativeRun,
            referenceRun,
        });

        expect(result).toEqual({ status: 'cancelled', source: 'cancelled', items: [] });
        expect(nativeRun).not.toHaveBeenCalled();
        expect(referenceRun).not.toHaveBeenCalled();
    });

    it('drops stale native results after dispatch', async () => {
        const result = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto' },
            itemCount: 4,
            payloadBytes: 50_000,
            probe: async () => availableCapability,
            nativeRun: async () => ['native'],
            referenceRun: async () => ['reference'],
            isScopeCurrent: () => false,
        });

        expect(result).toEqual({ status: 'stale', source: 'native', items: [] });
    });

    it('records per-dispatch native capability probe duration when telemetry is enabled', async () => {
        let now = 100;
        const telemetry = createSyncPerformanceTelemetry({
            enabled: true,
            slowThresholdMs: 1,
            now: () => now,
        });

        const result = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', minPayloadBytes: 0, telemetryEnabled: true },
            telemetry,
            now: () => now,
            itemCount: 2,
            payloadBytes: 2048,
            probe: async () => {
                now = 107;
                return {
                    ...availableCapability,
                    warmupMs: 6,
                };
            },
            nativeRun: async () => ['native-a', 'native-b'],
            referenceRun: async () => ['reference'],
        });

        expect(result).toEqual({ status: 'ok', source: 'native', items: ['native-a', 'native-b'] });
        expect(telemetry.snapshot().events).toEqual([
            expect.objectContaining({
                name: 'sync.crypto.worker.probe',
                count: 1,
                totalMs: 7,
                p99Ms: 16,
                fields: expect.objectContaining({
                    operation: 2,
                    items: 2,
                    payloadBytes: 2048,
                    available: 1,
                    failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.ok,
                    warmupMs: 6,
                }),
            }),
        ]);
    });

    it('invalidates a cached capability when native dispatch reports the module unavailable', async () => {
        const capabilityCacheKey = {};
        let probeCount = 0;
        let dispatchCount = 0;

        const first = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', minPayloadBytes: 0 },
            capabilityCacheKey,
            itemCount: 2,
            payloadBytes: 2048,
            probe: async () => {
                probeCount += 1;
                return availableCapability;
            },
            nativeRun: async () => {
                dispatchCount += 1;
                throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
            },
            referenceRun: async () => ['reference-after-unavailable'],
        });

        expect(first).toEqual({
            status: 'ok',
            source: 'reference',
            items: ['reference-after-unavailable'],
        });

        const second = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', minPayloadBytes: 0 },
            capabilityCacheKey,
            itemCount: 2,
            payloadBytes: 2048,
            probe: async () => {
                probeCount += 1;
                return availableCapability;
            },
            nativeRun: async () => {
                dispatchCount += 1;
                return ['native-after-reprobe'];
            },
            referenceRun: async () => ['reference'],
        });

        expect(second).toEqual({
            status: 'ok',
            source: 'native',
            items: ['native-after-reprobe'],
        });
        expect(dispatchCount).toBe(2);
        expect(probeCount).toBe(2);
    });

    it('degrades a cached capability after a native decrypt failure in auto mode', async () => {
        const capabilityCacheKey = {};
        let probeCount = 0;
        let dispatchCount = 0;

        const first = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', minPayloadBytes: 0 },
            capabilityCacheKey,
            itemCount: 2,
            payloadBytes: 2048,
            probe: async () => {
                probeCount += 1;
                return availableCapability;
            },
            nativeRun: async () => {
                dispatchCount += 1;
                throw new Error('native bridge crashed');
            },
            referenceRun: async () => ['reference-after-runtime-failure'],
        });

        expect(first).toEqual({
            status: 'ok',
            source: 'reference',
            items: ['reference-after-runtime-failure'],
        });

        const second = await runNativeCryptoWorkerBatch({
            operation: 'decryptSecretboxJson',
            routing: { mode: 'auto', minPayloadBytes: 0 },
            capabilityCacheKey,
            itemCount: 2,
            payloadBytes: 2048,
            probe: async () => {
                probeCount += 1;
                return availableCapability;
            },
            nativeRun: async () => {
                dispatchCount += 1;
                return ['native-after-degrade'];
            },
            referenceRun: async () => ['reference-after-degrade'],
        });

        expect(second).toEqual({
            status: 'ok',
            source: 'reference',
            items: ['reference-after-degrade'],
        });
        expect(dispatchCount).toBe(1);
        expect(probeCount).toBe(1);
    });
});
