import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { AccountKvService } from '@happier-dev/plugin-sdk/storage';
import { createHealthCheckSourceAdapter, HEALTH_CHECK_FAILED_EVENT } from './healthObserver.js';

function makeFixture() {
    let time = Date.UTC(2026, 10, 28, 10);
    const rows = new Map<string, { version: number; value: unknown }>();
    const getCalls: string[] = [];
    const setCalls: Array<{ key: string; expectedVersion: number | 'absent' | undefined; value: unknown }> = [];
    let nextSetError: Error | null = null;
    let currentResult: { status: 'up' | 'down'; observedAt: number } | null = { status: 'up', observedAt: time };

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
        async list() { return { items: [] }; },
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

    const adapter = createHealthCheckSourceAdapter(() => time);
    return {
        adapter,
        context,
        definition: definition as any,
        source: source as any,
        rows,
        getCalls,
        setCalls,
        advance(ms: number) { time += ms; },
        setResult(result: { status: 'up' | 'down'; observedAt?: number } | null) {
            currentResult = result ? { status: result.status, observedAt: result.observedAt ?? time } : null;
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
});
