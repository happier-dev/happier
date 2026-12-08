import { describe, expect, it, vi } from 'vitest';
import {
    DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1,
    DEPLOYMENT_RECEIPT_EVENT_REFS_V1,
} from '@happier-dev/plugin-sdk/events';
import type {
    BackgroundServiceContext,
    PluginCheckpointedEventSourceDefinitionV1,
} from '@happier-dev/plugin-sdk/background-services';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createDeploymentReceiptEventSourceAdapter } from './deploymentEvents.js';
import { createJournalExportPage } from './journalExport.js';
import { watchJournal } from './journalWatch.js';

const pluginId = 'happier.machine.services';

describe('machine-services pass 2 cost contracts', () => {
    it('parses large journal export messages without per-character TextEncoder.encode or post-full TextDecoder.decode calls', () => {
        const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
        try {
            const payload = 'hello-🚀-日本語-'.repeat(4000); // ~68 KiB UTF-8
            const raw = new TextEncoder().encode(
                `__CURSOR=cur-1\n_PID=123\n_UID=1000\n_GID=1000\n_COMM=node\n_EXE=/usr/bin/node\nMESSAGE=${payload}\n\n`,
            );
            encodeSpy.mockClear();
            decodeSpy.mockClear();

            const page = createJournalExportPage(512);
            // Feed in 1 KiB chunks to simulate streaming journalctl output
            for (let offset = 0; offset < raw.length; offset += 1024) {
                page.push(raw.subarray(offset, Math.min(raw.length, offset + 1024)));
            }
            const result = page.result();
            expect(result).not.toBeNull();
            expect(result!.truncated).toBe(true);
            expect(Buffer.byteLength(result!.text, 'utf8')).toBeLessThanOrEqual(512);
            expect(Buffer.byteLength(result!.text, 'utf8')).toBeGreaterThan(490);
            expect(result!.next).toEqual({
                cursor: 'cur-1',
                offset: Buffer.byteLength(result!.text, 'utf8'),
                after: false,
            });
            // Must never call TextEncoder.prototype.encode per character
            expect(encodeSpy).toHaveBeenCalledTimes(0);
            // Once full (after 1st 1 KiB chunk), remaining ~67 chunks must not invoke TextDecoder.decode
            expect(decodeSpy.mock.calls.length).toBeLessThanOrEqual(6);
        } finally {
            encodeSpy.mockRestore();
            decodeSpy.mockRestore();
        }
    });

    it('coalesces E x S entity invalidations and S receipt invalidations into 1 wake wave instead of sequential cycles', async () => {
        const listeners = new Map<string, Set<(event: { payload: Record<string, unknown> }) => void | Promise<void>>>();
        const host = {
            subscribe(
                filter: { eventId: string },
                listener: (event: { payload: Record<string, unknown> }) => void | Promise<void>,
            ) {
                let set = listeners.get(filter.eventId);
                if (!set) {
                    set = new Set();
                    listeners.set(filter.eventId, set);
                }
                set.add(listener);
                return { dispose() { set?.delete(listener); } };
            },
        };

        const adapter = createDeploymentReceiptEventSourceAdapter(
            host as unknown as BackgroundServiceContext['services']['events']['host'],
            () => 2000,
        );
        const materialization = { pluginId, machineId: 'machine-a', materializationId: 'installed' };
        const makeDef = (sourceInstanceId: string, localId: string): PluginCheckpointedEventSourceDefinitionV1 => ({
            automationId: '11111111-1111-4111-8111-111111111111',
            triggerId: sourceInstanceId,
            triggerRevision: 1,
            sourceSelectorId: '22222222-2222-4222-8222-222222222222',
            eventRef: { pluginId, localId },
            sourceInstanceId,
            sourceContractVersion: 1,
            sourceConfig: { v: 1, serverId: 'home', observingSince: 1000 },
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
            filter: null,
            maximumObservationAgeMs: null,
        });

        // Register 3 receipt-changed sources + 3 outcome sources via retire()
        const defs = [
            makeDef('changed-1', DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId),
            makeDef('changed-2', DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId),
            makeDef('changed-3', DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId),
            makeDef('failed-1', DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.localId),
            makeDef('succeeded-1', DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId),
            makeDef('cancelled-1', 'deployment-cancelled'),
        ];

        let waveCount = 0;
        let currentWavePromise: Promise<void> | null = null;
        const wokenIds: string[] = [];
        const wake = (sourceInstanceId?: string) => {
            if (sourceInstanceId) wokenIds.push(sourceInstanceId);
            if (!currentWavePromise) {
                waveCount += 1;
                currentWavePromise = new Promise<void>(resolve => {
                    queueMicrotask(() => {
                        currentWavePromise = null;
                        resolve();
                    });
                });
            }
            return currentWavePromise;
        };

        const subscription = adapter.subscribeWake!(wake);
        try {
            await adapter.retire!({
                context: { materialization } as unknown as BackgroundServiceContext,
                definitions: defs,
            });

            // Emit 10 environment deployment entity invalidations hitting 3 changed sources (10 x 3 = 30 before -> 1 wave & 3 wakes after)
            const entityListeners = [...(listeners.get('@happier/account/entities-invalidated') ?? [])];
            expect(entityListeners).toHaveLength(1);
            await entityListeners[0]!({
                payload: {
                    entityIds: Array.from({ length: 10 }, (_, i) => `deployment-environment:env-${i}`),
                },
            });

            expect(waveCount).toBe(1);
            expect(wokenIds).toEqual(['changed-1', 'changed-2', 'changed-3']);

            // Emit 1 receipt invalidation hitting all 6 sources (6 sequential waves before -> 1 wave after)
            waveCount = 0;
            wokenIds.length = 0;
            const receiptListeners = [...(listeners.get('@happier/deployment/receipt-invalidated') ?? [])];
            expect(receiptListeners).toHaveLength(1);
            await receiptListeners[0]!({
                payload: {
                    serverId: 'home',
                    environmentId: 'env-1',
                    deploymentId: 'dep-1',
                    completion: null,
                },
            });

            expect(waveCount).toBe(1);
            expect(wokenIds).toHaveLength(6);
        } finally {
            subscription.dispose();
        }
    });

    it('reuses loaded Environment objects across sibling deployment outcome sources during fullRead (10 -> 0 get calls)', async () => {
        const host = { subscribe: () => ({ dispose() {} }) };
        const adapter = createDeploymentReceiptEventSourceAdapter(
            host as unknown as BackgroundServiceContext['services']['events']['host'],
            () => 2000,
        );
        const materialization = { pluginId, machineId: 'machine-a', materializationId: 'installed' };
        const envIds = Array.from({ length: 10 }, (_, i) => `env-${i}`);
        let envGetCalls = 0;

        const execute = vi.fn(async (actionId: string, input: Record<string, unknown>) => {
            if (actionId === 'deployments.environments.list') {
                return {
                    ok: true,
                    items: envIds.map(id => ({
                        id,
                        purpose: 'standard',
                        projectSourceId: `proj-${id}`,
                        runtimeTargetLinkId: `link-${id}`,
                    })),
                    nextCursor: null,
                    coverage: 'complete',
                };
            }
            if (actionId === 'deployments.receipts.list') {
                const environmentId = String(input.environmentId);
                return {
                    ok: true,
                    items: [{
                        v: 1,
                        id: `receipt-${environmentId}`,
                        environmentId,
                        targetLinkId: `link-${environmentId}`,
                        acceptedExecution: { v: 1, controller: { machineId: 'machine-a', installationId: 'inst-a' } },
                        revision: 1,
                        operation: 'deploy',
                        state: 'succeeded',
                        requestKey: `req-${environmentId}`,
                        requestedByAccountId: 'owner',
                        actionOperationId: `op-${environmentId}`,
                        contentArtifactId: `art-${environmentId}`,
                        contentHeaderVersion: 1,
                        contentBodyVersion: 1,
                        requestedAtMs: 1200,
                        startedAtMs: 1201,
                        settledAtMs: 1500,
                    }],
                    nextCursor: null,
                };
            }
            if (actionId === 'deployments.environments.get') {
                envGetCalls += 1;
                const id = String(input.environmentId);
                return {
                    ok: true,
                    environment: {
                        id,
                        purpose: 'standard',
                        projectSourceId: `proj-${id}`,
                        runtimeTargetLinkId: `link-${id}`,
                    },
                    targetLinks: [],
                };
            }
            throw new Error(`unexpected action: ${actionId}`);
        });

        const context = {
            signal: new AbortController().signal,
            materialization,
            services: { actions: { execute } },
        } as unknown as BackgroundServiceContext;

        const failedDef: PluginCheckpointedEventSourceDefinitionV1 = {
            automationId: '11111111-1111-4111-8111-111111111111',
            triggerId: 'failed',
            triggerRevision: 1,
            sourceSelectorId: '22222222-2222-4222-8222-222222222222',
            eventRef: { pluginId, localId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.localId },
            sourceInstanceId: 'deployment:failed',
            sourceContractVersion: 1,
            sourceConfig: { v: 1, serverId: 'home', observingSince: 1000 },
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
            filter: null,
            maximumObservationAgeMs: null,
        };
        const succeededDef: PluginCheckpointedEventSourceDefinitionV1 = {
            ...failedDef,
            triggerId: 'succeeded',
            eventRef: { pluginId, localId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId },
            sourceInstanceId: 'deployment:succeeded',
        };

        await adapter.retire!({ context, definitions: [failedDef, succeededDef] });
        const failedSource = adapter.decode(failedDef)!;
        const succeededSource = adapter.decode(succeededDef)!;

        // First source runs fullRead and shares receipts with sibling succeededDef
        const failedObs = await adapter.observe({ context, definition: failedDef, source: failedSource });
        expect(failedObs.observations).toHaveLength(0);

        // Second source projects all 10 succeeded receipts without re-fetching any Environment
        const succeededObs = await adapter.observe({ context, definition: succeededDef, source: succeededSource });
        expect(succeededObs.observations).toHaveLength(10);
        expect(envGetCalls).toBe(0);
    });

    it('attaches rotated journal file watchers concurrently in watchJournal (peak >= 4) and disposes cleanly', async () => {
        if (process.platform !== 'linux') return;

        const headerText = Array.from({ length: 12 }, (_, i) => [
            `File path: /var/log/journal/machine/system@${String(i).padStart(2, '0')}.journal`,
            `File ID: ${String(i + 1).padStart(32, '0')}`,
            `Boot ID: ${'a'.repeat(32)}`,
            '',
        ].join('\n')).join('\n');

        let inFlight = 0;
        let peakInFlight = 0;
        let disposedCount = 0;

        const context = {
            signal: new AbortController().signal,
            services: {
                exec: {
                    run: vi.fn(async () => ({
                        stdout: new TextEncoder().encode(headerText),
                        stderr: new Uint8Array(),
                        stdoutTruncated: false,
                        stderrTruncated: false,
                        termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } },
                    })),
                    spawn: vi.fn(async () => {
                        const listeners = new Set<(chunk: { stream: 'stdout' | 'stderr'; data: Uint8Array }) => void>();
                        return {
                            onOutput: (cb: (chunk: { stream: 'stdout' | 'stderr'; data: Uint8Array }) => void) => {
                                listeners.add(cb);
                                return { dispose: async () => { listeners.delete(cb); } };
                            },
                            wait: async () => ({
                                stdout: new Uint8Array(),
                                stderr: new Uint8Array(),
                                stdoutTruncated: false,
                                stderrTruncated: false,
                                termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } },
                            }),
                            dispose: async () => {},
                        };
                    }),
                },
                fs: {
                    observeMachinePath: vi.fn(async ({ absolutePath }: { absolutePath: string }) => {
                        inFlight += 1;
                        peakInFlight = Math.max(peakInFlight, inFlight);
                        await new Promise(resolve => setTimeout(resolve, 15));
                        inFlight -= 1;
                        return {
                            identity: `id:${absolutePath}`,
                            size: 100,
                            read: async () => ({ identity: `id:${absolutePath}`, size: 100 }),
                            dispose: async () => { disposedCount += 1; },
                        };
                    }),
                },
            },
        } as unknown as PluginInvocationContext;

        const watcher = await watchJournal(
            { scope: 'system', unit: 'test.service' },
            { kind: 'watch', maxBytes: 4096, emit: () => {} },
            context,
        );
        try {
            expect(peakInFlight).toBeGreaterThanOrEqual(4);
        } finally {
            await watcher.dispose();
        }
        expect(disposedCount).toBe(12);
    });
});
