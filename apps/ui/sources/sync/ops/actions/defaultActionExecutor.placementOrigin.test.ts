import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    type MachinePoolSelectionOriginV1,
} from '@happier-dev/protocol/machines/pools/v1';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectSessionSpawnNewActionInputV2, SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { createExistingSessionDirectoryPreflightResult } from '@/dev/testkit/fixtures/sessionFixtures';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage } from '@/sync/domains/state/storage';
import { fetchAndApplyMachines } from '@/sync/engine/machines/syncMachines';
import { buildNewSessionAuthoringDraft, buildSessionSpawnNewInputV2FromAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { createDefaultActionExecutor } from './defaultActionExecutor';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { resetScopedMachineTransportCacheForTests } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool';
import { serverScopedRpcSocketPool } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';

const initialState = getStorage().getState();
const outgoing: SocketRpcRequestPayload[] = [];
const token = createAccountTokenForTests('alice');
const origin = { kind: 'machine_pool', poolId: '00000000-0000-4000-8000-000000000001' } satisfies MachinePoolSelectionOriginV1;
const features = {
    features: {},
    capabilities: { accountStoredContentCompatibility: {
        v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        declarationTransport: 'http-header-and-socket-auth-v1',
    } },
};

// The transport owners are static imports; bind Socket.IO before their graph loads.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// Keep the real Socket.IO client and exact Account-scoped RPC owner. Only
// network connection and daemon acknowledgements are substituted.
installDisconnectedServerSocketBoundary((socket) => {
    configureConnectedServerSocketBoundary(socket);
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload: SocketRpcRequestPayload) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (payload.method === `machine-a:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
            return { ok: true, result: createExistingSessionDirectoryPreflightResult(payload.params) };
        }
        if (payload.method === `machine-a:${RPC_METHODS.SESSION_SPAWN_NEW}`) {
            // This process boundary consumes the real daemon transport schema.
            const admitted = getActionSpec('session.spawn_new').surfaceBindings?.rpc?.inputSchema.safeParse(payload.params);
            if (!admitted?.success) return { ok: false, errorCode: 'invalid_action_transport_input', error: 'invalid_action_transport_input' };
        }
        outgoing.push(payload);
        return { ok: true, result: {
            type: 'success', disposition: 'created', sessionId: 'session-created',
            executionTarget: { serverId: outgoingServerId, machineId: 'machine-a' },
            organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: 'accepted', localId: 'initial-message-a' },
        } };
    });
});
let outgoingServerId = '';

function buildSpawnInput(serverId: string) {
    const draft = buildNewSessionAuthoringDraft({
        executionTarget: { kind: 'machine', target: { serverId, machineId: 'machine-a' }, selectionOrigin: origin },
        organizationPlacement: { folderId: null, tagIds: [] }, directory: '/workspace',
        checkoutCreationDraft: null, prompt: 'Hello', displayText: 'Hello',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        transcriptStorage: 'persisted', profileId: null, environmentVariables: null,
        resumeSessionId: null, permissionMode: 'default', permissionModeUpdatedAt: 1,
        modelSelection: null, capabilitySelection: null, connectedServices: null, terminal: null,
        windowsRemoteSessionLaunchMode: null, windowsRemoteSessionConsole: null,
        windowsTerminalWindowName: null, runtimeDescriptorV1: null, acpSessionModeId: null,
        sessionConfigOptionOverrides: null, automation: null,
    });
    const input = buildSessionSpawnNewInputV2FromAuthoringDraft({
        draft, creationKey: 'creation-a', permissionMode: 'default', configurationUpdatedAtMs: 1, initialMessage: 'Hello',
    });
    return projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse(input));
}

describe('Session spawn first-dispatch placement origin', () => {
    let serverId: string;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    beforeEach(async () => {
        getStorage().setState(initialState, true);
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        const request = async (url: RequestInfo | URL, init?: RequestInit) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/health' || pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json(features);
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (pathname === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1('role-overrides') } });
            }
            if (pathname === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
            if (pathname === '/v1/machines/machine-a/access') return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
                machineId: 'machine-a', custodian: { accountId: 'alice', displayName: 'Alice' },
                access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
            }));
            if (pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => id === 'machine-a'
                    ? createPlainMachineRowFixture({ id, accountId: 'alice' }) : null);
            }
            if (pathname === '/v1/machines/machine-a') return Response.json({
                machine: createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
            });
            // Unimplemented background endpoints are HTTP refusals, not a
            // failed network dial that marks this otherwise reachable Home offline.
            return Response.json({ error: 'not_found' }, { status: 404 });
        };
        connection = await restoreServerAccountForTest({ serverUrl: 'https://spawn-origin.test', accountId: 'alice', credentials: { token }, request });
        serverId = connection.serverId;
        outgoingServerId = serverId;
        setRuntimeFetch(request);
        vi.stubGlobal('fetch', vi.fn(request));
        await getServerFeaturesSnapshot({ serverId, force: true });
        outgoing.length = 0;
    });
    afterEach(async () => {
        await connection.dispose();
        await serverScopedRpcSocketPool.stopAll();
        resetScopedMachineTransportCacheForTests();
        getStorage().setState(initialState, true);
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        resetRuntimeFetch();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it.each([
        ['supported', { sessionSpawn: { protocolVersions: [1] }, sessionSpawnPlacementOrigin: { protocolVersions: [1] } }, true],
        ['absent', { sessionSpawn: { protocolVersions: [1] } }, false],
        ['unknown version', { sessionSpawn: { protocolVersions: [1] }, sessionSpawnPlacementOrigin: { protocolVersions: [2] } }, false],
    ] as const)('sends exact spawn with origin only when %s', async (_label, capabilities, expectedOrigin) => {
        await fetchAndApplyMachines({
            credentials: { token }, encryption: null, machineDataKeys: new Map(),
            request: async () => Response.json([{
                ...createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
                operationProtocolCapabilities: capabilities, operationProtocolCapabilitiesRevision: 1,
            }]),
            applyMachines: (machines, replace) => getStorage().getState().applyMachines(machines, replace, { sourceServerId: serverId }),
            replace: true,
        });
        const input = buildSpawnInput(serverId);
        const result = await createDefaultActionExecutor().execute('session.spawn_new', input, { surface: 'ui', serverId });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
        expect(outgoing).toHaveLength(1);
        expect(outgoing[0]?.method).toBe(`machine-a:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        expect(outgoing[0]?.params).toMatchObject({ executionTarget: { serverId, machineId: 'machine-a' }, creationKey: 'creation-a',
            organizationPlacement: { folderId: null, tagIds: [] } });
        if (expectedOrigin) expect(outgoing[0]?.params).toHaveProperty('placementOrigin', origin);
        else expect(outgoing[0]?.params).not.toHaveProperty('placementOrigin');
    });

    it('sends an authored work capacity on the first Machine dispatch', async () => {
        await fetchAndApplyMachines({
            credentials: { token }, encryption: null, machineDataKeys: new Map(),
            request: async () => Response.json([{
                ...createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
            }]),
            applyMachines: (machines, replace) => getStorage().getState().applyMachines(machines, replace, { sourceServerId: serverId }),
            replace: true,
        });
        const input = { ...buildSpawnInput(serverId), startSettings: { coordinationWorkAtOnce: { limit: 3 } } };
        const result = await createDefaultActionExecutor().execute('session.spawn_new', input, { surface: 'ui', serverId });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
        expect(outgoing).toHaveLength(1);
        expect(outgoing[0]?.params).toHaveProperty('startSettings.coordinationWorkAtOnce.limit', 3);
    });

    it.each(['execute', 'prepare'] as const)('prepares omitted Agent and Machine through the real %s entry before daemon dispatch', async entry => {
        await fetchAndApplyMachines({ credentials: { token }, encryption: null, machineDataKeys: new Map(),
            request: async () => Response.json([{ ...createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
                operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 }]),
            applyMachines: (machines, replace) => getStorage().getState().applyMachines(machines, replace, { sourceServerId: serverId }), replace: true });
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const context = { surface: 'ui' as const, serverId, sessionCreationDefaults: {
            context: buildManagedSessionDefaultsContext({ personalDefaultsRow: {
                defaultAgentTarget: agentTarget, placement: { kind: 'machine', target: { serverId, machineId: 'machine-a' } },
            } }), authoredChoices: {},
        } };
        const input = { creationKey: 'omitted-choices', directory: { kind: 'path' as const, path: '/workspace' } };
        const executor = createDefaultActionExecutor();
        const prepared = entry === 'prepare' ? await executor.prepare('session.spawn_new', input, context) : null;
        if (prepared && prepared.kind !== 'ready') throw new Error(`Expected prepared invocation: ${JSON.stringify(prepared)}`);
        const result = prepared?.kind === 'ready' ? await prepared.invocation.run()
            : await executor.execute('session.spawn_new', input, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
        expect(outgoing).toHaveLength(1);
        expect(outgoing[0]?.method).toBe(`machine-a:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        expect(outgoing[0]?.params).toMatchObject({ agentTarget, executionTarget: { serverId, machineId: 'machine-a' } });
    });

    it('carries the Work Preset into the first ordinary daemon dispatch', async () => {
        await fetchAndApplyMachines({ credentials: { token }, encryption: null, machineDataKeys: new Map(),
            request: async () => Response.json([{ ...createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
                operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 }]),
            applyMachines: (machines, replace) => getStorage().getState().applyMachines(machines, replace, { sourceServerId: serverId }),
            replace: true });
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const { readBuiltInSessionPreset } = await import('@happier-dev/protocol/profiles/visibilityV1');
        const work = readBuiltInSessionPreset('builtin:work');
        if (!work) throw new Error('Expected the Work Preset');
        const roleId = work.startsAs?.kind === 'role' ? work.startsAs.roleId : undefined;
        const result = await createDefaultActionExecutor().execute('session.spawn_new', {
            creationKey: 'work-from-composer', profileId: work.id, agentTarget,
            executionTarget: { serverId, machineId: 'machine-a' },
        }, { surface: 'ui', serverId });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
        expect(outgoing).toHaveLength(1);
        expect(outgoing[0]?.method).toBe(`machine-a:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        expect(outgoing[0]?.params).toMatchObject({
            profileId: work.id, agentTarget, directory: { kind: 'managed' }, roleId,
            initialToolCalls: 'hidden',
        });
    });

    it('dispatches the admitted section placement as the canonical folder placement', async () => {
        await fetchAndApplyMachines({
            credentials: { token }, encryption: null, machineDataKeys: new Map(),
            request: async () => Response.json([{
                ...createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
                operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
            }]),
            applyMachines: (machines, replace) => getStorage().getState().applyMachines(machines, replace, { sourceServerId: serverId }),
            replace: true,
        });
        const result = await createDefaultActionExecutor().execute('session.spawn_new', {
            ...buildSpawnInput(serverId), organizationPlacement: { sectionId: 'section-a', tagIds: ['tag-a'] },
        }, { surface: 'ui', serverId });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
        expect(outgoing).toHaveLength(1);
        expect(outgoing[0]?.params).toMatchObject({ organizationPlacement: { folderId: 'section-a', tagIds: ['tag-a'] } });
    });

    it.each([true, false])('sends a start-scoped choice only when authored (%s)', async authored => {
        await fetchAndApplyMachines({
            credentials: { token }, encryption: null, machineDataKeys: new Map(),
            request: async () => Response.json([{
                ...createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
                operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            }]),
            applyMachines: (machines, replace) => getStorage().getState().applyMachines(machines, replace, { sourceServerId: serverId }),
            replace: true,
        });
        const startSettings = { coordinationHelperQuietReport: { afterMinutes: 3 } };
        const result = await createDefaultActionExecutor().execute('session.spawn_new', {
            ...buildSpawnInput(serverId), ...(authored ? { startSettings } : { startSettings: {} }),
        }, { surface: 'ui', serverId });

        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
        expect(outgoing).toHaveLength(1);
        if (authored) expect(outgoing[0]?.params).toHaveProperty('startSettings', startSettings);
        else expect(outgoing[0]?.params).not.toHaveProperty('startSettings');
    });

    it('returns a typed update requirement before dispatching a Saved Secret overlay to a V1 daemon', async () => {
        await fetchAndApplyMachines({
            credentials: { token }, encryption: null, machineDataKeys: new Map(),
            request: async () => Response.json([{
                ...createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' }),
                operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            }]),
            applyMachines: (machines, replace) => getStorage().getState().applyMachines(machines, replace, { sourceServerId: serverId }),
            replace: true,
        });

        const result = await createDefaultActionExecutor().execute('session.spawn_new', {
            ...buildSpawnInput(serverId),
            secretReferenceOverlay: { v: 1, bindings: { API_KEY: { ref: 'personal-secret' } } },
        }, { surface: 'ui', serverId });

        expect(result).toEqual({
            ok: false,
            errorCode: 'update_required',
            error: 'update_required',
            details: {
                type: 'error',
                code: 'update_required',
                retryable: false,
                details: {
                    kind: 'update_required',
                    operation: 'session.spawn_new',
                    component: 'daemon',
                    reason: 'session_secret_reference_overlay_update_required',
                },
            },
        });
        expect(outgoing).toHaveLength(0);
    });
});
