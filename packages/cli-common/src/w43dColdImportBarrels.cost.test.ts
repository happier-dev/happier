import { afterEach, describe, expect, it, vi } from 'vitest';

describe('W43-D cli-common cold-import barrel cost contracts', () => {
    afterEach(() => {
        vi.doUnmock('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        vi.doUnmock('@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1');
        vi.doUnmock('@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1');
        vi.doUnmock('@happier-dev/protocol/usage/usageWorkEvidence');
        vi.doUnmock('@happier-dev/protocol/plugins/ui/client');
        vi.doUnmock('@happier-dev/protocol/actions/actionExecutionResult');
        vi.doUnmock('@happier-dev/protocol/plugins/contributions/workItems');
        vi.doUnmock('@happier-dev/protocol/plugins/contributions/machineProvisioners');
        vi.doUnmock('@happier-dev/protocol/organizationPolicy/organizationPolicyV1');
        vi.doUnmock('./agents/install/runtimeInstallFailureHandling.js');
        vi.doUnmock('./systemTasks/kinds/relayRuntimeKinds.js');
        vi.doUnmock('./systemTasks/ssh/remoteBootstrapCommandBuilder.js');
        vi.resetModules();
    });

    it('imports sessionMetadata barrel with 0 eager protocol schema loads', async () => {
        let metadataSchemasLoads = 0;
        let displayProjectionLoads = 0;
        let displaySchemasLoads = 0;
        let usageTimingLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1', () => {
            metadataSchemasLoads += 1;
            throw new Error('Unexpected eager import of sessionMetadataSchemasV1');
        });
        vi.doMock('@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1', () => {
            displayProjectionLoads += 1;
            throw new Error('Unexpected eager import of sessionDisplayProjectionV1');
        });
        vi.doMock('@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1', () => {
            displaySchemasLoads += 1;
            throw new Error('Unexpected eager import of sessionDisplaySchemasV1');
        });
        vi.doMock('@happier-dev/protocol/usage/usageWorkEvidence', () => {
            usageTimingLoads += 1;
            throw new Error('Unexpected eager import of usageWorkEvidence');
        });

        const mod = await import('./sessionMetadata/index.js');
        expect(typeof mod.prepareSessionMetadataTuplePatchV1).toBe('function');
        expect(typeof mod.updateSessionMetadataTupleWithRetry).toBe('function');
        expect(metadataSchemasLoads).toBe(0);
        expect(displayProjectionLoads).toBe(0);
        expect(displaySchemasLoads).toBe(0);
        expect(usageTimingLoads).toBe(0);
    });

    it('imports plugins/ui barrel and runs codec helpers with 0 eager ui/client or actionExecutionResult loads', async () => {
        let uiClientLoads = 0;
        let actionResultLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/ui/client', () => {
            uiClientLoads += 1;
            throw new Error('Unexpected eager import of plugins/ui/client');
        });
        vi.doMock('@happier-dev/protocol/actions/actionExecutionResult', () => {
            actionResultLoads += 1;
            throw new Error('Unexpected eager import of actionExecutionResult');
        });

        const ui = await import('./plugins/ui/index.js');
        expect(typeof ui.invokePluginUiActionBinding).toBe('function');
        expect(typeof ui.createPluginUiActionControlBinding).toBe('function');
        expect(typeof ui.decodePluginUiClipboardReadResult).toBe('function');
        expect(typeof ui.decodePluginUiConfirmResult).toBe('function');
        expect(typeof ui.decodePluginUiResourceContent).toBe('function');
        expect(typeof ui.decodePluginUiResourceWatchAdmission).toBe('function');
        expect(typeof ui.encodePluginUiDiagnostic).toBe('function');
        expect(ui.decodePluginUiConfirmResult({ confirmed: true })).toEqual({ ok: true, value: true });
        expect(uiClientLoads).toBe(0);
        expect(actionResultLoads).toBe(0);
    });

    it('imports plugins/registration/scope & staticRegistrationSnapshots with 0 eager workItems loads and keeps watch parity', async () => {
        let workItemsLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/contributions/workItems', () => {
            workItemsLoads += 1;
            throw new Error('Unexpected eager import of plugins/contributions/workItems');
        });

        const scopeMod = await import('./plugins/registration/scope.js');
        const snapMod = await import('./plugins/registration/staticRegistrationSnapshots.js');
        expect(workItemsLoads).toBe(0);

        const scope = scopeMod.createPluginRegistrationScope({
            pluginId: 'example.light',
            target: { realm: 'daemon' },
            rights: [{ family: 'actions', localId: 'ping', target: { realm: 'daemon' } }],
        });
        scope.api.actions.register('ping', async () => ({ ok: true }));
        expect(scope.commit()).toHaveLength(1);
        expect(workItemsLoads).toBe(0);

        // Synchronous watch validation still works with 0 eager workItems loads.
        const observed: unknown[] = [];
        const normalized = snapMod.normalizeWorkItemsRuntime({
            resolve: async () => ({}),
            watch: (req: unknown) => {
                observed.push(req);
                return () => undefined;
            },
        });
        const cleanup = normalized.watch?.({ serverId: 'srv-1', itemIds: ['item-1'] }, () => undefined, {});
        expect(typeof cleanup).toBe('function');
        expect(observed).toEqual([{ serverId: 'srv-1', itemIds: ['item-1'] }]);
        expect(() => normalized.watch?.({ serverId: '', itemIds: [] }, () => undefined, {})).toThrow();
        expect(() => normalized.watch?.({ serverId: 'srv-1', itemIds: ['a'], extra: true }, () => undefined, {})).toThrow();
        expect(workItemsLoads).toBe(0);
    });

    it('matches canonical PluginWorkItemsWatchRequestV1Schema on valid and invalid watch inputs', async () => {
        const { PluginWorkItemsWatchRequestV1Schema } = await import('@happier-dev/protocol/plugins/contributions/workItems');
        const { normalizeWorkItemsRuntime } = await import('./plugins/registration/staticRegistrationSnapshots.js');
        const runtime = normalizeWorkItemsRuntime({
            resolve: async () => ({}),
            watch: () => () => undefined,
        });
        const samples: unknown[] = [
            { serverId: 's1', itemIds: [] },
            { serverId: 's1', itemIds: ['i1', 'i2'], sessionIds: ['sess-1'] },
            { serverId: 's1', itemIds: ['i1'], sessionIds: undefined },
            { serverId: '', itemIds: ['i1'] },
            { serverId: 's1', itemIds: [''] },
            { serverId: 's1', itemIds: ['i1'], sessionIds: [''] },
            { serverId: 's1', itemIds: ['i1'], unknownKey: 1 },
            null,
            'bad',
        ];
        for (const sample of samples) {
            const canonical = PluginWorkItemsWatchRequestV1Schema.safeParse(sample);
            let accepted = false;
            try {
                runtime.watch?.(sample, () => undefined, {});
                accepted = true;
            } catch {
                accepted = false;
            }
            expect(accepted).toBe(canonical.success);
        }
    }, 30_000);

    it('imports machines/managed/nativeChannel with 0 eager machineProvisioners loads and lazily validates termination', async () => {
        let provisionersLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/contributions/machineProvisioners', () => {
            provisionersLoads += 1;
            throw new Error('Unexpected eager import of machineProvisioners');
        });

        const mod = await import('./machines/managed/nativeChannel.js');
        expect(typeof mod.ManagedNativeChannel).toBe('function');
        expect(typeof mod.openManagedNativeChannel).toBe('function');
        expect(provisionersLoads).toBe(0);

        vi.doUnmock('@happier-dev/protocol/plugins/contributions/machineProvisioners');
        vi.resetModules();
        const realMod = await import('./machines/managed/nativeChannel.js');
        const channel = realMod.openManagedNativeChannel(
            { resource: { value: { id: 'r1' } } } as never,
            (async () => ({ termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } } })) as never,
            { argv: ['echo', 'hi'] },
        );
        await new Promise<void>((resolve, reject) => {
            channel.once('end', () => resolve());
            channel.once('error', reject);
            channel.resume();
        });
        expect(channel.carrierTermination).toEqual({ observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } });
    });

    it('imports machines/managed/bootstrapCredentialLease and runs happy path with 0 actionExecutionResult loads', async () => {
        let actionResultLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/actions/actionExecutionResult', () => {
            actionResultLoads += 1;
            throw new Error('Unexpected eager import of actionExecutionResult');
        });

        const { createManagedBootstrapCredentialByteService } = await import('./machines/managed/bootstrapCredentialLease.js');
        expect(actionResultLoads).toBe(0);

        const cleanups: Array<{ dispose(): Promise<void> }> = [];
        const redacted: string[] = [];
        const service = createManagedBootstrapCredentialByteService({
            binding: {
                isCurrent: async () => true,
                readBootstrapCredential: async () => new TextEncoder().encode('secret-bootstrap'),
            } as never,
            signal: new AbortController().signal,
            isCurrent: () => true,
            retainCleanup: (c) => cleanups.push(c),
            unavailable: () => new Error('unavailable'),
            registerRawForRedaction: (v) => redacted.push(v),
        });
        const lease = await service.materializeBootstrapCredential();
        expect(new TextDecoder().decode(lease.bytes)).toBe('secret-bootstrap');
        expect(redacted).toEqual(['secret-bootstrap']);
        await lease.dispose();
        expect(actionResultLoads).toBe(0);
    });

    it('imports agents barrel with 0 eager actionExecutionResult or runtimeInstallFailureHandling loads', async () => {
        let actionResultLoads = 0;
        let failureHandlingLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/actions/actionExecutionResult', () => {
            actionResultLoads += 1;
            throw new Error('Unexpected eager import of actionExecutionResult');
        });
        vi.doMock('./agents/install/runtimeInstallFailureHandling.js', () => {
            failureHandlingLoads += 1;
            throw new Error('Unexpected eager import of runtimeInstallFailureHandling');
        });

        const agents = await import('./agents/index.js');
        expect(typeof agents.installAgentCli).toBe('function');
        expect(typeof agents.planAgentCliInstallForRuntime).toBe('function');
        expect(agents.resolvePlatformFromNodePlatform('linux')).toBe('linux');
        expect(actionResultLoads).toBe(0);
        expect(failureHandlingLoads).toBe(0);
    });

    it('imports relayHost barrel with 0 eager organizationPolicyV1 or relayRuntimeKinds loads', async () => {
        let orgPolicyLoads = 0;
        let relayKindsLoads = 0;
        let remoteBootstrapLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/organizationPolicy/organizationPolicyV1', () => {
            orgPolicyLoads += 1;
            throw new Error('Unexpected eager import of organizationPolicyV1');
        });
        vi.doMock('./systemTasks/kinds/relayRuntimeKinds.js', () => {
            relayKindsLoads += 1;
            throw new Error('Unexpected eager import of relayRuntimeKinds');
        });
        vi.doMock('./systemTasks/ssh/remoteBootstrapCommandBuilder.js', () => {
            remoteBootstrapLoads += 1;
            throw new Error('Unexpected eager import of remoteBootstrapCommandBuilder');
        });

        const relayHost = await import('./relayHost/index.js');
        expect(typeof relayHost.createRelayHostEngine).toBe('function');
        expect(typeof relayHost.createLocalPersonalHomeHost).toBe('function');
        expect(typeof relayHost.readRelayRuntimeStatusData).toBe('function');
        expect(orgPolicyLoads).toBe(0);
        expect(relayKindsLoads).toBe(0);
        expect(remoteBootstrapLoads).toBe(0);
    });
});
