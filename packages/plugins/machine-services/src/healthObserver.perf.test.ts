import { describe, expect, it, vi } from 'vitest';
import type { HealthCheckResultV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { PLUGIN_ACCOUNT_STORAGE_LIMITS_V1, type AccountKvService } from '@happier-dev/plugin-sdk/storage';
import { createHealthCheckSourceAdapter, HEALTH_CHECK_FAILED_EVENT } from './healthObserver.js';
import { fitHealthResultCheckpoint } from './healthResultCheckpoint.js';
import { healthResultCheckpointKey } from './healthResultProjection.js';
import { createSavedHealthTransitionReader } from './healthSavedTransitions.js';

function makeFixture() {
    let time = Date.UTC(2026, 10, 28, 10);
    const rows = new Map<string, { version: number; value: unknown }>();
    const getCalls: string[] = [];
    const setCalls: Array<{ key: string; expectedVersion: number | 'absent' | undefined; value: unknown }> = [];
    let nextSetError: Error | null = null;
    let currentResult: Pick<HealthCheckResultV1, 'status' | 'observedAt' | 'cause'> | null = { status: 'up', observedAt: time };

    const kv: AccountKvService = {
        async get<TValue = unknown>(key: string) {
            getCalls.push(key);
            const row = rows.get(key);
            return row ? { key, version: row.version, value: structuredClone(row.value) as TValue } : null;
        },
        async set(key, value, options) {
            setCalls.push({ key, expectedVersion: options?.expectedVersion, value: structuredClone(value) });
            if (nextSetError) {
                const error = nextSetError;
                nextSetError = null;
                throw error;
            }
            const existing = rows.get(key);
            const currentVersion = existing?.version ?? 'absent';
            if (options?.expectedVersion !== undefined && options.expectedVersion !== currentVersion) {
                throw new PluginError({ code: 'plugin_account_kv_conflict', message: 'Version conflict', retryable: true });
            }
            const nextVersion = (existing?.version ?? 0) + 1;
            rows.set(key, { version: nextVersion, value: structuredClone(value) });
            return { version: nextVersion };
        },
        async delete() { return { version: 1, deleted: true as const }; },
        async list<TValue>({ prefix }: { prefix?: string } = {}) {
            return { items: [...rows].filter(([key]) => key.startsWith(prefix ?? ''))
                .map(([key, row]) => ({ key, version: row.version, value: structuredClone(row.value) as TValue })) };
        },
        async transaction() { throw new Error('Unexpected transaction'); },
    };

    const source = {
        v: 1 as const,
        subject: { kind: 'environment' as const, environmentId: 'env-1' },
        checks: [{
            checkId: 'check-1',
            name: 'Web',
            kind: { pluginId: 'happier.machine.services', localId: 'http' },
            binding: { kind: 'healthCheck' as const },
            periodMs: 30_000,
            consecutiveFailuresBeforeAlerting: 1,
            config: { url: 'https://example.test/health' },
        }],
    };
    const definition = {
        automationId: 'auto-1',
        triggerId: 'trig-1',
        triggerRevision: 1,
        sourceInstanceId: 'health:env-1',
        sourceSelectorId: 'sel-1',
        sourceContractVersion: 1,
        eventRef: { pluginId: 'happier.machine.services', localId: HEALTH_CHECK_FAILED_EVENT },
        sourceConfig: source,
        observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: { machineId: 'm1', installationId: 'i1' } },
    };

    const context = {
        signal: new AbortController().signal,
        materialization: { machineId: 'm1', installationId: 'i1' },
        plugin: { id: 'happier.machine.services' },
        services: {
            storage: { account: { kv } },
            healthChecks: {
                async read() {
                    if (!currentResult) return [];
                    return [{
                        checkId: 'check-1',
                        result: {
                            ...currentResult,
                            evidence: {
                                v: 1,
                                items: [{ source: { kind: 'alert', label: 'Web' }, author: { kind: 'process' }, text: currentResult.status === 'up' ? '200 OK' : '503 Down' }],
                            },
                        },
                    }];
                },
            },
        },
    } as any;

    const createAdapter = () => createHealthCheckSourceAdapter(() => time);
    return {
        adapter: createAdapter(),
        createAdapter,
        context,
        definition: definition as any,
        source: source as any,
        rows,
        getCalls,
        setCalls,
        advance(ms: number) { time += ms; },
        setResult(result: (Pick<HealthCheckResultV1, 'status' | 'cause'> & { observedAt?: number }) | null) {
            currentResult = result ? { ...result, observedAt: result.observedAt ?? time } : null;
        },
        injectExternalWrite(key: string) {
            const existing = rows.get(key);
            if (!existing) throw new Error('Expected row');
            const val = structuredClone(existing.value) as Record<string, unknown>;
            rows.set(key, { version: existing.version + 1, value: { basis: val.basis, checks: val.checks } });
        },
        failNextSet(error: Error) { nextSetError = error; },
    };
}

