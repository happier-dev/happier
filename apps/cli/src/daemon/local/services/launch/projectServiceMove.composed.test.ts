import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { reconnectCliActionAutomationsV1 } from '@/api/actionAutomations';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import axios from 'axios';
import { spawn } from 'node:child_process';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionMachineBootstrapV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema, type ExternalActionRequestEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { AccountEncryptionModeResponseSchema, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { WorkspaceSyncStatusV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { ProjectManifestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import type { PtyExitEvent, PtyProcess, PtySpawnParams } from '@/terminal/pty/provider';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import type { ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { discoverLocalServiceRunTargets } from './runTargets';
import { createProjectServiceDeclarationStarter } from './projectDeclarations';
import { createLocalServiceLauncherFeed } from './feed';
import { createLocalServiceLauncherRoutes } from './routes';
import { createLocalServiceInventoryRegistry } from '../inventory/registry';
import { createLocalServicePreviewRegistry } from '../preview/registry';
import { createLocalServiceLauncherHistoryStore } from './leaves';
import { createLocalServicesDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createProjectServiceRelocationRoute } from '../actions/projectServiceRelocationRoute';
import { prepareProjectServiceMoveChildren, projectServiceMoveInspectionInput } from '../actions/projectServiceMoveChildren';
import { ProjectServiceRelocateInputV1Schema } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import { createLocalServicesDaemonFeatureGate } from '../featureGate';
import { LocalServiceManagedServiceActionTargetV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceRefV1, type WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createProjectDefinitionAction, registerProjectDefinitionHandlers } from '@/rpc/handlers/projectDefinitions';
import { createProjectFiniteSourceManifestInspector } from '@/daemon/startup/createDaemonMachineBootstrapRuntime';
import { createWorkspaceSyncWorkerPreparation, prepareWorkspaceSyncBetween } from '@/workspaces/sync/workspaceSyncPreparation';
import type { WorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { buildActionExecuteResultFromRecordedApprovalExecution, createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { registerActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { registerDaemonLocalServicesMachineRpcHandlers } from '@/rpc/handlers/daemonLocalServices';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createDefaultWorkspaceExecutionSettingsV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import type { ProjectServicePlacementV1 } from '@happier-dev/protocol/workspaces/projectServicePlacementV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { updateSettings } from '@/persistence';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { assertActionOutputContract } from '@/testkit/actionOutputContract';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { inspectProjectSetup } from '@/workspaces/projectSetup/projectSetupPreparation';
import { resolveProjectSetupAcceptedWorkspace } from '@/workspaces/projectSetup/projectSetupAcceptedWorkspace';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { WorkspaceExecutionConfigMutationRequestV1Schema, type WorkspaceExecutionConfigContentV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import type { LocalServicesRuntimeActionRoutes } from '../actions/runtimeActionExecutor';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createProjectWorkerAction } from '@/workspaces/execution/projectWorkerAction';
import * as machineRpcBoundary from '@/session/transport/rpc/machineRpc';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createLightSqliteHarness } from '../../../../../../../apps/server/sources/testkit/lightSqliteHarness';
import { createProjectServiceMoveHome } from './projectServiceMoveHome.composed.testkit';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ArtifactReadBatchHttpInputV1Schema, ArtifactReadHeadersBatchResponseV1Schema, ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createTargetedActionRpcRequestV1, TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

class ObservedSetupPty implements PtyProcess {
    constructor(private readonly observed?: () => void) {}
    readonly pid = 3456;
    readonly ownedProcessGroupId = 3456;
    private readonly exits = new Set<(event: PtyExitEvent) => void>();
    write() {}
    resize() {}
    kill() {}
    onData() { return { dispose() {} }; }
    onExit(listener: (event: PtyExitEvent) => void) { this.exits.add(listener); this.observed?.(); return { dispose: () => this.exits.delete(listener) }; }
    exit(exitCode: number) { for (const listener of this.exits) listener({ exitCode, signal: 0 }); }
}

// Prepare the migration template during file setup. Each case still gets its own database copy.
const template = await createLightSqliteHarness({ tempDirPrefix: 'service-move-template-', homeIdentity: false });
await template.close();

describe('Project Service Move to another Machine', () => {
    const cleanups: Array<() => Promise<void>> = [];
    afterEach(async () => { vi.restoreAllMocks(); withdrawActiveProjectAccountRowsSnapshot(); await Promise.all(cleanups.splice(0).map(cleanup => cleanup())); });

    async function fixture(setup = false, source?: unknown, finiteAccepting = true, workerExecution?: 'portable' | 'primary', profileId = 'home', homeId = profileId, supervisorPlatform?: NodeJS.Platform,
        toolchain?: import('@happier-dev/protocol/workspaces/projectSetup/projectManifestV1').ProjectToolchainSelectionV1) {
        const root = await mkdtemp(join(tmpdir(), 'happier-project-service-'));
        await mkdir(join(root, '.happier'));
        const command = `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 1000)"`;
        const manifest = ProjectManifestV1Schema.parse({ version: 1, services: { worker: { source: source ?? { kind: 'command', command },
            ...(workerExecution ? { execution: workerExecution } : {}) } },
            ...(setup ? { workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } } : {}), ...(toolchain ? { toolchain } : {}) });
        await writeFile(join(root, '.happier/project.json'), JSON.stringify(manifest));
        const workspace = { id: 'accepted', serverId: homeId, machineId: 'machine', rootPath: root, createdAtMs: 1, projectKey: 'project' };
        const targetRoot = workerExecution ? await mkdtemp(join(tmpdir(), 'happier-project-service-target-')) : root;
        const targetWorkspace = workerExecution ? { ...workspace, id: 'worker-ref', machineId: 'worker-machine', rootPath: targetRoot } : workspace;
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 1,
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null,
            credentialProvenance: 'stored_session' as const };
        const serverIdentityId = homeId.startsWith('srv_') ? homeId : 'srv_serviceHome';
        if (workerExecution && profileId === 'home') {
            // The real SOURCE Action transport resolves identity from its saved
            // exact Home descriptor, rather than a feature-response substitute.
            const home = await mkdtemp(join(tmpdir(), 'service-fixture-home-'));
            const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL']);
            const url = 'https://home.example';
            scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: profileId, HAPPIER_SERVER_URL: url, HAPPIER_LOCAL_SERVER_URL: undefined });
            reloadConfiguration();
            onTestFinished(async () => { scope.restore(); reloadConfiguration(); await rm(home, { recursive: true, force: true }); });
            await updateSettings(settings => ({ ...settings, activeServerId: profileId, servers: { [profileId]: {
                id: profileId, name: 'Service fixture', serverUrl: url, webappUrl: url, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1,
                    homeServerIdentityId: serverIdentityId, canonicalServerUrl: url, revision: 1, endpoints: [{ kind: 'https', url }] }),
            } } }));
        }
        const machineInstallationKeys = new Map<string, Uint8Array>();
        const machines = [workspace, ...(workerExecution ? [targetWorkspace] : [])].map(value => {
            const machine = ExternalActionMachineBootstrapV1Schema.parse({
                id: value.machineId, installationId: value.machineId === workspace.machineId ? 'source-installation' : 'installation',
                kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
            });
            // The installed host publishes its genuine key so original-Account
            // transport can seal requester custody at the real boundary.
            const keyPair = installationKeyPairFixture();
            machineInstallationKeys.set(value.machineId, keyPair.secretKey);
            return { ...machine, installationPublicKey: Buffer.from(keyPair.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keyPair.publicKey).toString('base64url') };
        });
        const sourceHandlers = new Map<string, (input: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
        let sourceListed = true;
        let mintedEpoch = 1;
        // Authenticated feature discovery supplies the installed Home identity;
        // the actual SOURCE inspector and original Account transport remain real.
        if (workerExecution) vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
            expect(String(input)).toBe('https://home.example/v1/features/authenticated');
            return new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: {},
                capabilities: { serverIdentity: { serverIdentityId } } })), { status: 200 });
        });
        const basePolicy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const relationship: WorkspaceSyncRelationshipV1 = { v: 1, relationshipId: 'source-worker', controllerMachineId: workspace.machineId,
            alphaWorkspaceRefId: workspace.id, betaWorkspaceRefId: targetWorkspace.id, mode: 'keep_synced', enabled: true,
            ...(workerExecution ? { provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: workspace.id, targetWorkspaceRefId: targetWorkspace.id } } : {}),
            contentPolicy: { ...basePolicy, policyDigest: computeWorkspaceSyncPolicyDigest(basePolicy) }, createdAtMs: 1, updatedAtMs: 1 };
        let relationshipCurrent = true;
        const nativeSyncStatus = () => WorkspaceSyncStatusV1Schema.parse({ relationshipId: relationship.relationshipId,
            controllerMachineId: workspace.machineId, state: 'watching', alphaPath: root, betaPath: targetRoot,
            mode: relationship.mode, endpointStates: {
                alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
                beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
            }, conflictCount: 0, lastCycleObservedAtMs: null });
        if (workerExecution) {
            const channel = await createRequesterCurrentnessSocketHarness();
            // Answer the real Home relay socket; worker selection and Machine
            // content/admission codecs remain on their production path.
            channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL,
                (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
                    if (packet.method !== `${workspace.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST}`) {
                        acknowledge({ ok: false, error: `Unknown fixture RPC: ${packet.method}`, errorCode: 'RPC_METHOD_NOT_AVAILABLE' });
                        return;
                    }
                    acknowledge({ ok: true, result: { statuses: relationshipCurrent ? [nativeSyncStatus()] : [] } });
                }));
            cleanups.push(() => channel.close());
        }
        let copyManifestOverride: unknown;
        let afterCopy: (() => void | Promise<void>) | undefined;
        let copies = 0;
        // Home HTTP is a replaced boundary: A2 opening, trust and placement codecs remain real.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
            if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/encryption') return { status: 200,
                data: AccountEncryptionModeResponseSchema.parse({ mode: 'plain', updatedAt: 1 }) };
            if (path === '/v1/account/encryption/currentness') return { status: 200,
                data: AccountEncryptionCurrentnessResponseSchema.parse({ mode: 'plain', version: 1, settingsVersion: 0,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }) };
            if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 0 } };
            if (path === '/v1/machines') return { status: 200, data: sourceListed ? machines : machines.filter(machine => machine.id !== workspace.machineId) };
            if (path.startsWith('/v1/machines/')) {
                const publishedMachine = [workspace, targetWorkspace].find(value => path === `/v1/machines/${encodeURIComponent(value.machineId)}`);
                if (!publishedMachine) throw new Error(`Unknown fixture Machine path: ${path}`);
                if (publishedMachine.machineId === workspace.machineId && !sourceListed) {
                    throw Object.assign(new Error('Machine not found'), { isAxiosError: true,
                        response: { status: 404, data: { error: 'Machine not found' } } });
                }
                return { status: 200, data: { machine: {
                    ...machines.find(machine => machine.id === publishedMachine.machineId),
                    metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain',
                } } };
            }
            return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        });
        let trustedSetupDigest: string | null = null;
        let workerStatusTransport: ((envelope: ExternalActionRequestEnvelopeV1, signal?: AbortSignal) => Promise<unknown>) | undefined;
        let sourceBoundaryFailure: unknown;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
            try {
            const path = new URL(String(url)).pathname;
            if (path === bindExternalActionExecutionAuthorizationHttpPathV1('projects.worker.status') || path === '/v1/actions/projects.worker.status') {
                expect(options?.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}` });
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
                expect(envelope.target).toEqual({ kind: 'machine', machineId: targetWorkspace.machineId });
                const machine = machines.find(machine => machine.id === targetWorkspace.machineId)!;
                expect(request.machineId).toBe(machine.id);
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: 'home-issued-worker-status', binding: { accountId: 'owner', custodianAccountId: 'owner',
                        authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'plain', serverIdentityId,
                        machineId: machine.id, installationId: machine.installationId, actionId: 'projects.worker.status',
                        requestId: envelope.requestId, target: envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
                });
                if (path !== '/v1/actions/projects.worker.status') return { status: 200, data: authorization };
                expect(request.executionAuthorization).toEqual(authorization);
                if (!workerStatusTransport) throw new Error('Destination worker Status transport is not registered');
                const output = await workerStatusTransport(envelope, options?.signal instanceof AbortSignal ? options.signal : undefined);
                assertActionOutputContract('projects.worker.status', output);
                return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.worker.status',
                    requestId: envelope.requestId, execution: { ok: true, result: output } }) };
            }
            if (path === bindExternalActionExecutionAuthorizationHttpPathV1('projects.inspect') || path === '/v1/actions/projects.inspect') {
                expect(options?.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}` });
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
                const inspected = [workspace, targetWorkspace].find(value => value.machineId === request.machineId);
                if (!inspected) throw new Error('Inspection requires an installed fixture Machine');
                const machine = machines.find(value => value.id === inspected.machineId)!;
                expect(envelope).toMatchObject({ target: { kind: 'machine', machineId: machine.id }, input: { workspace: {
                    serverId: homeId, workspaceId: inspected.id, machineId: inspected.machineId, rootPath: inspected.rootPath,
                } } });
                if (path !== '/v1/actions/projects.inspect') return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: 'home-issued-source-inspection', binding: { accountId: 'owner', custodianAccountId: 'owner',
                        authentication: { kind: 'terminal', tokenEpoch: mintedEpoch }, accountEncryptionMode: 'plain', serverIdentityId,
                        machineId: machine.id, installationId: machine.installationId, actionId: 'projects.inspect',
                        requestId: envelope.requestId, target: envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
                }) };
                expect(request.executionAuthorization?.binding).toMatchObject({ authentication: { kind: 'terminal', tokenEpoch: 1 },
                    machineId: machine.id, installationId: machine.installationId, actionId: 'projects.inspect', requestId: envelope.requestId });
                const handler = sourceHandlers.get(`${machine.id}:${getActionSpec('projects.inspect').bindings!.rpcMethod!}`);
                if (!handler) throw new Error('SOURCE inspection handler is not registered');
                const admitted = await admitRequesterAccountActionContext({ authorization: request.executionAuthorization!, credentials,
                    serverId: profileId, serverIdentityId, serverHttpBaseUrl: 'https://home.example',
                    isCurrent: async () => true, isCustodyCurrent: async () => true });
                if (!admitted) throw new Error('SOURCE inspection requester custody was not admitted');
                cleanups.push(() => admitted.dispose());
                const output = await handler(envelope.input, { signal: options?.signal instanceof AbortSignal ? options.signal : ingress.signal,
                    callerAuthority: 'account_automation', callerInputAuthorization: admitted.authorization,
                    machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: machine.id,
                        installationId: machine.installationId!, role: 'manage', encryptionMode: 'plain' },
                    verifyMachineAdmissionCurrent: admitted.isCurrent,
                    localActionContext: { authority: 'account_automation', externalActionExecutionAuthorization: admitted.authorization },
                    originalActionEnvelope: envelope, transportRequestId: envelope.requestId });
                const refused = typeof output === 'object' && output !== null && 'ok' in output && output.ok === false;
                if (!refused) assertActionOutputContract('projects.inspect', output);
                return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.inspect',
                    requestId: envelope.requestId, execution: refused ? output : { ok: true, result: output } }) };
            }
            if (String(url).endsWith('/project-trust/read')) return { status: 200, data: trustedSetupDigest === null ? { status: 'absent' }
                : { status: 'present', revision: 1, content: { t: 'plain', v: { project: { serverId: homeId, projectId: 'project' },
                    reviewedEffectDigest: trustedSetupDigest, approvedAtMs: 1 } } } };
            const refs = workerExecution ? [workspace, targetWorkspace] : [workspace];
            const rows: ProjectAccountRowV1[] = refs.map(value => { const key = { kind: 'workspace-ref' as const, serverId: homeId, id: value.id };
                return { key, revision: 1, content: { t: 'plain', v: { key, value } } }; });
            if (workerExecution) {
                const key = { kind: 'relationship-graph' as const };
                rows.push({ key, revision: relationshipCurrent ? 1 : 2, content: { t: 'plain', v: { key, value: { relationships: relationshipCurrent ? [relationship] : [] } } } });
            }
            return projectAccountRowsReadHttpResponse(rows, String(url), body);
            } catch (error) { sourceBoundaryFailure = error; throw error; }
        });
        let savedPlacement: ProjectServicePlacementV1 | undefined;
        let placementReads = 0;
        const config = createWorkspaceExecutionConfigClientV1({ mode: 'plain', material: null, isCurrent: () => true,
            randomBytes: length => new Uint8Array(length), transport: { read: async () => { placementReads++; return savedPlacement
                ? { status: 'present', revision: 1, content: { t: 'plain', v: { ...createDefaultWorkspaceExecutionSettingsV1(), services: { worker: savedPlacement } } } }
                : { status: 'absent' }; },
                mutate: async () => { throw new Error('read only'); } } });
        const setupProcesses: Array<{ params: PtySpawnParams; pty: ObservedSetupPty }> = [];
        let resolveSetupStarted!: () => void;
        const setupStarted = new Promise<void>(resolve => { resolveSetupStarted = resolve; });
        const terminalSessions = createTerminalPtySessionManager({ ptyProvider: { spawn(params) {
            const pty = new ObservedSetupPty(resolveSetupStarted); setupProcesses.push({ params, pty }); return pty;
        // This fake OS process has no descendants after its supplied exit.
        } }, stopProcessTree: async () => {}, probeProcessGroup: () => 'absent',
            config: { bufferMaxBytes: 1_000_000, bufferMaxEvents: 1000,
                bufferRetentionMs: 600_000, urlParseBufferLimit: 32_768, maxWriteChunkBytes: 16_384, defaultCols: 80, defaultRows: 24 }, env: {}, platform: 'linux' });
        const operationSnapshots: ActionOperationSnapshotV1[] = [];
        let operationIndex = 0;
        const operationRuntime = createHostActionOperationRuntime({ machineId: targetWorkspace.machineId,
            custodyBinding: { serverId: homeId, installationId: 'installation' }, resolveAccountId: async () => 'owner',
            publishSnapshot: snapshot => operationSnapshots.push(snapshot),
            ...(workerExecution ? { generateOperationId: () => ++operationIndex === 1 ? 'service-start-operation' : `setup-operation${operationIndex === 2 ? '' : `-${operationIndex}`}` } : {}) });
        const owner = createManagedServicesOwner({ processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon',
            ...(supervisorPlatform ? { platform: supervisorPlatform } : {}) }),
            // Plugin dependency installation is unreachable for literal Project commands.
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope });
        cleanups.push(async () => { terminalSessions.dispose(); await owner.dispose(); await rm(root, { recursive: true, force: true });
            if (targetRoot !== root) await rm(targetRoot, { recursive: true, force: true }); });
        const ingress: RpcHandlerContext = { signal: new AbortController().signal, transportRequestId: 'service-request',
            machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: targetWorkspace.machineId, installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true };
        let nativeTool: Readonly<{ executablePath: string; args?: readonly string[]; version?: string }> | null = null;
        const admissionDrain = createDaemonAdmissionDrain();
        // Only the Sync controller's native transfer is substituted. Both worker
        // Start and Move consume the same real clean-route preparation result.
        const prepareBetween: WorkspaceSyncHandoffAdapter['prepareBetween'] = (request, signal) => prepareWorkspaceSyncBetween({ ...request, serverId: homeId, signal,
            readCurrent: async () => ({ workspaceRefs: [workspace, targetWorkspace], relationships: relationshipCurrent ? [relationship] : [] }),
            flush: async () => {
                copies++;
                await cp(root, targetRoot, { recursive: true });
                if (copyManifestOverride !== undefined) await writeFile(join(targetRoot, '.happier/project.json'), JSON.stringify(copyManifestOverride));
                await afterCopy?.();
                return nativeSyncStatus();
            } });
        const runtime: ProjectFiniteActionRuntime & { credentials: typeof credentials; hostEnvironment: Record<string, string | undefined> } = { serverId: profileId, machineId: targetWorkspace.machineId, accountId: 'owner', credentials,
            serverHttpBaseUrl: 'https://home.example', isCurrent: async () => true, operationRuntime, terminalSessions,
            workerAdmission: createProjectWorkerAdmission({ machineId: targetWorkspace.machineId, admissionDrain, readPolicy: async () => ({ status: 'ready', policy: { accepting: finiteAccepting, runAtMost: null }, source: 'stored', metadataVersion: 1 }) }),
            resolveWorkspaceExecutionConfig: async () => config, nativeIo: { resolveTool: async () => nativeTool },
            environmentIo: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }),
            platform: 'linux', arch: 'x64', hostEnvironment: {}, successHomeDir: join(targetRoot, 'success'),
            ...(workerExecution ? createWorkspaceSyncWorkerPreparation({ serverId: profileId, serverHttpBaseUrl: 'https://home.example',
                targetMachineId: targetWorkspace.machineId, credentials,
                prepareBetween }) : {}) };
        function projectDefinitionActionFor(ref: WorkspaceRefV1) {
            const nativeIo = { resolveTool: async () => nativeTool };
            return createProjectDefinitionAction({ serverId: profileId, machineId: ref.machineId,
                workingDirectory: ref.rootPath, accessPolicy: { kind: 'restrictedRoots', roots: [ref.rootPath] }, nativeIo,
                inspectSetup: async ({ workspace: address, context, reviewSetupConsent }) => {
                    const requester = { credentials, serverHttpBaseUrl: 'https://home.example' };
                    const association = await resolveProjectSetupAcceptedWorkspace({ ...requester, address, serverId: profileId, signal: context.signal });
                    return inspectProjectSetup({ workspace: association.workspace, projectAssociation: association, requester,
                        purpose: 'setup', approvalContext: context, platform: { os: 'linux', arch: 'x64' }, nativeIo,
                        successHomeDir: join(ref.rootPath, 'inspection-success'), signal: context.signal },
                        reviewSetupConsent ? { reviewConsent: true } : undefined);
                } });
        }
        if (workerExecution) {
            for (const ref of [workspace, targetWorkspace]) registerProjectDefinitionHandlers({ machineId: ref.machineId,
                rpcHandlerManager: { registerHandler: (method, handler) => { sourceHandlers.set(`${ref.machineId}:${method}`, handler); } },
                actionExecutor: createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
                    serverId: profileId, serverHttpBaseUrl: 'https://home.example', sessionId: 'cli-global', mode: 'plain', ctx: null,
                    projectDefinitionAction: projectDefinitionActionFor(ref) })) });
            const inspectSourceProjectManifest = createProjectFiniteSourceManifestInspector({
                credentials, serverId: profileId, serverHttpBaseUrl: 'https://home.example', accountId: 'owner', ingress });
            Object.assign(runtime, { inspectSourceProjectManifest });
        }
        const projectionLifetime = new AbortController();
        const starter = createProjectServiceDeclarationStarter({ resolveRuntime: async () => runtime,
            acquirePluginRuntime: async () => ({ registry: { projectManagedServices: owner, retirementSignal: projectionLifetime.signal }, release: async () => {} }) });
        const targets = (await discoverLocalServiceRunTargets({ roots: [], acceptedWorkspaceRefs: [workspace] })).targets;
        const target = targets.find(target => 'declaration' in target && target.declaration.selection.kind === 'manifest');
        if (!target || !('declaration' in target)) throw new Error('Fixture manifest did not produce a Service declaration');
        const request = { machineId: targetWorkspace.machineId, targetId: target.id, workspace: { serverId: homeId, machineId: 'machine', workspaceId: workspace.id, rootPath: root }, declaration: target.declaration,
            ...(workerExecution ? { choice: { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: targetWorkspace.machineId } } } : {}) };
        const context = { authority: 'account_automation' as const, serverId: homeId, actionRequestId: 'service-request' };
        const history = createLocalServiceLauncherHistoryStore();
        const feed = createLocalServiceLauncherFeed({ machineId: targetWorkspace.machineId, history,
            inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry(),
            projectManagedServices: owner,
            runTargets: () => discoverLocalServiceRunTargets({ roots: [], acceptedWorkspaceRefs: [targetWorkspace] }) });
        const routes = createLocalServiceLauncherRoutes({ feed, history, ...starter });
        let moveHome: Awaited<ReturnType<typeof createProjectServiceMoveHome>> | undefined;
        // Move installs its real Home/key after this base fixture is created.
        // Construct the checker after that OS boundary is ready, as daemon startup does.
        const approvalOriginCurrent = (args: Parameters<NonNullable<ReturnType<typeof createDaemonApprovalExecutionOriginCurrentnessFromCredentials>>>[0]) => {
            const checker = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials,
                machineId: workspace.machineId, serverId: profileId, serverApiUrl: 'https://home.example',
                resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
                    serverUrl: 'https://home.example', resolveCurrentMachineId: () => workspace.machineId,
                    resolveCurrentServerIdentityId: () => serverIdentityId,
                }) });
            if (!checker) throw new Error('Service fixture approval currentness is unavailable');
            return checker(args);
        };
        return { root, workspace, targetRoot, targetWorkspace, serverIdentityId, machineInstallationKeys, projectDefinitionActionFor, manifest, starter, routes, history, request, ingress, context, owner, post, setupProcesses, setupStarted, operationRuntime, operationSnapshots, runtime, admissionDrain, prepareBetween, nativeSyncStatus, approvalOriginCurrent,
            installedActionIdentityFor(machineId: string) {
                const privateKey = machineInstallationKeys.get(machineId);
                if (!privateKey) throw new Error('Service fixture installation is missing');
                return { serverIdentityId, externalActionMachineRequestPrivateKey: privateKey,
                    externalActionMachineInstallationId: machineId === workspace.machineId ? 'source-installation' : 'installation' };
            },
            async installMoveHome() {
                moveHome ??= await createProjectServiceMoveHome({ serverIdentityId,
                    credentials, machineInstallationKeys });
                return moveHome;
            },
            prepareApprovalExecutionAuthorization(args: Parameters<NonNullable<typeof moveHome>['prepareApprovalExecutionAuthorization']>[0]) {
                if (!moveHome) throw new Error('Move Home has not been installed');
                return moveHome.prepareApprovalExecutionAuthorization(args);
            },
            async selectStart(selectedRequest = request, selectedIngress = ingress) {
                // Durable review inspects the retained destination checkout.
                // Fixture seeding is distinct from Start's real Sync transfer.
                if (workerExecution) await cp(root, targetRoot, { recursive: true });
                const review = await starter.prepareStartApproval(selectedRequest, selectedIngress, context);
                if ('ok' in review) throw new Error(`Service review refused: ${review.errorCode}`, { cause: sourceBoundaryFailure });
                return review;
            },
            async createRuntimeActionExecutor(relocateService?: LocalServicesRuntimeActionRoutes['relocateService'], actionRoutes?: LocalServicesRuntimeActionRoutes['actionRoutes'], launcherRoutes = routes, runtimeIngress = ingress) {
                const featureGate = createLocalServicesDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot: () => ({ status: 'ready',
                    features: FeaturesResponseSchema.parse({ features: { localServices: { enabled: true, inventory: { enabled: true },
                        managed: { enabled: true }, actions: { enabled: true }, launcher: { enabled: true } },
                        browser: { enabled: true, viewTargets: { enabled: true } } }, capabilities: {} }) }) });
                await featureGate.refresh();
                return createLocalServicesDaemonRuntimeActionExecutor({ featureGate, ingress: runtimeIngress,
                    routes: { launcherRoutes, ...(relocateService ? { relocateService } : {}), ...(actionRoutes ? { actionRoutes } : {}) } });
            },
            copies: () => copies, placementReads: () => placementReads, withdrawRelationship() { relationshipCurrent = false; },
            changeCopiedManifest(value: unknown) { copyManifestOverride = value; },
            afterCopy(callback: () => void | Promise<void>) { afterCopy = callback; },
            savePlacement(value: ProjectServicePlacementV1) { savedPlacement = value; },
            setNativeTool(value: NonNullable<typeof nativeTool>) { nativeTool = value; },
            bindWorkerStatusTransport(handler: NonNullable<typeof workerStatusTransport>) { workerStatusTransport = handler; },
            trustSetupDigest(value: string) { trustedSetupDigest = value; },
            publishSource(value: boolean) { sourceListed = value; },
            mintSourceEpoch(value: number) { mintedEpoch = value; },
            retireRegistryProjection() { projectionLifetime.abort(); } };
    }

    // Establish native custody through its real owner. SOURCE inspection is an independent
    // Start seam; this composition measures Move over an already running worker occurrence.
    async function seedWorkerService(f: Awaited<ReturnType<typeof fixture>>, workspace = f.targetWorkspace) {
        // A retained worker copy already has the reviewed files before Move;
        // the coordinator must still invoke its own clean preparation after Stop.
        if (f.root !== f.targetRoot) await cp(f.root, f.targetRoot, { recursive: true });
        let phase: 'running' | 'stopped' = 'running';
        const handle = await f.owner.superviseProject({ workspace,
            declaration: { workspaceRefId: workspace.id, selection: { kind: 'manifest', name: 'worker' } },
            cwd: workspace.rootPath, serviceId: 'worker', specIdentity: 'worker', execution: 'portable', isCurrent: () => true,
            requester: { serverId: f.workspace.serverId, accountId: 'owner', machineId: workspace.machineId, installationId: 'installation' },
            // Native process IO is the boundary; native custody, feed and confirmed Stop remain real.
            processSpec: { mode: { kind: 'native', instance: {
                adapter: { pluginId: 'fixture.plugin', localId: 'worker' }, nativeResourceId: 'worker-instance' },
                lifecycle: { inspect: async () => ({ phase, readiness: 'not_reported', endpoint: null }),
                    stop: async () => { phase = 'stopped'; return { status: 'stopped' }; } } } },
            authorizeLaunch: async () => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
                env: {}, release: async () => {} }),
        });
        return { currentTarget: LocalServiceManagedServiceActionTargetV1Schema.parse({ kind: 'managed_service',
            managedServiceId: handle.instanceId, machineId: handle.workspace.machineId, workspaceId: handle.workspace.id,
            cwd: handle.cwd, declaration: handle.declaration }) };
    }

    // HTTP persistence is the boundary. The real approval owner prepares the
    // compound Move and later dispatches the person's decision through its executor.
    async function approvedMoveContext(f: Awaited<ReturnType<typeof fixture>>, proposed: unknown) {
        const request = ProjectServiceRelocateInputV1Schema.parse(proposed);
        const home = await f.installMoveHome();
        const priorGet = vi.mocked(axios.get).getMockImplementation()!;
        const priorPost = f.post.getMockImplementation()!;
        let artifact: Record<string, unknown> | undefined;
        vi.mocked(axios.get).mockImplementation(async (url, options) => {
            const path = new URL(String(url)).pathname;
            if (path.startsWith('/v1/artifacts/')) return artifact && path === `/v1/artifacts/${artifact.id}`
                ? { status: 200, data: artifact } : { status: 404, data: { error: 'artifact_not_found' } };
            return await priorGet(url, options);
        });
        f.post.mockImplementation(async (url, body, options) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/artifacts/read') {
                const read = ArtifactReadBatchHttpInputV1Schema.parse(body);
                const items = read.artifactIds.map(artifactId => {
                    if (!artifact || artifact.id !== artifactId) return { artifactId, ok: false as const,
                        error: 'artifact_not_found' as const, status: 404 as const, retryable: false };
                    const { body: _body, ...header } = artifact;
                    return 'projection' in read ? { artifactId, ok: true as const, artifact: header }
                        : { artifactId, ok: true as const, artifact, recipientCensus: null };
                });
                return { status: 200, data: 'projection' in read
                    ? ArtifactReadHeadersBatchResponseV1Schema.parse({ projection: 'headers', items })
                    : ArtifactReadBatchResponseV1Schema.parse({ items }) };
            }
            if (path === '/v1/artifacts') {
                const input = readCarrierMutation(body);
                artifact = { id: input.id, header: input.header, body: input.body, dataEncryptionKey: input.dataEncryptionKey,
                    ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
                return { status: 200, data: { id: input.id, headerVersion: 1, bodyVersion: 1 } };
            }
            if (artifact && path === `/v1/artifacts/${artifact.id}`) {
                const input = readCarrierMutation(body);
                expect(input).toMatchObject({ expectedHeaderVersion: artifact.headerVersion, expectedBodyVersion: artifact.bodyVersion });
                artifact = { ...artifact, header: input.header, body: input.body,
                    headerVersion: Number(artifact.headerVersion) + 1, bodyVersion: Number(artifact.bodyVersion) + 1 };
                return { status: 200, data: { success: true, headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } };
            }
            return await priorPost(url, body, options);
        });
        const store = createCliApprovalsArtifactStore({ credentials: f.runtime.credentials!, serverId: 'home', getAccountEncryptionMode: async () => 'plain' });
        const proposal = await home.run(createActionExecutor({ ...createUnavailableActionTransportDeps(), actionAutomations: createEmptyActionAutomationPort('owner'), ...store,
            prepareHostReviewedChildren: args => args.actionId === 'projects.service.relocate'
                ? prepareProjectServiceMoveChildren({ request: ProjectServiceRelocateInputV1Schema.parse(args.input),
                    context: args.context, credentials: f.runtime.credentials!, serverBaseUrl: 'https://home.example',
                    inspectSetup: workspace => f.projectDefinitionActionFor(workspace)({ actionId: 'projects.inspect',
                        input: projectServiceMoveInspectionInput(workspace, true), context: args.context }) })
                : Promise.resolve(null),
        }), 'projects.service.relocate', request, {
            ...f.context, serverIdentityId: f.serverIdentityId, surface: 'cli', runtimeAccountId: 'owner', executionRunTargetMachineId: f.workspace.machineId,
            machineAdmission: { ...f.ingress.machineAdmission!, machineId: f.workspace.machineId, installationId: 'source-installation' },
            verifyMachineAdmissionCurrent: f.ingress.verifyMachineAdmissionCurrent,
            actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
                'projects.service.relocate': { approvalRequiredSurfaces: ['cli'] },
            } }),
        });
        expect(proposal, JSON.stringify(proposal)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        if (!proposal.ok || !proposal.result || typeof proposal.result !== 'object'
            || !('artifactId' in proposal.result)) throw new Error('Move approval was not recorded');
        const artifactId = String(proposal.result.artifactId);
        const open = ApprovalRequestV2Schema.parse(await store.approvalsGet({ artifactId, serverId: 'home' }));
        expect(open).toMatchObject({ status: 'open', requestedSurface: 'cli', actionArgs: request });
        expect(home.signedInputs.at(-1)?.input, 'signed Move input matches persisted approval').toEqual(open.actionArgs);
        expect(home.signedInputs.at(-1)?.requesterConfirmation, 'signed confirmation matches persisted approval').toEqual(open.requesterConfirmation);
        expect(home.signedInputs.at(-1)?.target, 'signed target matches persisted approval').toEqual(open.executionOriginV1?.target);
        const signed = home.signedInputs.at(-1)!;
        const origin = open.executionOriginV1!;
        expect(signed.authorization.token === origin.externalActionExecutionAuthorization?.token, 'stored Home token is unchanged').toBe(true);
        expect(signed.sessionTargetsV1, 'Move has no Session selector').toBeUndefined();
        expect(verifyExternalActionApprovalInputV1({ authorizationToken: origin.externalActionExecutionAuthorization!.token,
            actionId: open.actionId, input: open.actionArgs, target: origin.target!,
            ...(open.requesterConfirmation ? { requesterConfirmation: open.requesterConfirmation } : {}),
            signature: origin.externalActionInputSignature!,
            publicKey: installationKeyPairFixture(f.machineInstallationKeys.get(f.workspace.machineId)!.slice(0, 32)).publicKey }),
        'stored Move signature verifies with original SOURCE installation').toBe(true);
        return { request: ProjectServiceRelocateInputV1Schema.parse(open.actionArgs),
            async execute(executor: ReturnType<typeof createActionExecutor>,
                context: Parameters<ReturnType<typeof createActionExecutor>['execute']>[2]) {
                const decision = await home.run(executor, 'approval.request.decide', { artifactId, decision: 'approve' }, {
                    ...context, serverIdentityId: f.serverIdentityId, surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner',
                });
                expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
                const settled = ApprovalRequestV2Schema.parse(await store.approvalsGet({ artifactId, serverId: 'home' }));
                const result = buildActionExecuteResultFromRecordedApprovalExecution(settled);
                if (!result) throw new Error(`Move decision has no execution receipt: ${JSON.stringify(settled)}`);
                return result;
            } };
    }

    function observeMoveOperation(f: Awaited<ReturnType<typeof fixture>>, operations: ReturnType<typeof createHostActionOperationRuntime>,
        phases: string[], cancelAfterStop = false): NonNullable<ActionExecutorDeps['runActionOperation']> {
        return request => operations.runActionOperation({ ...request, execute: context => request.execute({ ...context,
            operationProgress: { update(update) {
                context.operationProgress?.update(update);
                if (update.phase) phases.push(update.phase);
                if (cancelAfterStop && update.phase === 'stopped' && context.operationAcceptance) {
                    operations.runner.cancel({ accountId: 'owner', machineId: f.workspace.machineId }, context.operationAcceptance.operationId);
                }
            } },
        }) });
    }

    it('revalidates SOURCE-bound worker Move through two installed executors', async () => {
        const f = await fixture(false, undefined, true, 'portable', 'home', 'srv_serviceHome');
        await f.installMoveHome();
        const started = await seedWorkerService(f, f.workspace);
        const old = f.owner.listProjectServices()[0]!;
        const phases: string[] = [];
        const operations = createHostActionOperationRuntime({ machineId: f.workspace.machineId,
            resolveAccountId: async () => 'owner', generateOperationId: () => 'source-to-worker' });
        const workerAction = (machineId: string) => createProjectWorkerAction({ machineId, serverId: 'home',
            serverHttpBaseUrl: 'https://home.example', credentials: f.runtime.credentials!, accountId: 'owner',
            admission: createProjectWorkerAdmission({ machineId, admissionDrain: createDaemonAdmissionDrain(),
                readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: null }, source: 'stored', metadataVersion: 1 }) }),
            isFiniteExecutionLive: () => true, isServiceExecutionLive: () => true });
        const common = { token: f.runtime.credentials!.token, credentials: f.runtime.credentials!, serverId: 'home',
            ...f.installedActionIdentityFor(f.workspace.machineId),
            serverHttpBaseUrl: 'https://home.example', sessionId: 'cli-global', mode: 'plain' as const, ctx: null,
            pluginActionExecutionOwner: 'current_process' as const };
        const worker = createCliActionExecutor({ ...common, runtimeActionMachineId: f.targetWorkspace.machineId,
            ...f.installedActionIdentityFor(f.targetWorkspace.machineId),
            projectWorkerAction: workerAction(f.targetWorkspace.machineId) });
        let statusRequests = 0;
        const readWorkerStatus = async (request: unknown, signal?: AbortSignal) => {
            const input = getActionSpec('projects.worker.status').inputSchema.parse(request);
            const result = await worker.execute('projects.worker.status', input, { ...f.context, surface: 'rpc',
                runtimeAccountId: 'owner', externalActionTarget: { kind: 'machine', machineId: f.targetWorkspace.machineId },
                ...(signal ? { signal } : {}) });
            expect(result).toMatchObject({ ok: true, result: { eligible: true, candidate: { machineId: f.targetWorkspace.machineId } } });
            if (!result.ok) throw new Error('Destination status refused');
            assertActionOutputContract('projects.worker.status', result.result);
            statusRequests++;
            return result.result;
        };
        f.bindWorkerStatusTransport((envelope, signal) => readWorkerStatus(envelope.input, signal));
        // Machine transport is the boundary. Both installed executors, status producers,
        // SOURCE coordinator, native custody, row readers and strict codecs stay real.
        vi.spyOn(machineRpcBoundary, 'callExactMachineRpc').mockImplementation(async call => {
            expect(call.machineId).toBe(f.targetWorkspace.machineId);
            expect(call.method).toBe(getActionSpec('projects.worker.status').bindings!.rpcMethod);
            expect(call.credentials.token).toBe(f.runtime.credentials!.token);
            return await readWorkerStatus(call.request, call.signal);
        });
        // The native controller's worker-copy observation is a network boundary.
        vi.spyOn(machineRpcBoundary, 'callMachineRpc').mockImplementation(async call => {
            expect(call.method).toBe(RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST);
            return { statuses: [f.nativeSyncStatus()] };
        });
        let content: WorkspaceExecutionConfigContentV1 | null = null;
        let revision = 0;
        vi.spyOn(axios, 'request').mockImplementation(async config => {
            const path = new URL(String(config.url)).pathname;
            if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (path === '/v1/projects/execution/config/read') return { status: 200, data: content
                ? { status: 'present', revision, content } : { status: 'absent' } };
            expect(path).toBe('/v1/projects/execution/config/mutate');
            content = WorkspaceExecutionConfigMutationRequestV1Schema.parse(config.data).content;
            return { status: 200, data: { status: 'updated', revision: ++revision, cursor: revision } };
        });
        reconnectCliActionAutomationsV1({ token: f.runtime.credentials!.token, serverHttpBaseUrl: 'https://home.example' });
        const source = createCliActionExecutor({ ...common, runtimeActionMachineId: f.workspace.machineId,
            projectDefinitionAction: f.projectDefinitionActionFor(f.workspace),
            runActionOperation: observeMoveOperation(f, operations, phases),
            isApprovalExecutionOriginCurrent: f.approvalOriginCurrent,
            prepareApprovalExecutionAuthorization: f.prepareApprovalExecutionAuthorization,
            projectWorkerAction: workerAction(f.workspace.machineId),
            accountServerActionDeps: createAccountServerActionDeps(common),
            runtimeActionExecute: await f.createRuntimeActionExecutor(createProjectServiceRelocationRoute({
                serverBaseUrl: 'https://home.example', credentials: f.runtime.credentials!, projectManagedServices: f.owner,
                resolveWorkspaceSyncHandoffAdapter: () => null })) });
        const workspace = { serverId: f.workspace.serverId, refId: f.workspace.id };
        const destination = { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: f.targetWorkspace.machineId } };
        const proposedRequest = { workspace, sourceMachineId: f.workspace.machineId, serviceName: 'worker', requestId: 'source-to-worker', currentTarget: started.currentTarget,
            destination, selectedTarget: { machineId: f.targetWorkspace.machineId }, desiredPlacement: { workspace, serviceName: 'worker',
                expectedRevision: 'absent' as const, expected: { kind: 'absent' as const }, value: { runsOn: destination, unavailable: 'fail' as const } } };
        const approval = await approvedMoveContext(f, proposedRequest);
        const result = await approval.execute(source, { ...f.context, surface: 'cli' });
        const settled = await operations.runner.waitForTerminal({ accountId: 'owner', machineId: f.workspace.machineId }, 'source-to-worker');
        // Stop at the real unbound preparation port after status admission; this
        // measures destination dispatch without inventing clean-copy/start success.
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(settled, JSON.stringify({ settled, phases })).toMatchObject({ state: 'failed', error: { errorCode: 'workspace_sync_unavailable' } });
        expect(statusRequests).toBe(1);
        expect(phases).toEqual(['stopping', 'stopped', 'copying']);
        expect(old.snapshot().state).toBe('stopped');
        expect(f.copies()).toBe(0);
    });

    it.each(['ready', 'unavailable', 'refused_start'] as const)('moves a portable native Service through the SOURCE coordinator, clean copy and registered destination starter (%s)', async outcome => {
        const available = outcome !== 'unavailable';
        const h = await fixture(false, { kind: 'native', tool: 'package_script', file: 'package.json', target: 'dev' }, true, 'portable', 'home', 'srv_serviceHome');
        const home = await h.installMoveHome();
        await writeFile(join(h.root, 'package.json'), JSON.stringify({ scripts: { dev: 'native service' } }));
        h.setNativeTool({ executablePath: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)', '--'] });
        const started = await seedWorkerService(h, h.workspace);
        const old = h.owner.listProjectServices()[0]!;
        h.afterCopy(() => {
            expect(old.snapshot().state).toBe('stopped');
            if (outcome === 'refused_start') Object.assign(h.runtime, { isCurrent: async () => false });
        });
        const common = { token: h.runtime.credentials!.token, credentials: h.runtime.credentials!, serverId: 'home',
            ...h.installedActionIdentityFor(h.workspace.machineId),
            serverHttpBaseUrl: 'https://home.example', sessionId: 'cli-global', mode: 'plain' as const, ctx: null,
            pluginActionExecutionOwner: 'current_process' as const };
        const worker = createCliActionExecutor({ ...common, runtimeActionMachineId: h.targetWorkspace.machineId,
            ...h.installedActionIdentityFor(h.targetWorkspace.machineId),
            projectWorkerAction: createProjectWorkerAction({ machineId: h.targetWorkspace.machineId, serverId: 'home',
                serverHttpBaseUrl: 'https://home.example', credentials: h.runtime.credentials!, accountId: 'owner',
                admission: h.runtime.workerAdmission, isFiniteExecutionLive: () => false, isServiceExecutionLive: () => available }),
            runtimeActionExecute: await h.createRuntimeActionExecutor() });
        const receiving = home.createReceivingRpc(h.targetWorkspace.machineId, worker);
        const workerRpc = receiving.rpc;
        registerActionSpecRpcHandlers({ rpcHandlerManager: workerRpc, actionIds: ['projects.worker.status'],
            targetMachineId: h.targetWorkspace.machineId, defaultMachineTarget: true, actionExecutor: worker });
        registerDaemonLocalServicesMachineRpcHandlers(workerRpc, { machineId: h.targetWorkspace.machineId, serverId: 'home',
            localServicesLauncher: h.routes, resolveLauncherActionExecutor: () => worker });
        h.bindWorkerStatusTransport((envelope, signal) => {
            if (!envelope.target) throw new Error('Destination worker Status requires its exact target');
            return workerRpc.invokeLocal(getActionSpec('projects.worker.status').bindings!.rpcMethod!,
                createTargetedActionRpcRequestV1(envelope.input, envelope.target), { signal: signal ?? h.ingress.signal,
                    rpcContext: h.ingress });
        });
        let startAcknowledgement: unknown;
        let sourceReceiver: ReturnType<typeof home.createReceivingRpc>;
        vi.spyOn(machineRpcBoundary, 'callExactMachineRpc').mockImplementation(async call => {
            if (call.method === RPC_METHODS.DAEMON_SERVICE_MOVE_START_CLAIM) {
                expect(call.machineId).toBe(h.workspace.machineId);
                return await sourceReceiver.invoke(call);
            }
            expect(call.machineId).toBe(h.targetWorkspace.machineId);
            if (call.method === getActionSpec('projects.worker.status').bindings!.rpcMethod) {
                return await workerRpc.invokeLocal(call.method, call.request, { signal: call.signal ?? h.ingress.signal,
                    rpcContext: h.ingress });
            }
            expect(call.method).toBe(getActionSpec('localServices.launcher.start').bindings!.rpcMethod);
            expect(old.snapshot().state).toBe('stopped');
            const transported = TargetedActionRpcRequestV1Schema.parse(call.request);
            expect(transported.target).toEqual({ kind: 'machine', machineId: h.targetWorkspace.machineId });
            expect(transported.input).toMatchObject({
                machineId: h.targetWorkspace.machineId,
                workspaceId: h.targetWorkspace.id,
                declaration: { workspaceRefId: h.targetWorkspace.id, selection: h.request.declaration.selection },
                choice: { kind: 'workers', destination: { kind: 'machine', machineId: h.targetWorkspace.machineId } },
            });
            startAcknowledgement = await receiving.invoke(call);
            return startAcknowledgement;
        });
        vi.spyOn(machineRpcBoundary, 'callMachineRpc').mockImplementation(async call => {
            expect(call.method).toBe(RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST);
            return { statuses: [h.nativeSyncStatus()] };
        });
        let content: WorkspaceExecutionConfigContentV1 | null = null;
        let revision = 0;
        vi.spyOn(axios, 'request').mockImplementation(async config => {
            const path = new URL(String(config.url)).pathname;
            if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (path === '/v1/projects/execution/config/read') return { status: 200, data: content
                ? { status: 'present', revision, content } : { status: 'absent' } };
            expect(path).toBe('/v1/projects/execution/config/mutate');
            content = WorkspaceExecutionConfigMutationRequestV1Schema.parse(config.data).content;
            return { status: 200, data: { status: 'updated', revision: ++revision, cursor: revision } };
        });
        // The adapter's reached method is the real Sync route above; unrelated
        // handoff/session operations cannot be used as an alternate copier.
        const handoff: WorkspaceSyncHandoffAdapter = { prepareBetween: h.prepareBetween,
            async prepare() { throw new Error('Move does not prepare a Session handoff'); },
            async finalize() { throw new Error('Move does not finalize a Session handoff'); },
            async commit() { throw new Error('Move does not commit a Session handoff'); },
            async abort() { throw new Error('Move does not abort a Session handoff'); } };
        const sourceIngress = { ...h.ingress, machineAdmission: { ...h.ingress.machineAdmission!, machineId: h.workspace.machineId } };
        const phases: string[] = [];
        const operations = createHostActionOperationRuntime({ machineId: h.workspace.machineId, resolveAccountId: async () => 'owner',
            generateOperationId: () => 'native-move', supportsCoreCancellation: () => true });
        reconnectCliActionAutomationsV1({ token: h.runtime.credentials!.token, serverHttpBaseUrl: 'https://home.example' });
        const source = createCliActionExecutor({ ...common, runtimeActionMachineId: h.workspace.machineId,
            projectDefinitionAction: h.projectDefinitionActionFor(h.workspace),
            runActionOperation: observeMoveOperation(h, operations, phases),
            isApprovalExecutionOriginCurrent: h.approvalOriginCurrent,
            prepareApprovalExecutionAuthorization: h.prepareApprovalExecutionAuthorization,
            accountServerActionDeps: createAccountServerActionDeps(common),
            runtimeActionExecute: await h.createRuntimeActionExecutor(createProjectServiceRelocationRoute({
                serverBaseUrl: 'https://home.example', credentials: h.runtime.credentials!, projectManagedServices: h.owner,
                resolveWorkspaceSyncHandoffAdapter: () => handoff }), undefined, h.routes, sourceIngress) });
        sourceReceiver = home.createReceivingRpc(h.workspace.machineId, source);
        registerActionOperationRpcHandlers(sourceReceiver.rpc, operations.handlers);
        const workspace = { serverId: h.workspace.serverId, refId: h.workspace.id };
        const destination = { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: h.targetWorkspace.machineId } };
        const proposedRequest = { workspace, sourceMachineId: h.workspace.machineId, serviceName: 'worker', requestId: 'native-source-worker-move', currentTarget: started.currentTarget,
            destination, selectedTarget: { machineId: h.targetWorkspace.machineId }, desiredPlacement: { workspace, serviceName: 'worker',
                expectedRevision: 'absent' as const, expected: { kind: 'absent' as const }, value: { runsOn: destination, unavailable: 'fail' as const } } };
        const approval = await approvedMoveContext(h, proposedRequest);
        const result = await approval.execute(source, { ...h.context, surface: 'cli' });
        const operation = await operations.runner.waitForTerminal({ accountId: 'owner', machineId: h.workspace.machineId }, 'native-move');
        if (!available) {
            expect(result).toMatchObject({ ok: false, errorCode: 'project_worker_unsupported' });
            expect(old.snapshot().state).toBe('running');
            expect(phases).toEqual([]);
            expect(h.copies()).toBe(0);
            return;
        }
        if (outcome === 'refused_start') {
            expect(operation, JSON.stringify({ operation, startAcknowledgement, phases })).toMatchObject({ state: 'failed', progress: { phase: 'stopped' },
                error: { errorCode: 'project_requester_credentials_unavailable' } });
            expect(phases).toEqual(['stopping', 'stopped', 'copying', 'starting', 'stopped']);
            expect(operation).not.toHaveProperty('observation');
            expect(old.snapshot().state).toBe('stopped');
            expect(h.owner.listProjectServices()).toHaveLength(0);
            expect(await operations.handlers.cancel({ operationId: 'native-move' })).toEqual({ kind: 'already_settled' });
            return;
        }
        expect(operation, JSON.stringify({ operation, startAcknowledgement, phases })).toMatchObject({ state: 'succeeded' });
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(operation).toMatchObject({ result: { status: 'moved', currentTarget: {
            machineId: h.targetWorkspace.machineId, workspaceId: h.targetWorkspace.id, cwd: h.targetRoot,
        } } });
        expect(phases).toEqual(['stopping', 'stopped', 'copying', 'starting']);
        expect(h.copies()).toBe(1);
        expect(h.owner.listProjectServices()).toHaveLength(1);
        expect(h.owner.listProjectServices()[0]?.snapshot().state).toBe('running');
        await h.owner.listProjectServices()[0]?.stop();
    });

});
