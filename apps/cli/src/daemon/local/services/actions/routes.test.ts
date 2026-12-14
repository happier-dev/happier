import { describe, expect, it, vi } from 'vitest';
import { createLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';

import { createLocalServiceActionRoutes } from './routes';
import { createLocalServiceInventoryRegistry } from '../inventory/registry';
import type { NormalizedLocalServiceInventorySnapshot } from '../inventory/scanner';
import { createManagedServicesOwner, type WorkspaceProjectManagedServiceSupervisionInput } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { authorizeResolvedProjectExecLaunchForHost, createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import type { LocalServiceActionExecutionContext } from './executor';
import { assertActionOutputContract } from '@/testkit/actionOutputContract';
import { logger } from '@/ui/logger';

const inventorySnapshot: NormalizedLocalServiceInventorySnapshot = {
    v: 1,
    machineId: 'machine-a',
    generatedAt: 1_000,
    refreshState: 'idle',
    diagnostics: [],
    entries: [{
        id: 'entry-a',
        machineId: 'machine-a',
        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        port: 5173,
        protocol: 'tcp',
        detectedAt: 1_000,
        lastSeenAt: 1_000,
        state: 'listening',
        source: 'detected',
        labels: [],
        confidence: 'high',
        // `terminate_detected` eligibility requires an owned process, not merely a resolvable
        // one: a recovered process fact plus `high` ownership (terminal-registry match or the
        // daemon's own OS identity). Without both, the policy layer denies with
        // `ownership_not_established` and the confirmation gate below is never reached.
        processOwnershipConfidence: 'high',
        workspaceAssociationConfidence: 'high',
        diagnostics: [],
        provenance: {
            process: { pid: 4_321, lineagePids: [4_321], command: 'npm run dev', redacted: true },
        },
    }],
};

describe('createLocalServiceActionRoutes', () => {
    it.each([
        ['unsupported', 'custodian-one'],
        ['unsupported', 'requester-one'],
        ['accepted', 'requester-one'],
        ['termination_incomplete', 'requester-one'],
    ] as const)(
        'preserves native Stop %s for requester %s through real service controls',
        async (stopOutcome, requesterAccountId) => {
            const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
            const owner = createManagedServicesOwner({
                processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
                // This Project-only owner admits no Plugin scope/dependency request.
                dependencies() { throw new Error('Project service control does not use Plugin dependencies'); },
                resolveScope() { return null; },
            });
            const workspace = {
                id: 'workspace-one', serverId: 'server-one', machineId: 'machine-one',
                rootPath: process.cwd(), createdAtMs: 1,
            };
            const declaration = {
                workspaceRefId: workspace.id,
                selection: { kind: 'manifest' as const, name: 'worker' },
            };
            const reviewedEffectDigest = 'reviewed-worker-effect';
            const instance = {
                adapter: { pluginId: 'acme.native', localId: 'compose' },
                nativeResourceId: 'retained-control-resource',
            };
            let stoppable = false;
            let nativeStopped = false;
            let nativeStopCalls = 0;
            const supervision: WorkspaceProjectManagedServiceSupervisionInput = {
                kind: 'workspace',
                workspace, declaration, cwd: workspace.rootPath,
                requester: {
                    serverId: workspace.serverId, accountId: requesterAccountId,
                    machineId: workspace.machineId, installationId: 'installation-one',
                },
                serviceId: 'project:workspace-one:manifest:worker',
                specIdentity: reviewedEffectDigest,
                isCurrent: () => true,
                authorizeLaunch: ({ signal }) => authorizeResolvedProjectExecLaunchForHost({
                    signal, assertCurrent() {},
                    projectLaunch: {
                        status: 'ready', reviewedEffectDigest,
                        toolchain: {
                            selection: { kind: 'host' }, root: workspace.rootPath, platform: process.platform,
                            io: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }),
                        },
                    },
                    launch: {
                        command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
                        cwd: workspace.rootPath, env: {},
                    },
                }),
                processSpec: {
                    startupTimeoutMs: 1_000,
                    mode: {
                        kind: 'native',
                        instance,
                        // Native resource inspection and Stop are external OS/tool IO.
                        lifecycle: {
                            inspect: async observed => {
                                expect(observed).toEqual(instance);
                                return {
                                    phase: nativeStopped ? 'stopped' : 'running',
                                    readiness: 'not_reported',
                                    endpoint: null,
                                };
                            },
                            stop: async observed => {
                                nativeStopCalls++;
                                expect(observed).toEqual(instance);
                                if (stoppable) {
                                    nativeStopped = true;
                                    return { status: 'stopped' };
                                }
                                return stopOutcome === 'unsupported'
                                    ? { kind: 'unsupported', code: 'plugin_managed_service_unavailable' }
                                    : { status: stopOutcome };
                            },
                        },
                    },
                },
            };
            try {
                const handle = await owner.superviseProject(supervision);
                const routes = createLocalServiceActionRoutes({
                    machineId: workspace.machineId,
                    inventoryRegistry: createLocalServiceInventoryRegistry(),
                    projectManagedServices: owner,
                    verifyConfirmationNonce: request => request.confirmationNonce === createLocalServiceActionConfirmationNonceV1(request),
                });
                const target = {
                    kind: 'managed_service' as const,
                    managedServiceId: handle.instanceId,
                    machineId: workspace.machineId,
                    workspaceId: workspace.id,
                };
                const request = {
                    requestId: 'retained-native-control',
                    target,
                    action: 'stop_managed' as const,
                    force: false,
                };
                const confirmed = {
                    ...request,
                    confirmationNonce: createLocalServiceActionConfirmationNonceV1(request),
                };
                // The SDK wrapper preserves the supervisor's unsupported vs
                // unconfirmed distinction through its canonical typed errors.
                const reasonCode = stopOutcome === 'unsupported'
                    ? 'plugin_managed_service_unavailable'
                    : 'plugin_managed_server_termination_incomplete';
                const guestExecution: LocalServiceActionExecutionContext = {
                    ingress: { signal: new AbortController().signal, machineAdmission: {
                        actorAccountId: requesterAccountId === 'custodian-one' ? 'requester-one' : 'foreign-guest', custodianAccountId: 'custodian-one',
                        machineId: workspace.machineId, installationId: 'installation-one', role: 'use', encryptionMode: 'plain',
                    } },
                    actionContext: { surface: 'cli', serverId: workspace.serverId },
                };
                expect(await routes.execute(confirmed, guestExecution)).toMatchObject({
                    status: 'denied', reasonCode: 'unknown_managed_service',
                });
                expect(nativeStopCalls).toBe(0);
                const ownExecution: LocalServiceActionExecutionContext = { ...guestExecution,
                    ingress: { ...guestExecution.ingress!, machineAdmission: {
                        ...guestExecution.ingress!.machineAdmission!, actorAccountId: supervision.requester.accountId,
                    } },
                };
                if (requesterAccountId !== 'custodian-one') {
                    expect(await routes.execute(confirmed, { ...ownExecution,
                        actionContext: { ...ownExecution.actionContext, serverId: 'another-home' },
                    })).toMatchObject({ status: 'denied', reasonCode: 'unknown_managed_service' });
                    expect(nativeStopCalls).toBe(0);
                }
                const result = await routes.execute(confirmed, ownExecution);
                assertActionOutputContract('localServices.actions.stopManaged', result);
                expect(result).toMatchObject({ status: 'failed', reasonCode });
                expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                    errorClass: 'Error', errorCode: reasonCode,
                }));
                expect(result.auditEvents.at(-1)).toMatchObject({ result: 'failed', reasonCode });
                expect(nativeStopped).toBe(false);
                expect(handle.snapshot()).toMatchObject({ mode: 'native', state: 'running', nativePhase: 'running' });
                expect(owner.resolveProjectService(target)).toMatchObject({ status: 'found', handle });
                expect(await owner.superviseProject(supervision)).toBe(handle);
                expect(owner.readRetainedSemanticCustodyCount()).toBe(1);

                stoppable = true;
                const stopped = await routes.execute(confirmed, ownExecution);
                assertActionOutputContract('localServices.actions.stopManaged', stopped);
                expect(stopped).toMatchObject({ status: 'succeeded' });
                expect(nativeStopped).toBe(true);
                expect(handle.snapshot().state).toBe('stopped');
                expect(owner.resolveProjectService(target)).toEqual({ status: 'unknown' });
                expect(owner.readRetainedSemanticCustodyCount()).toBe(0);
            } finally {
                stoppable = true;
                await owner.dispose();
                diagnostic.mockRestore();
            }
        },
    );
    it('undoes Forget through the same action after rescanning and restarting the inventory owner', async () => {
        let annotations: import('../inventory/registry').LocalServiceInventoryAnnotationsV1 | null = null;
        const store = { read: () => annotations, write: (next: NonNullable<typeof annotations>) => { annotations = next; } };
        const first = createLocalServiceInventoryRegistry({ annotations: store });
        first.replaceSnapshot(inventorySnapshot);
        const target = { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-a' } as const;
        const request = { requestId: 'forget', target, action: 'forget', force: false } as const;
        const forgotten = await createLocalServiceActionRoutes({ machineId: 'machine-a', inventoryRegistry: first }).execute(request);
        const undoKey = 'machine-a:tcp:loopback:127.0.0.1:5173';
        const restarted = createLocalServiceInventoryRegistry({ annotations: store });
        restarted.replaceSnapshot({
            ...inventorySnapshot,
            generatedAt: 3_000,
            entries: [{ ...inventorySnapshot.entries[0], id: 'entry-b', lastSeenAt: 3_000 }],
        });
        expect(restarted.getSnapshot().entries).toEqual([]);
        const routes = createLocalServiceActionRoutes({ machineId: 'machine-a', inventoryRegistry: restarted });
        const undoRequest = { ...request, requestId: 'undo', undoKey, target: { ...target, inventoryEntryId: undoKey } };
        expect(await routes.execute({ ...undoRequest, target: { ...target, inventoryEntryId: 'another-entry' } }))
            .toMatchObject({ status: 'denied', reasonCode: 'wrong_target_kind' });
        expect(restarted.getSnapshot().entries).toEqual([]);
        expect(store.read()?.forgottenFallbackKeys).toHaveLength(1);
        expect(await routes.execute(undoRequest)).toMatchObject({ status: 'succeeded' });
        expect(forgotten).toMatchObject({ status: 'succeeded', undoKey });
        expect(restarted.getSnapshot().entries).toMatchObject([{ id: 'entry-b', lastSeenAt: 3_000 }]);
        expect(store.read()?.forgottenFallbackKeys).toEqual([]);
        const restored = createLocalServiceInventoryRegistry({ annotations: store });
        restored.replaceSnapshot(inventorySnapshot);
        expect(restored.getSnapshot().entries).toHaveLength(1);
        expect(await routes.execute({ ...undoRequest, target: { ...target, machineId: 'machine-b' } }))
            .toMatchObject({ status: 'denied', reasonCode: 'wrong_machine' });
    });

    it('executes forget by hiding the canonical inventory target and future matching snapshots', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        inventoryRegistry.replaceSnapshot(inventorySnapshot);
        // Termination is the OS/process boundary. Forget must only change projection even
        // when the exact detected process is eligible for the distinct terminate action.
        const terminateDetectedService = vi.fn(async () => ({ status: 'succeeded' as const }));
        const routes = createLocalServiceActionRoutes({
            machineId: 'machine-a',
            inventoryRegistry,
            terminateEnabled: () => true,
            verifyConfirmationNonce: () => true,
            terminateDetectedService,
            now: () => 2_000,
        });

        const result = await routes.execute({
            requestId: 'request-forget',
            target: { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-a' },
            action: 'forget',
            force: false,
        });

        expect(result).toMatchObject({
            v: 1,
            requestId: 'request-forget',
            action: 'forget',
            status: 'succeeded',
        });
        expect(result.auditEvents.map((event: (typeof result.auditEvents)[number]) => event.result)).toEqual([
            'requested',
            'succeeded',
        ]);
        expect(inventoryRegistry.getSnapshot().entries).toEqual([]);

        inventoryRegistry.replaceSnapshot({
            ...inventorySnapshot,
            generatedAt: 3_000,
            entries: [{ ...inventorySnapshot.entries[0], id: 'entry-b' }],
        });
        expect(inventoryRegistry.getSnapshot().entries).toEqual([]);
        expect(terminateDetectedService).not.toHaveBeenCalled();
    });


    it('refuses foreign Use inventory actions including Undo without changing custodian inventory', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        inventoryRegistry.replaceSnapshot(inventorySnapshot);
        const routes = createLocalServiceActionRoutes({ machineId: 'machine-a', inventoryRegistry });
        const target = { kind: 'inventory_entry' as const, machineId: 'machine-a', inventoryEntryId: 'entry-a' };
        const execution: LocalServiceActionExecutionContext = {
            ingress: { signal: new AbortController().signal, machineAdmission: {
                actorAccountId: 'guest', custodianAccountId: 'custodian', machineId: 'machine-a',
                installationId: 'installation', role: 'use', encryptionMode: 'plain',
            } }, actionContext: { surface: 'cli', serverId: 'home' },
        };
        const request = { requestId: 'guest-forget', target, action: 'forget' as const, force: false };
        expect(await routes.execute(request, execution)).toMatchObject({ status: 'denied', reasonCode: 'unknown_inventory_entry' });
        expect(inventoryRegistry.getSnapshot().entries.map(entry => entry.id)).toEqual(['entry-a']);
        const ownerResult = await routes.execute(request);
        expect(ownerResult).toMatchObject({ status: 'succeeded', undoKey: expect.any(String) });
        const undoRequest = { ...request, target: { ...target, inventoryEntryId: ownerResult.undoKey! }, undoKey: ownerResult.undoKey };
        expect(await routes.execute(undoRequest, execution))
            .toMatchObject({ status: 'denied', reasonCode: 'unknown_inventory_entry' });
        expect(inventoryRegistry.getSnapshot().entries).toEqual([]);
        expect(await routes.execute(undoRequest)).toMatchObject({ status: 'succeeded' });
    });

    // A route without a managed owner must return an audited unknown-target refusal.
    it.each(['stop_managed', 'restart_managed'] as const)(
        'denies %s: no managed service can be resolved on any machine',
        async (action) => {
            const inventoryRegistry = createLocalServiceInventoryRegistry();
            inventoryRegistry.replaceSnapshot(inventorySnapshot);
            const routes = createLocalServiceActionRoutes({
                machineId: 'machine-a',
                inventoryRegistry,
                verifyConfirmationNonce: () => true,
                now: () => 2_000,
            });

            const result = await routes.execute({
                requestId: `request-${action}`,
                target: { kind: 'managed_service', managedServiceId: 'plugin-a:web', machineId: 'machine-a' },
                action,
                confirmationNonce: 'confirm-a',
                force: false,
            });

            expect(result).toMatchObject({
                v: 1,
                requestId: `request-${action}`,
                action,
                status: 'denied',
                reasonCode: 'unknown_managed_service',
            });
            expect(result.auditEvents.map((event: (typeof result.auditEvents)[number]) => [event.result, event.reasonCode])).toEqual([
                ['requested', undefined],
                ['denied', 'unknown_managed_service'],
            ]);
        },
    );

    it('denies a target addressed to a different machine before evaluating action policy', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        inventoryRegistry.replaceSnapshot(inventorySnapshot);
        const routes = createLocalServiceActionRoutes({
            machineId: 'machine-a',
            inventoryRegistry,
            now: () => 2_000,
        });

        const result = await routes.execute({
            requestId: 'request-a',
            target: { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-b' },
            action: 'forget',
            force: false,
        });

        expect(result).toMatchObject({
            v: 1,
            requestId: 'request-a',
            action: 'forget',
            status: 'denied',
            reasonCode: 'wrong_machine',
        });
        expect(result.auditEvents.map((event: (typeof result.auditEvents)[number]) => [event.result, event.reasonCode])).toEqual([
            ['requested', undefined],
            ['denied', 'wrong_machine'],
        ]);
        // The entry is still visible: a wrong-machine request must not mutate local state.
        expect(inventoryRegistry.getSnapshot().entries).toHaveLength(1);
    });

    it('terminates the exact listener only from its owning Session', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const entry = inventorySnapshot.entries[0]!;
        inventoryRegistry.replaceSnapshot({ ...inventorySnapshot, entries: [
            { ...entry, provenance: { ...entry.provenance, session: { id: 'session-owner' } } },
            { ...entry, id: 'entry-unscoped' },
        ] });
        const terminated: string[] = [];
        const routes = createLocalServiceActionRoutes({ machineId: 'machine-a', inventoryRegistry,
            terminateEnabled: () => true, verifyConfirmationNonce: () => true,
            terminateDetectedService: async ({ entry }) => {
                terminated.push(entry.id);
                return { status: 'succeeded' };
            } });
        const stop = (inventoryEntryId: string, sessionId: string) => routes.execute({ requestId: 'stop',
            action: 'terminate_detected', confirmationNonce: 'confirmed', force: false,
            target: { kind: 'inventory_entry', inventoryEntryId, machineId: 'machine-a', sessionId } });
        expect(await stop(entry.id, 'session-other')).toMatchObject({ status: 'denied', reasonCode: 'unknown_inventory_entry' });
        expect(await stop('entry-unscoped', 'session-owner')).toMatchObject({ status: 'denied', reasonCode: 'unknown_inventory_entry' });
        expect(await stop(entry.id, 'session-owner')).toMatchObject({ status: 'succeeded' });
        expect(terminated).toEqual([entry.id]);
    });

    // Confirmation gating used to be covered only through the managed stop path. It is a live
    // contract for `terminate_detected`, so it is re-pinned on the surviving action.
    it('requires a confirmation nonce before a confirmation-gated action executes', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        inventoryRegistry.replaceSnapshot(inventorySnapshot);
        let executed = false;
        const routes = createLocalServiceActionRoutes({
            machineId: 'machine-a',
            inventoryRegistry,
            terminateEnabled: () => true,
            verifyConfirmationNonce: () => true,
            terminateDetectedService: async () => {
                executed = true;
                return { status: 'succeeded' as const };
            },
            now: () => 2_000,
        });

        const result = await routes.execute({
            requestId: 'request-terminate',
            target: { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-a' },
            action: 'terminate_detected',
            force: false,
        });

        expect(result).toMatchObject({ status: 'denied', reasonCode: 'confirmation_required' });
        expect(executed).toBe(false);
    });

    it('rejects a confirmation-gated action when the nonce verifier denies the request', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        inventoryRegistry.replaceSnapshot(inventorySnapshot);
        let executed = false;
        const routes = createLocalServiceActionRoutes({
            machineId: 'machine-a',
            inventoryRegistry,
            terminateEnabled: () => true,
            verifyConfirmationNonce: () => false,
            terminateDetectedService: async () => {
                executed = true;
                return { status: 'succeeded' as const };
            },
            now: () => 2_000,
        });

        const result = await routes.execute({
            requestId: 'request-terminate',
            target: { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-a' },
            action: 'terminate_detected',
            confirmationNonce: 'confirm-a',
            force: false,
        });

        expect(result).toMatchObject({ status: 'denied', reasonCode: 'confirmation_nonce_invalid' });
        expect(executed).toBe(false);
    });
});