it('replays the committed probe vantage in both health Event paths', async () => {
    const fx = makeFixture();
    const source = { ...fx.source, subject: { kind: 'machineService', machineId: 'subject', serviceId: 'web' } };
    const definition = { ...fx.definition, sourceConfig: source };
    const request = { context: fx.context, definition, definitions: [definition], source };
    const baseline = await fx.adapter.observe(request);
    if (baseline.checkpoint) await fx.adapter.save({ ...request, checkpoint: baseline.checkpoint });
    fx.advance(30_000);
    fx.setResult({ status: 'down', cause: { kind: 'http', vantage: 'outside', observerMachineId: 'm1', httpStatus: 503 } });
    const transition = (await fx.adapter.observe(request)).observations[0]!;
    expect(transition.payload).toMatchObject({ subject: source.subject, transition: 'failed', vantage: 'outside' });
    expect(transition.payload).not.toHaveProperty('httpStatus');

    // Keep the checkpoint before acknowledging the Event and restart the observer.
    // The following native probe independently reports a different basis.
    fx.advance(30_000);
    fx.setResult({ status: 'down', cause: { kind: 'http', vantage: 'sameMachine', observerMachineId: 'subject' } });
    const replay = await fx.createAdapter().observe(request);
    expect(replay.observations).toMatchObject([{
        occurrenceId: transition.occurrenceId, payload: transition.payload,
    }]);

    const reader = createSavedHealthTransitionReader();
    const saved = await reader.observe(fx.context, { ...definition, sourceInstanceId: 'saved-selector' },
        { v: 1, serverId: 'home', observingSince: 0, nativeSourceInstanceId: definition.sourceInstanceId });
    expect(saved.observations).toMatchObject([{
        occurrenceId: transition.occurrenceId, payload: transition.payload,
    }]);
});

describe('the history of a saved check that a person edits', () => {
    type Check = Record<string, unknown>;
    const check = (change: Check) => (source: { checks: Check[] }) => ({ ...source, checks: [{ ...source.checks[0], ...change }] });
    it.each([
        { edit: 'the name', change: check({ name: 'Shop' }), kept: true },
        { edit: 'the interval', change: check({ periodMs: 60_000 }), kept: true },
        { edit: 'the threshold', change: check({ consecutiveFailuresBeforeAlerting: 3 }), kept: true },
        { edit: 'who is told', change: (source: object) => ({ ...source, alerts: { channels: [{ channelId: 'email' }], phases: ['open'] } }), kept: true },
        { edit: 'another check beside it', change: (source: { checks: Check[] }) => ({ ...source,
            checks: [...source.checks, { ...source.checks[0], checkId: 'check-2', config: { url: 'https://example.test/api' } }] }), kept: true },
        { edit: 'the address', change: check({ config: { url: 'https://other.test/health' } }), kept: false },
        { edit: 'the kind', change: check({ kind: { pluginId: 'happier.machine.services', localId: 'tcp' } }), kept: false },
        { edit: 'the expected answer', change: check({ config: { url: 'https://example.test/health', expectStatus: 204 } }), kept: false },
        { edit: 'the computer that checks', change: (source: object) => source, machineId: 'm2', kept: false },
    ])('changing $edit keeps it: $kept', async ({ change, machineId, kept }) => {
        const fx = makeFixture();
        await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        fx.advance(30_000);
        fx.setResult({ status: 'down' });
        const read = fx.context.services.healthChecks.read;
        fx.context.services.healthChecks.read = async ({ checkIds }: { checkIds: string[] }) => {
            const [answer] = await read();
            return checkIds.map(checkId => ({ ...answer, checkId }));
        };
        const source = change(fx.source) as typeof fx.source;
        const definition = { ...fx.definition, triggerRevision: 2, sourceConfig: source };
        const context = machineId ? { ...fx.context, materialization: { ...fx.context.materialization, machineId } } : fx.context;
        await fx.adapter.observe({ context, definition, definitions: [definition], source });
        const stored = [...fx.rows.values()][0]!.value as { current: { checks: unknown[] } };
        expect(stored.current.checks[0]).toMatchObject({ checkId: 'check-1', result: { status: 'down' },
            history: { days: [{ up: kept ? 1 : 0, down: 1 }] } });
        expect((stored.current.checks[0] as { recentResults: unknown[] }).recentResults).toHaveLength(kept ? 2 : 1);
    });
});

describe('healthObserver performance (W3-8)', () => {
    it('commits current + transitions + pending in 1 storage.set on transition and uses 0 KV calls on unchanged steady-state warm ticks', async () => {
        const fx = makeFixture();

        // Tick 1 (cold start, up): 1 get, 1 set (current + baseline), then save() clears ack
        const tick1 = await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        expect(fx.getCalls).toHaveLength(1);
        expect(fx.setCalls).toHaveLength(1);
        if (tick1.checkpoint) {
            await fx.adapter.save({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source, checkpoint: tick1.checkpoint });
        }

        // Tick 2 (warm unchanged steady-state, same up result): 0 gets and 0 sets!
        fx.getCalls.length = 0;
        fx.setCalls.length = 0;
        fx.advance(30_000);
        // Same observedAt / result => unchanged projection
        const tick2 = await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        expect(tick2.observations).toHaveLength(0);
        expect(fx.getCalls).toHaveLength(0);
        expect(fx.setCalls).toHaveLength(0);

        // Tick 3 (warm transition up -> down): 0 gets and 1 combined storage.set (not 2 back-to-back sets)!
        fx.getCalls.length = 0;
        fx.setCalls.length = 0;
        fx.advance(30_000);
        fx.setResult({ status: 'down' });
        const tick3 = await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        expect(tick3.observations).toHaveLength(1);
        expect(fx.getCalls).toHaveLength(0);
        expect(fx.setCalls).toHaveLength(1);
        const committed = fx.setCalls[0]!.value as any;
        expect(committed.current?.checks?.[0]?.result?.status).toBe('down');
        expect(committed.transitions).toHaveLength(1);
        expect(committed.pending).toHaveLength(1);
    });

    it('falls back to storage.get on CAS version conflict and retries cleanly', async () => {
        const fx = makeFixture();
        const tick1 = await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        if (tick1.checkpoint) {
            await fx.adapter.save({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source, checkpoint: tick1.checkpoint });
        }
        const key = [...fx.rows.keys()][0]!;
        fx.injectExternalWrite(key);

        fx.getCalls.length = 0;
        fx.setCalls.length = 0;
        fx.advance(30_000);
        fx.setResult({ status: 'down' });
        const tick2 = await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        expect(tick2.observations).toHaveLength(1);
        // 1 fallback get after CAS conflict, 2 sets (1 conflicted optimistic + 1 succeeded after fallback)
        expect(fx.getCalls).toHaveLength(1);
        expect(fx.setCalls).toHaveLength(2);
    });

    it('still persists early current write before throwing when a selected check is missing a result', async () => {
        const fx = makeFixture();
        // Add a second check whose result is missing while check-1 returns a result
        const twoChecksSource = {
            ...fx.source,
            checks: [
                fx.source.checks[0],
                { ...fx.source.checks[0], checkId: 'check-2', name: 'API' },
            ],
        };
        await expect(fx.adapter.observe({
            context: fx.context,
            definition: { ...fx.definition, sourceConfig: twoChecksSource },
            definitions: [{ ...fx.definition, sourceConfig: twoChecksSource }],
            source: twoChecksSource,
        })).rejects.toMatchObject({ code: 'health_check_result_unavailable' });
        expect(fx.setCalls).toHaveLength(1);
    });

    it('clears cached state.stored on non-conflict storage.set errors so the next tick falls back to storage.get', async () => {
        const fx = makeFixture();
        const tick1 = await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        if (tick1.checkpoint) {
            await fx.adapter.save({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source, checkpoint: tick1.checkpoint });
        }
        const key = [...fx.rows.keys()][0]!;
        fx.injectExternalWrite(key);

        fx.getCalls.length = 0;
        fx.setCalls.length = 0;
        fx.advance(30_000);
        fx.setResult({ status: 'down' });
        fx.failNextSet(new PluginError({ code: 'plugin_account_storage_outcome_unknown', message: 'Outcome unknown', retryable: true }));
        await expect(fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source }))
            .rejects.toMatchObject({ code: 'plugin_account_storage_outcome_unknown' });

        // Next tick MUST fall back to storage.get rather than trusting stale cached state.stored!
        fx.getCalls.length = 0;
        fx.setCalls.length = 0;
        const tick3 = await fx.adapter.observe({ context: fx.context, definition: fx.definition, definitions: [fx.definition], source: fx.source });
        expect(tick3.observations).toHaveLength(1);
        expect(fx.getCalls).toHaveLength(1);
        expect(fx.setCalls).toHaveLength(1);
    });

    it('fits steady-state 1-sample overflow in <= 2 JSON.stringify passes (M2)', () => {
        const limit = PLUGIN_ACCOUNT_STORAGE_LIMITS_V1.maximumValueEncodedBytes;
        const baseTime = Date.UTC(2026, 10, 28, 10);
        const recentResults: Array<{ status: 'up'; observedAt: number; latencyMs: number }> = [];
        const makeCheckpoint = () => ({
            basis: 'b1',
            checks: [{ checkId: 'check-1', status: 'up' as const, ordinal: 1 }],
            current: {
                v: 1 as const,
                updatedAt: baseTime,
                checks: [{
                    checkId: 'check-1',
                    name: 'Web',
                    recentResults,
                    recentResultsCoverage: 'partial' as const,
                    recentResultsOmittedThrough: baseTime - 30_000,
                }],
            },
        });
        // Fill just past the limit by 1 sample.
        let i = 0;
        while (Buffer.byteLength(JSON.stringify(makeCheckpoint()), 'utf8') <= limit) {
            recentResults.push({ status: 'up', observedAt: baseTime + i * 30_000, latencyMs: 12 });
            i += 1;
        }
        const checkpoint = makeCheckpoint();
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const fitted = fitHealthResultCheckpoint(checkpoint as any);
            expect(Buffer.byteLength(JSON.stringify(fitted), 'utf8')).toBeLessThanOrEqual(limit);
            // Exclude the assertion's own JSON.stringify call above by reading count before it:
            const callsInsideFit = stringifySpy.mock.calls.length - 1;
            expect(callsInsideFit).toBeLessThanOrEqual(2);
            expect(fitted.current!.checks[0]!.recentResults!.length).toBe(recentResults.length - 1);
            // Bit-for-bit identical to dropping the single oldest sample:
            expect(fitted.current!.checks[0]!.recentResults).toEqual(recentResults.slice(1));
            expect(fitted.current!.checks[0]!.recentResultsOmittedThrough).toBe(recentResults[0]!.observedAt);
            expect(fitted.current!.checks[0]!.recentResultsCoverage).toBe('partial');
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('wakes only matching scoped listeners on canonical hashed keys and reads invalidated KV keys concurrently (M2)', async () => {
        const handlers = new Map<string, (event: any) => Promise<void>>();
        const host = {
            subscribe(spec: { eventId: string }, handler: (event: any) => Promise<void>) {
                handlers.set(spec.eventId, handler);
                return { dispose() { handlers.delete(spec.eventId); } };
            },
        } as any;
        const reader = createSavedHealthTransitionReader(host);
        let inFlight = 0;
        let maxInFlight = 0;
        const nativeIds = ['saved-1', 'saved-2', 'saved-3', 'saved-4', 'saved-5'];
        const keyToNativeId = new Map(nativeIds.map(id => [healthResultCheckpointKey(id), id]));
        const makeRow = (nativeId: string) => ({
            basis: 'b1',
            checks: [{ checkId: 'c1', status: 'up', ordinal: 1 }],
            source: { sourceInstanceId: nativeId, subject: { kind: 'environment', environmentId: 'env-1' } },
            transitions: [],
        });
        const kv: AccountKvService = {
            async get<TValue = unknown>(key: string) {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise(resolve => setTimeout(resolve, 15));
                inFlight -= 1;
                const nativeId = keyToNativeId.get(key)!;
                return { key, version: 1, value: makeRow(nativeId) as TValue };
            },
            async set() { return { version: 1 }; },
            async delete() { return { version: 1, deleted: true as const }; },
            async list() {
                return {
                    items: nativeIds.map(id => ({
                        key: healthResultCheckpointKey(id),
                        version: 1,
                        value: makeRow(id),
                    })),
                };
            },
            async transaction() { throw new Error('Unexpected'); },
        };
        const context = {
            signal: new AbortController().signal,
            services: { storage: { account: { kv } } },
        } as any;
        const makeDef = (id: string) => ({
            sourceInstanceId: id,
            sourceContractVersion: 1,
            eventRef: { pluginId: 'happier.machine.services', localId: HEALTH_CHECK_FAILED_EVENT },
        } as any);
        const woken: string[] = [];
        const sub = reader.subscribeWake(async (id) => { if (id) woken.push(id); });
        try {
            // Register 5 scoped listeners + 1 wildcard listener
            for (const idx of [1, 2, 3, 4, 5]) {
                await reader.observe(context, makeDef(`listener-${idx}`), {
                    v: 1, serverId: 's1', nativeSourceInstanceId: `saved-${idx}`, observingSince: 0,
                });
            }
            await reader.observe(context, makeDef('listener-wildcard'), {
                v: 1, serverId: 's1', observingSince: 0,
            });

            // 1) Single-key invalidation for canonical hashed key of saved-2 should wake ONLY listener-2 and listener-wildcard (2 wakes, not 6)
            const onAccount = handlers.get('@happier/account/entities-invalidated')!;
            await onAccount({
                payload: {
                    dataKvChanges: [{
                        pluginId: 'happier.machine.services',
                        keys: [healthResultCheckpointKey('saved-2')],
                    }],
                },
            });
            expect(woken.sort()).toEqual(['listener-2', 'listener-wildcard']);

            // 2) Multi-key invalidation (4 keys) should read KV concurrently (maxInFlight >= 4)
            woken.length = 0;
            await onAccount({
                payload: {
                    dataKvChanges: [{
                        pluginId: 'happier.machine.services',
                        keys: ['saved-1', 'saved-2', 'saved-3', 'saved-4'].map(id => healthResultCheckpointKey(id)),
                    }],
                },
            });
            await reader.observe(context, makeDef('listener-wildcard'), {
                v: 1, serverId: 's1', observingSince: 0,
            });
            expect(maxInFlight).toBeGreaterThanOrEqual(4);
        } finally {
            sub.dispose();
        }
    });
});
