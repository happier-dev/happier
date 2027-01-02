import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { createSessionDraftAccountStorageFixture } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ProjectCommandActionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { computeActionInputApprovalDigestV1, computeActionReviewDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { installPressBoundClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { readProjectManifestDocument } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import { createDefaultWorkspaceExecutionSettingsV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createMachinePoolPrivateViewFixture, createMachinePoolViewFixture } from '@/dev/testkit/fixtures/machinePoolFixtures';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createProjectSetupReviewFixture } from '@/dev/testkit/fixtures/projectSetupReview';
import { ProjectSetupConsentFailureDetailsV1Schema } from '@happier-dev/protocol/actions/projectSetupConsentFailure';
import { ProjectWorkerActionOutputSchemasV1 } from '@happier-dev/protocol/actions/specs/projectWorkers';
import { PROJECT_TRUST_ROUTE_V1, ProjectTrustMutationRequestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';
import { act } from 'react-test-renderer';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    deriveWorkspaceSyncRelationshipId, projectWorkspaceSyncAdmissionInputV1,
    ExternalActionMachineBootstrapV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import * as React from 'react';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { encodeTerminalStreamBytes, TERMINAL_STREAM_MAX_FRAME_DECODED_BYTES, TERMINAL_STREAM_MAX_READ_BYTES, TerminalStreamReadRequestSchema } from '@happier-dev/protocol/terminal/stream';
import { TERMINAL_OUTPUT_GAP_MARKER } from '@/sync/domains/terminal/stream/runtime';
import { teamSetupRepositoryRequestIdV1 } from '@happier-dev/protocol/teams/setupBatchV1';
import type { SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { userRequestLeaseOwner } from '@/sync/runtime/connectivity/userRequestLease';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';

// Component probes retain the real controller/Actions; only native rendering is substituted.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => { throw new Error('A browser copy uses the browser clipboard'); }) }));
// The virtual list measures a live DOM. Keep every row and its real contents without that geometry.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const foreignDisclosure = vi.hoisted(() => vi.fn(async (_title: string, _body: string) => true));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: foreignDisclosure } }).module;
});

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

// Only Home HTTP, device credentials and the Socket.IO discovery/status relay are replaced.
// The default Action host, captured Account, policy and original-Account HTTP delivery stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const calls: Array<{ serverUrl: string | undefined; token: unknown; request: SocketRpcRequestPayload }> = [];
let response: unknown;
let consumeAcknowledgement: (() => void) | undefined;
let rejectOpenJson = false;
let restoreHttpReplyDecoder: (() => void) | undefined;
const rpcResponses = new Map<string, unknown>();
let workerStatusReply: (() => Promise<unknown>) | undefined;
const workerStatusReads: Array<{ machineId: string; input: unknown; signal: AbortSignal | null | undefined }> = [];
const configureRelay: NonNullable<Parameters<typeof installDisconnectedServerSocketBoundary>[0]> = (socket, serverUrl) => {
    socket.connected = true;
    socket.emit = vi.fn<typeof socket.emit>(() => socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, request: SocketRpcRequestPayload) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) throw new Error(`Unexpected relay event: ${event}`);
        calls.push({ serverUrl, token: socket.auth && typeof socket.auth === 'object' ? Reflect.get(socket.auth, 'token') : undefined, request });
        const reply = rpcResponses.get(request.method);
        return { ok: true, result: typeof reply === 'function' ? reply(request) : reply ?? response };
    });
};
installDisconnectedServerSocketBoundary(configureRelay);
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { createProjectManifestActionClient } = await import('@/components/projects/projectSetup/projectManifestActionClient');
// Load the real UI graph during collection; compilation is not a Script behavior deadline.
await import('@/components/projects/projectSetup/ProjectScriptsBody');
let serverId: string;
let requesterHomeId: string;
const serverUrl = 'https://finite-requester.test';
const requesterToken = createAccountTokenForTests('requester', { currentAccount: true });
function omitRunnerClaim<T extends { runnerClaim?: unknown }>(row: T): Omit<T, 'runnerClaim'> {
    const { runnerClaim: _runnerClaim, ...published } = row;
    return published;
}
/** The key each of the person's own computers published at its installation. */
function ownInstallation(machineId: string) {
    return installationKeyPairFixture(new Uint8Array(32).fill(machineId === 'source' ? 11 : 12));
}
function answerOwnMachineActions(homeId: string, accountId: string, serverIdentityId = 'srv_finite_requester',
    machineIds: readonly string[] = ['source', 'selected-worker']): void {
    const machines = machineIds.map(id => ({
        ...createPlainMachineRowFixture({ id, accountId }),
        // The strict published Machine row has no runner claim; the Action bootstrap schema defaults one.
        ...omitRunnerClaim(ExternalActionMachineBootstrapV1Schema.parse({
        id, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
        installationId: `${id}-installation`, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null,
        access: { custodian: { accountId, displayName: accountId }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    })), installationMlDsa65PublicKey: encodeBase64(ownInstallation(id).publicKey, 'base64url') }));
    homes.answer(homeId, '/v1/machines', { body: machines });
    for (const machine of machines) homes.answer(homeId, `GET /v1/machines/${machine.id}`, { body: { machine } });
    for (const actionId of ['projects.prepare', 'projects.script.run', 'projects.compute.exec', 'projects.inspect', 'projects.worker.status'] as const) {
        homes.answer(homeId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const machine = machines.find(candidate => candidate.id === request.machineId);
            if (!machine) throw new Error('Unknown own finite Machine');
            // A Run on another computer than its Project's Source is admitted for exactly that Source.
            // These Accounts are plain, so every request is readable at the Home.
            const { input, requestId } = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
            if (!requestId) throw new Error('Expected an identified finite Action');
            const sync = projectWorkspaceSyncAdmissionInputV1(actionId, input);
            const source = sync && machines.find(candidate => candidate.id === sync.sourceMachineId);
            if (sync && !source?.installationId) throw new Error('Unknown own finite Source');
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `own-finite-root-${actionId}`, installationRecipient: installationRecipientAnswerFixture(ownInstallation(machine.id), machine.installationId!), binding: {
                accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
                machineId: machine.id, installationId: machine.installationId, custodianAccountId: accountId,
                accountEncryptionMode: 'plain', actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                ...(sync && source ? { workspaceSyncAdmission: {
                    relationshipId: sync.relationshipId ?? deriveWorkspaceSyncRelationshipId(requestId),
                    sourceWorkspaceRefId: sync.sourceWorkspaceRefId,
                    source: { actorAccountId: accountId, custodianAccountId: accountId, machineId: source.id,
                        installationId: source.installationId, role: 'manage', encryptionMode: 'plain' },
                } } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
            } }) };
        } });
        homes.answer(homeId, `/v1/actions/${actionId}`, { select: async (body, { signal }) => {
            const admitted = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const request = ExternalActionRequestEnvelopeV1Schema.parse(admitted.success ? admitted.data.envelope : body);
            const machineId = request.target?.kind === 'machine' ? request.target.machineId : 'source';
            const readReply = () => rpcResponses.get(`${machineId}:${getActionSpec(actionId).bindings!.rpcMethod}`) ?? response;
            if (actionId === 'projects.worker.status') {
                workerStatusReads.push({ machineId, input: request.input, signal });
                const result = machineId === 'selected-worker' && workerStatusReply
                    ? await waitForNetworkResponseForTests(workerStatusReply(), signal) : readReply();
                return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: request.requestId,
                    execution: { ok: true, result } }) };
            }
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: request.requestId,
                execution: actionId === 'projects.inspect'
                    ? { ok: true, result: readReply() }
                    : response && typeof response === 'object' && 'ok' in response
                        ? response : { ok: true, result: response },
            }) };
        } });
    }
}
function ownFiniteRelayRequests(actionId: keyof typeof PROJECT_FINITE_ACTION_RPC_METHODS_V1, answered = false) {
    return homes.requestsFor(`/v1/actions/${actionId}`).map(record => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(record.input);
        expect(request.executionAuthorization).toBeDefined();
        expect(request.executionAuthorization?.binding).toMatchObject({ actionId, requestId: request.envelope.requestId,
            machineId: request.machineId, target: request.envelope.target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) });
        expect(request.executionAuthorization?.binding.accountId).toBe(request.executionAuthorization?.binding.custodianAccountId);
        // Only the person's own answer travels sealed to their own computer.
        expect(request.executionAuthorization?.requesterAccountContext !== undefined).toBe(answered);
        expect(request.executionAuthorization?.managedFiniteWake).toBeUndefined();
        return { ...record, input: request.envelope };
    });
}
function answerExplicitScriptWorkerPlacement(): void {
    const inspectionMethod = getActionSpec('projects.inspect').bindings?.rpcMethod;
    const statusMethod = getActionSpec('projects.worker.status').bindings?.rpcMethod;
    if (!inspectionMethod || !statusMethod) throw new Error('Missing canonical project placement RPC binding');
    // Current SOURCE permission and worker eligibility are separate read replies,
    // not the finite Action's later setup-review or completion receipt.
    rpcResponses.set(`source:${inspectionMethod}`, ProjectDefinitionInspectOutputSchema.parse({
        definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(JSON.stringify({
            version: 1, scripts: { check: { execution: 'portable', source: { kind: 'command', command: 'echo checked' } } },
        })) },
        detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
    }));
    homes.answer(requesterHomeId, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 1,
        content: { t: 'plain', v: createDefaultWorkspaceExecutionSettingsV1() },
    } });
    rpcResponses.set(`selected-worker:${statusMethod}`, {
        eligible: true, candidate: { serverId, machineId: 'selected-worker' }, load: { kind: 'unknown' }, explanation: 'load_unknown',
    });
}
beforeEach(async () => {
    installDisconnectedServerSocketBoundary(configureRelay);
    await homes.reset(); await loadSyncSingletonForTests(); calls.length = 0; rpcResponses.clear(); consumeAcknowledgement = undefined;
    rejectOpenJson = false; workerStatusReply = undefined; workerStatusReads.length = 0;
    foreignDisclosure.mockReset().mockResolvedValue(true);
    requesterHomeId = await homes.addHome({ name: 'Finite requester', serverUrl, serverIdentityId: 'srv_finite_requester',
        accountId: 'requester', currentAccount: true, active: false, machinePoolsEnabled: true });
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    serverId = resolveServerProfileScopeIdForIdentifier(requesterHomeId);
    // Exact worker preflight now reads receiving eligibility through the canonical status Action.
    rpcResponses.set('selected-worker:projects.worker.status', { eligible: true,
        candidate: { serverId, machineId: 'selected-worker' }, load: { kind: 'unknown' }, explanation: 'eligible' });
    await homes.addHome({ name: 'Focused custodian', serverUrl: 'https://finite-custodian.test', accountId: 'custodian' });
    homes.answer(requesterHomeId, '/v1/account/encryption', { body: AccountEncryptionModeResponseSchema.parse({ mode: 'plain', updatedAt: 1 }) });
    homes.answer(requesterHomeId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    answerOwnMachineActions(requesterHomeId, 'requester');
    const readHttpReply = Response.prototype.text;
    const replyDecoder = vi.spyOn(Response.prototype, 'text').mockImplementation(async function (this: Response) {
        const body = await readHttpReply.call(this);
        let payload: unknown;
        try { payload = JSON.parse(body); } catch { return body; }
        // The connection drops before the last bytes of the receipt arrive.
        if (rejectOpenJson && payload && typeof payload === 'object' && 'actionId' in payload && payload.actionId === 'projects.open') {
            return body.slice(0, -1);
        }
        // Reading an effect's receipt off the wire is the real boundary. Abort only after a
        // complete Action ACK exists, not during issuance or discovery reads.
        if (ExternalActionResponseEnvelopeV1Schema.safeParse(payload).success) consumeAcknowledgement?.();
        return body;
    });
    restoreHttpReplyDecoder = () => replyDecoder.mockRestore();
});
afterEach(async () => { restoreHttpReplyDecoder?.(); restoreHttpReplyDecoder = undefined; await homes.reset(); });

describe('Project finite delivery through the default UI Action host', () => {
    it('composes Team setup through real Actions and opens an editable first task only on request', async () => {
        const [{ runTeamSetupPlan, openTeamSetupFirstTask },
            { createFrontDoorActionExecute }, { OpenProjectResultV1Schema },
            { readNewSessionDraftFromRepository }, { router }] = await Promise.all([
            import('@/components/teams/setup/teamSetupPlan'), import('./frontDoorRuntimeActionExecutor'),
            import('@happier-dev/protocol/projects/openProjectV1'),
            import('@/components/sessions/composer/newSessionDraftRepositoryAdapter'), import('expo-router'),
        ]);
        const { useTeamSetupPlan } = await import('@/components/teams/setup/useTeamSetupPlan');
        const restoreActions = await installRealActionExecutorModuleLoader();
        try {
            const scope = { serverId, accountId: 'requester' };
            // This Team Machine belongs to another custodian. Preserve the real
            // private Account delivery path and replace only its Home HTTP replies.
            const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
            const machine = { ...createPlainMachineRowFixture({ id: 'source', accountId: 'custodian' }),
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
            homes.answer(requesterHomeId, 'GET /v1/machines/source', { body: { machine } });
            homes.answer(requesterHomeId, '/v1/actions/projects.open/execution-authorization', { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'team-open-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                    accountId: scope.accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: serverId,
                    machineId: machine.id, installationId: machine.installationId, custodianAccountId: 'custodian',
                    accountEncryptionMode: 'plain', actionId: 'projects.open', requestId: request.envelope.requestId,
                    target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                } }) };
            } });
            const firstResponse = createDeferred<void>();
            const issuedRequestIds: string[] = [];
            const opened = OpenProjectResultV1Schema.parse({ kind: 'opened',
                workspace: { serverId, workspaceId: 'team-project', machineId: 'source', rootPath: '/team/repo' },
                directory: '/team/repo', setup: 'notRequired' });
            const refused = OpenProjectResultV1Schema.parse({ kind: 'refused', code: 'project_setup_review_unavailable' });
            homes.answer(requesterHomeId, '/v1/actions/projects.open', { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const { requestId } = request.envelope;
                if (!requestId) throw new Error('Expected an identified Project open request');
                issuedRequestIds.push(requestId);
                const result = issuedRequestIds.length === 2 ? refused : opened;
                return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.open',
                    requestId, execution: { ok: true, result } }),
                    ...(issuedRequestIds.length === 1 ? { respondAfter: firstResponse.promise } : {}) };
            } });
            const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
            const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
            homes.answer(requesterHomeId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({
                workspaceRefs: [{ id: 'team-project', serverId, machineId: 'source', rootPath: '/team/repo', createdAtMs: 1 }],
            }) });
            vi.mocked(router.push).mockClear();
            const executeAction = createFrontDoorActionExecute(createDefaultActionExecutor());
            const context = { serverId, expectedAccountId: scope.accountId,
                surface: 'ui' as const, authority: 'present_user' as const };
            const controller = await renderHook(() => useTeamSetupPlan(executeAction, context));
            const prepared = await controller.getCurrent().prepare({
                target: { serverId, homeId: 'srv_finite_requester', machineId: 'source' },
                repositories: ['first', 'second', 'third'].map(id => ({ id, input: {
                    source: { kind: 'source' as const, id, revision: 2, selector: {
                        provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
                        repository: { nameWithOwner: `team/${id}` }, protocol: 'https' as const,
                    } }, materialization: { kind: 'attach' as const },
                } })), isCurrent: () => true });
            expect(prepared).toMatchObject({ ok: true });
            expect(calls).toEqual([]);
            expect(homes.requestsFor('/v1/actions/projects.open')).toHaveLength(0);
            if (!prepared?.ok) throw new Error('Team review did not prepare');
            let retire = () => {};
            let current = true;
            let setupPromise!: ReturnType<typeof runTeamSetupPlan>;
            await act(async () => { setupPromise = controller.getCurrent().run({ plan: prepared.plan,
                selection: { team: { serverId, teamId: 'joined-team' }, lifetime: { scope, isCurrent: () => current,
                    onRetire: cancel => { retire = cancel; return { dispose() {} }; } },
                    sources: ['first', 'second', 'third'].map(id => ({ id, revision: 2, name: `Team ${id}`,
                        owner: { kind: 'team', teamId: 'joined-team' }, audience: [], createdByAccountId: null })), },
            }); });
            await vi.waitFor(() => expect(issuedRequestIds).toHaveLength(1));
            const selected = controller.getCurrent().batch;
            expect(selected).toMatchObject({ running: true, selection: { team: { serverId, teamId: 'joined-team' },
                target: { serverId, machineId: 'source' }, repositories: [
                    { source: { id: 'first', revision: 2, name: 'Team first' } },
                    { source: { id: 'second', revision: 2, name: 'Team second' } },
                    { source: { id: 'third', revision: 2, name: 'Team third' } },
                ] } });
            expect(selected?.dispatched).toEqual(new Set(['first']));
            firstResponse.resolve();
            let setup!: Awaited<ReturnType<typeof runTeamSetupPlan>>;
            await act(async () => { setup = await setupPromise; });
            expect(setup).toMatchObject({ completed: false, machine: null, machineSettlement: null, repositories: [
                { id: 'first', result: { ok: true, result: opened } },
                { id: 'second', result: { ok: false, errorCode: 'project_setup_review_unavailable' } },
                { id: 'third', result: { ok: true, result: opened } },
            ] });
            // A failed repository names the setup it belongs to; the setup's own derivation leads to the request that failed.
            const refusedRepository = setup.repositories[1]!.result;
            if (refusedRepository.ok || !refusedRepository.requestId) throw new Error('Expected the refused repository to name its setup');
            expect(teamSetupRepositoryRequestIdV1(refusedRepository.requestId, 1)).toBe(issuedRequestIds[1]);
            expect(homes.requestsFor('/v1/actions/projects.open')).toHaveLength(3);
            expect(issuedRequestIds).toEqual(selected?.selection.repositories.map(repository => repository.requestId));
            expect(controller.getCurrent().batch).toMatchObject({ running: false, settlement: setup });
            current = false;
            act(() => retire());
            expect(controller.getCurrent().batch).toBeNull();
            await controller.unmount();
            expect(vi.mocked(router.push)).not.toHaveBeenCalled();
            if (opened.kind !== 'opened') throw new Error('Transport fixture did not open');
            // The ordinary composer writes into its loaded Account repository.
            const [{ storage }, { publishAppliedActiveServerSnapshot }, { setActiveServerId }] = await Promise.all([
                import('@/sync/domains/state/storage'), import('@/sync/runtime/orchestration/appliedActiveServerRuntime'),
                import('@/sync/domains/server/serverProfiles'),
            ]);
            await setActiveServerId(requesterHomeId, { scope: 'device' });
            publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 1 });
            storage.getState().activateProfileScope(scope);
            const { prepareLocalSessionDraftScope } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            await prepareLocalSessionDraftScope(scope);
            const draft = await openTeamSetupFirstTask({ executeAction, context, project: opened,
                lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
                machineId: 'source', prompt: 'Explore this Team project' });
            expect(draft).toMatchObject({ kind: 'opened' });
            if (draft.kind !== 'opened') throw new Error('Editable composer did not open');
            expect(readNewSessionDraftFromRepository({ scope, draftId: draft.draftId }))
                .toMatchObject({ input: 'Explore this Team project', selectedMachineId: 'source', selectedPath: '/team/repo' });
        } finally {
            restoreActions();
            const [{ publishAppliedActiveServerRuntimeAvailability }, { resetSessionDraftRepositoryForTests }] = await Promise.all([
                import('@/sync/runtime/orchestration/appliedActiveServerRuntime'), import('@/sync/ops/sessionDrafts/sessionDraftRepository'),
            ]);
            resetSessionDraftRepositoryForTests();
            publishAppliedActiveServerRuntimeAvailability(false);
        }
    });

    it.each([
        { outcome: 'approve', surface: 'agent' }, { outcome: 'approve', surface: 'cli' }, { outcome: 'reject', surface: 'mcp' },
        { outcome: 'cancel', surface: 'cli' }, { outcome: 'changed', surface: 'agent' },
        { outcome: 'retired', surface: 'agent' },
    ] as const)('routes an agent remembered-setup request through Inbox: $surface / $outcome', async ({ outcome, surface }) => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        const { decideApprovalAsInbox } = await import('@/dev/testkit/harness/approvalInbox');
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const previousProjectRows = storage.getState().projectAccountRows;
        const previousPinnedWorkspaceRefs = storage.getState().pinnedWorkspaceRefIds;
        const scope = { serverId, accountId: 'requester' };
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const project = { serverId, projectId: 'accepted-project' };
        const digest = 'reviewed-setup-effect';
        const held = ProjectCommandActionOutputV1Schema.parse({ operation: {
            version: 1, operationId: 'agent-held-setup', actionId: 'projects.prepare',
            scope: { accountId: 'requester', machineId: 'source' }, state: 'accepted', revision: 1, createdAt: 1,
            title: 'Prepare', cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'setup',
                serverId, machineId: 'source', workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath, sourceWorkspace: workspace },
            setupReview: { kind: 'pendingApproval', code: 'project_setup_consent_required',
                ...createProjectSetupReviewFixture(['setup'], digest) },
        } }).operation;
        let current = held;
        rpcResponses.set(`source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, { kind: 'found', operation: current });
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1 },
        } } } });
        storage.getState().activateProjectAccountRowsScope(scope);
        storage.getState().applyProjectAccountRowsForScope(scope, createProjectAccountRowsFixture(scope, { workspaceRefs: [{
            id: workspace.workspaceId, serverId, machineId: 'source', rootPath: '/repo', projectKey: project.projectId, createdAtMs: 1,
        }] }));
        homes.answer(requesterHomeId, `${PROJECT_TRUST_ROUTE_V1}/read`, { body: { status: 'absent' } });
        homes.answer(requesterHomeId, `${PROJECT_TRUST_ROUTE_V1}/mutate`, { select: body => {
            expect(ProjectTrustMutationRequestV1Schema.parse(body)).toMatchObject({ project, expectedRevision: 'absent',
                content: { t: 'plain', v: { project, reviewedEffectDigest: digest } } });
            const { setupReview: _review, ...resumed } = current;
            current = { ...resumed, revision: current.revision + 1 };
            rpcResponses.set(`source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, { kind: 'found', operation: current });
            return { body: { status: 'updated', revision: 1, cursor: 1 } };
        } });
        if (surface === 'cli' && outcome === 'approve') {
            // The terminal proposes; the Account UI later decides. Caller input
            // cannot promote an Account credential into terminal provenance.
            const provenance = AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' });
            const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'requester', provenance, tokenEpoch: 0 })))}.signature`;
            await homes.switchAccount(requesterHomeId, 'requester', { token });
        }
        let account = await captureLazyActionAccountContext(serverId);
        try {
            const input = { workspace, phase: 'setup', heldOperationId: held.operationId, expectedEffectDigest: digest, consentScope: 'untilChanged' };
            const executor = createDefaultActionExecutor();
            const requestId = 'agent-remember-request';
            const caller = { kind: 'session' as const, sessionId: 'requesting-session', starterDepth: 0, turnDepth: 0 };
            const target = { kind: 'machine' as const, machineId: 'source' };
            let sourceComputer: Awaited<ReturnType<typeof answerExternalActionAccountForHome>> | undefined;
            const deliveries: unknown[] = [];
            const signed = outcome === 'approve' && surface !== 'cli' ? ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'signed-setup-request', binding: { accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
                    serverIdentityId: account.serverIdentityId, machineId: 'source', installationId: 'source-installation',
                    custodianAccountId: 'requester', accountEncryptionMode: 'plain', actionId: 'projects.prepare', requestId, target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
                    sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn-1', callerPermissionMode: null, requestId },
                    sessionActionSource: { machineId: 'source', installationId: 'source-installation' },
                },
            }) : undefined;
            if (signed) {
                // The deferred approval returns its receipt to the asking Session. That Session's own computer is
                // online: it says what a Session accepts, then receives the result.
                const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
                for (const actionId of ['action.spec.get', 'session.message.send'] as const) {
                    sourceComputer = await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId: 'source',
                        installationId: 'source-installation', tokenEpoch: 0, execute: value => {
                            if (actionId === 'action.spec.get') return { actionSpec: actionSpecToActionDefinitionV1(
                                getActionSpec('session.message.send'), { surface: 'ui', includeOutputSchema: false }) };
                            deliveries.push(value);
                            return { status: 'accepted', localId: String(Reflect.get(Object(value), 'localId')) };
                        } });
                }
                homes.answer(requesterHomeId, '/v1/machines', { body: [sourceComputer!.machine] });
                await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
                    id: 'source', active: true, activeAt: Date.now(), installationId: 'source-installation',
                })]);
                const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
                const sessionAnswer = { body: { session: createPlainSessionWithDisplayRecordFixture({ id: caller.sessionId,
                    active: true, metadata: { machineId: 'source', path: '/repo', host: 'tester.local' } }) } };
                homes.answer(requesterHomeId, `/v2/sessions/${caller.sessionId}`, sessionAnswer);
                homes.answer(requesterHomeId, `/v2/sessions/${caller.sessionId}?accessProjectionVersion=1`, sessionAnswer);
                const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
                const { PENDING_INPUT_PROTOCOL_VERSION_V4 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
                const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
                const baseFeatures = createRootLayoutFeaturesResponse();
                const features = createRootLayoutFeaturesResponse({ capabilities: {
                    serverIdentity: { serverIdentityId: 'srv_finite_requester' }, session: {
                        ...baseFeatures.capabilities.session, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 },
                    },
                } });
                homes.answer(requesterHomeId, '/v1/features', { body: features });
                homes.answer(requesterHomeId, '/v1/features/authenticated', { body: features });
                expect(await getServerFeaturesSnapshot({ serverId, force: true })).toMatchObject({ status: 'ready' });
            }
            const requested = await executor.execute('projects.prepare', input, { serverId, surface,
                authority: surface === 'cli' && outcome === 'approve' ? 'present_user' : 'account_automation',
                approvalProfileId: null,
                actionRequestId: requestId,
                ...(surface === 'cli' && outcome === 'approve' ? { actionCaller: { kind: 'host' as const },
                    externalActionTarget: target, executionRunTargetMachineId: 'source' }
                    : { defaultSessionId: caller.sessionId, defaultSessionMachineId: 'source' }),
                ...(signed ? { actionCaller: caller, externalActionTarget: target, externalActionExecutionAuthorization: signed,
                    callerPermissionMode: null, sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: 'turn-1', via: 'action' as const },
                    signExternalActionApprovalInput: args => sourceComputer!.signApprovalInput({ authorizationToken: args.authorization.token,
                        actionId: args.actionId, input: args.input, target: args.target }) } : {}),
            });
            expect(requested, JSON.stringify(requested)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            if (!requested.ok) throw new Error(requested.errorCode);
            const created = ActionApprovalRequestCreatedResultSchema.parse(requested.result);
            const artifact = await account.fetchArtifact(created.artifactId);
            if (typeof artifact?.body !== 'string') throw new Error('Expected inline approval Artifact body');
            const proposal = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
            expect(proposal).toMatchObject({ status: 'open', actionArgs: input, preview: { setupReview: { reviewedEffectDigest: digest } } });
            if (surface === 'cli' && outcome === 'approve') {
                expect(proposal.executionOriginV1).toMatchObject({ authority: 'present_user', surface: 'cli', caller: { kind: 'host' } });
            }
            const { readProjectCommandApproval } = await import('@/components/approvals/ProjectCommandApprovalFacts');
            expect(readProjectCommandApproval(proposal)).toMatchObject({ kind: 'setup', setupReview: { reviewedEffectDigest: digest } });
            expect(homes.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`)).toEqual([]);
            // Review is exact-id demand, with no background polling while approval is pending.
            const reviewReads = () => calls.filter(call => call.request.method === `source:${ACTION_OPERATION_RPC_METHODS_V2.get}`);
            expect(reviewReads()).toHaveLength(1);
            expect(await executor.execute('approval.request.decide', { artifactId: created.artifactId, decision: 'approve' },
                { serverId, surface: 'agent', authority: 'account_automation', defaultSessionId: 'requesting-session',
                    actionsSettings: { v: 1, actions: {}, approvalWaivedSurfaces: { 'approval.request.decide': ['agent'] } } }))
                .toMatchObject({ ok: false, errorCode: 'present_user_required' });
            if (outcome === 'changed') {
                current = { ...held, revision: 2, setupReview: { ...held.setupReview!, reviewedEffectDigest: 'changed-effect' } };
                rpcResponses.set(`source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, { kind: 'found', operation: current });
            }
            if (outcome === 'retired') rpcResponses.set(`source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, { kind: 'not_found' });
            if (surface === 'cli' && outcome === 'approve') {
                account.dispose();
                await homes.switchAccount(requesterHomeId, 'requester', { token: requesterToken });
                account = await captureLazyActionAccountContext(serverId);
            }
            const decided = await decideApprovalAsInbox(serverId, created.artifactId,
                outcome === 'changed' || outcome === 'retired' ? 'approve' : outcome);
            expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: {
                status: outcome === 'approve' ? 'executed' : outcome === 'changed' || outcome === 'retired' ? 'failed'
                    : outcome === 'reject' ? 'rejected' : 'canceled',
            } });
            expect(homes.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`)).toHaveLength(outcome === 'approve' ? 1 : 0);
            if (outcome === 'approve') {
                expect(current.setupReview).toBeUndefined();
                const settled = await account.fetchArtifact(created.artifactId);
                if (typeof settled?.body !== 'string') throw new Error('Expected a persisted approval execution receipt');
                expect(ApprovalRequestV2Schema.parse(JSON.parse(settled.body))).toMatchObject({ status: 'executed', execution: { ok: true } });
            }
            if (signed) {
                expect(decided).toMatchObject({ ok: true, result: { delivery: {
                    status: 'accepted', localId: `approval-result:${created.artifactId}`,
                } } });
                expect(deliveries).toEqual([expect.objectContaining({ sessionId: caller.sessionId,
                    localId: `approval-result:${created.artifactId}`, requestedAction: { v: 1, kind: 'enqueue' } })]);
                expect(homes.requestsFor(`/v2/sessions/${caller.sessionId}/pending`)).toEqual([]);
            }
            expect(reviewReads()).toHaveLength(outcome === 'approve' ? 4 : outcome === 'changed' ? 3 : outcome === 'retired' ? 2 : 1);
            expect(ownFiniteRelayRequests('projects.prepare')).toEqual([]);
            expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([]);
        } finally {
            account.dispose();
            storage.setState({ projectAccountRows: previousProjectRows, pinnedWorkspaceRefIds: previousPinnedWorkspaceRefs });
            actionOperationStore.reset();
        }
    });
    it.each(['caller', 'account'] as const)('ends an issued worker status read when its %s retires on an inactive Home', async retirement => {
        answerExplicitScriptWorkerPlacement();
        let release!: (reply: unknown) => void;
        let issued = false;
        const delayedStatus = new Promise<unknown>(resolve => { release = resolve; });
        workerStatusReply = () => { issued = true; return delayedStatus; };
        const controller = new AbortController();
        let settled: unknown;
        const pending = createDefaultActionExecutor().execute('projects.worker.status', {
            workspace: { serverId, refId: 'source-workspace' },
            destination: { kind: 'machine', machineId: 'selected-worker' }, purpose: 'finite',
        }, { serverId, surface: 'ui', authority: 'present_user', signal: controller.signal })
            .then(value => { settled = value; }, error => { settled = error; });
        try {
            await vi.waitFor(() => expect(issued).toBe(true));
            expect(workerStatusReads).toHaveLength(1);
            expect(workerStatusReads[0]!.signal?.aborted).toBe(false);
            if (retirement === 'caller') controller.abort();
            else await homes.switchAccount(requesterHomeId, 'replacement-requester', { currentAccount: true });
            await vi.waitFor(() => expect(settled, 'issued RPC must settle when invoking custody retires').toBeDefined());
            expect(settled).toMatchObject(retirement === 'caller'
                ? { name: 'AbortError' } : { ok: false, errorCode: 'action_account_scope_changed' });
            expect(workerStatusReads[0]!.signal?.aborted).toBe(true);
            expect(workerStatusReads).toHaveLength(1);
            expect(userRequestLeaseOwner.hasActiveLease()).toBe(false);
        } finally {
            release(rpcResponses.get('selected-worker:projects.worker.status'));
            await pending;
        }
    });

    it('keeps Script Run admission alive beyond the scoped worker status response cutoff', async () => {
        answerExplicitScriptWorkerPlacement();
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const details = ProjectSetupConsentFailureDetailsV1Schema.parse({
            kind: 'pendingApproval', code: 'project_setup_effect_changed', ...createProjectSetupReviewFixture(['setup'], 'current-effect'),
        });
        response = { ok: false, errorCode: 'project_setup_effect_changed', error: 'project_setup_effect_changed', details };
        let release!: (reply: unknown) => void;
        let issued = false;
        const delayedStatus = new Promise<unknown>(resolve => { release = resolve; });
        workerStatusReply = () => { issued = true; return delayedStatus; };
        const executor = createDefaultActionExecutor();
        const client = createProjectManifestActionClient({ workspace, expectedAccountId: 'requester',
            execute: (id, value, context) => executor.execute(id, value, { ...context,
                actionRequestId: 'delayed-status-script', presentUserConfirmation: { actionId: 'projects.script.run' } }),
        });
        vi.useFakeTimers();
        let settled: unknown;
        const pending = client.runScript({ kind: 'named', name: 'check' }, {
            kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' },
        }).then(value => { settled = value; }, error => { settled = error; });
        try {
            await vi.waitFor(() => expect(issued).toBe(true));
            await vi.advanceTimersByTimeAsync(30_001);
            expect(settled).toBeUndefined();
            expect(ownFiniteRelayRequests('projects.script.run')).toEqual([]);
            release(rpcResponses.get('selected-worker:projects.worker.status'));
            await pending;
            expect(settled).toMatchObject({ code: 'project_setup_effect_changed', consent: details });
            expect(ownFiniteRelayRequests('projects.script.run')[0]?.input).toMatchObject({
                requestId: 'delayed-status-script', target: { kind: 'machine', machineId: 'selected-worker' },
            });
            expect(workerStatusReads[0]!.signal?.aborted).toBe(false);
            expect(userRequestLeaseOwner.hasActiveLease()).toBe(false);
        } finally {
            release(rpcResponses.get('selected-worker:projects.worker.status'));
            vi.useRealTimers();
            await pending;
        }
    });
    it.each(['accepts', 'refuses'] as const)('carries Script Run consent through placement when the selected Worker %s', async disposition => {
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {
                'projects.script.run': { approvalRequiredSurfaces: ['ui'] },
                'projects.inspect': { approvalRequiredSurfaces: ['ui'] },
            } },
        } } } });
        answerExplicitScriptWorkerPlacement();
        homes.answer(requesterHomeId, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { ...createDefaultWorkspaceExecutionSettingsV1(), unavailable: 'fail' } },
        } });
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const sourceRead = { workspace, read: { kind: 'placement' } };
        const sourceConfirmation = vi.fn();
        const source = { machineId: 'source', installationId: 'source-installation' };
        const worker = { machineId: 'selected-worker', installationId: 'selected-worker-installation' };
        const canAccept = disposition === 'accepts';
        await answerExternalActionAccountForHome(homes, serverId, { actionId: 'projects.worker.status', ...worker,
            additionalMachines: [source], tokenEpoch: 0, requesterInvocation: 'required', execute: () =>
                ProjectWorkerActionOutputSchemasV1['projects.worker.status'].parse(canAccept
                    ? rpcResponses.get('selected-worker:projects.worker.status') : {
                        eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'not_accepting',
                    }),
        });
        await answerExternalActionAccountForHome(homes, serverId, { actionId: 'projects.inspect', ...source,
            additionalMachines: [worker], tokenEpoch: 0, requesterInvocation: 'required', execute: (input, context) => {
                sourceConfirmation(context.invocation?.presentUserConfirmation);
                expect(input).toEqual(sourceRead);
                return ProjectDefinitionInspectOutputSchema.parse(
                    rpcResponses.get(`source:${getActionSpec('projects.inspect').bindings!.rpcMethod}`));
            },
        });
        const accepted = ProjectCommandActionOutputV1Schema.parse({ operation: {
            version: 1, operationId: 'script-op', actionId: 'projects.script.run',
            scope: { accountId: 'requester', machineId: worker.machineId }, state: 'accepted',
            revision: 1, createdAt: 1, title: 'Run script', cancellation: 'supported',
            domainRef: { kind: 'projectCommand', purpose: 'script', serverId, machineId: worker.machineId,
                workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath, sourceWorkspace: workspace },
        } });
        await answerExternalActionAccountForHome(homes, serverId, { actionId: 'projects.script.run', ...worker,
            additionalMachines: [source], tokenEpoch: 0, requesterInvocation: 'required', execute: (input, context) => {
                expect(input).toMatchObject({ workspace });
                expect(context.authorization.binding.workspaceSyncAdmission).toMatchObject({
                    sourceWorkspaceRefId: workspace.workspaceId, source,
                });
                return accepted;
            },
        });
        const confirm = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(
            async review => review.actionId === 'projects.script.run');
        const result = await createDefaultActionExecutor({ presentUserActionConfirmation: confirm }).execute('projects.script.run', {
            workspace, selection: { kind: 'named', name: 'check' },
            choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' } },
        }, { serverId, surface: 'ui', authority: 'present_user', actionRequestId: 'script-worker-consent' });

        expect(result).toMatchObject(canAccept ? { ok: true, result: accepted } : { ok: false, errorCode: 'not_accepting',
            details: { kind: 'no_worker_can_accept', reason: 'not_accepting', unavailable: 'fail' },
        });
        expect(homes.requestsFor('/v1/actions/projects.script.run')).toHaveLength(canAccept ? 1 : 0);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(sourceConfirmation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            actionId: 'projects.inspect', target: { kind: 'machine', machineId: 'source' },
            inputDigest: computeActionInputApprovalDigestV1('projects.inspect', sourceRead),
        }));
    });

    it('cancels project setup when the native confirmation presenter declines without dispatch', async () => {
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1 },
        } } } });
        const actionId = 'projects.prepare';
        const input = {
            workspace: { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' },
            phase: 'setup',
        };
        // Replace only the native person's choice, retaining Action admission and delivery.
        const confirmation = vi.fn(async () => false);
        const result = await createDefaultActionExecutor({ presentUserActionConfirmation: confirmation }).execute(actionId, input,
            { serverId, surface: 'ui', authority: 'present_user' });

        expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(confirmation).toHaveBeenCalledWith(expect.objectContaining({ actionId, input }));
        expect(foreignDisclosure).not.toHaveBeenCalled();
        expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(0);
    });

    it.each(['machines.terminal.open', 'machines.terminal.restart'] as const)(
        'asks a person who wants to be asked first once for a package script, with the name the computer read: %s', async actionId => {
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } },
        } } } });
        const input = { serverId, machineId: 'source', terminalKey: 'script-tab', cwd: '/repo',
            launch: { kind: 'package_script', runTargetId: 'project-service:dev' } };
        // Only the computer can read the script behind the id, so its review says more than the App could.
        const preview = { actionId, actionArgs: input, packageScript: 'dev', summary: 'Open a terminal in “repo” and run the package script “dev”.' };
        const reviewDigest = computeActionReviewDigestV1(actionId, { actionArgs: input, preview });
        const refusal = { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
            details: { review: { actionArgs: input, preview }, reviewDigest } };
        const received: unknown[] = [];
        await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId: 'source', tokenEpoch: 0,
            failure: result => result === refusal ? refusal : null,
            execute: (_value, context) => {
                received.push(context.invocation);
                return context.invocation.presentUserConfirmation?.reviewDigest === reviewDigest
                    ? { ok: true, terminalId: 'script-terminal', reused: false } : refusal;
            },
        });
        const confirmation = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => true);
        const result = await createDefaultActionExecutor({ presentUserActionConfirmation: confirmation }).execute(actionId, input,
            { serverId, surface: 'ui', authority: 'present_user', actionRequestId: 'script-press' });

        expect(result).toMatchObject({ ok: true, result: { terminalId: 'script-terminal' } });
        expect(confirmation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId, preview: expect.objectContaining({ packageScript: 'dev' }) }));
        expect(received).toEqual([1, 2].map(() => expect.objectContaining({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } })));
    });

    it.each((['projects.prepare', 'projects.script.run', 'projects.compute.exec'] as const).flatMap(actionId =>
        (['canonical', 'profileAlias'] as const).flatMap(homeInput =>
            (['confirm', 'decline'] as const).map(decision => ({ actionId, homeInput, decision })))))(
        'carries the native finite review through original Account HTTP delivery: $actionId / $homeInput / $decision', async ({ actionId, homeInput, decision }) => {
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } },
        } } } });
        const workspace = { serverId: homeInput === 'canonical' ? serverId : requesterHomeId,
            workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const input = actionId === 'projects.prepare'
            ? { workspace, phase: 'setup', heldOperationId: 'held-setup', expectedEffectDigest: 'a'.repeat(64), consentScope: 'thisTime' }
            : actionId === 'projects.script.run' ? { workspace, selection: { kind: 'named', name: 'check' }, choice: { kind: 'primary' } }
                : { workspace, executable: 'make', argv: ['check'], cwd: '/repo', choice: { kind: 'primary' } };
        const canonicalInput = { ...input, workspace: { ...workspace, serverId } };
        answerExplicitScriptWorkerPlacement();
        rpcResponses.set(`source:${getActionSpec('projects.inspect').bindings!.rpcMethod}`, ProjectDefinitionInspectOutputSchema.parse({
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(JSON.stringify({
                version: 1, scripts: { check: { execution: 'portable', source: { kind: 'command', command: 'echo checked' } } },
            })) },
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
            setupReview: createProjectSetupReviewFixture(['setup']),
        }));
        const accepted = ProjectCommandActionOutputV1Schema.parse({ operation: {
            version: 1, operationId: 'held-setup', actionId,
            scope: { accountId: 'requester', machineId: 'source' }, state: 'accepted', revision: 2, createdAt: 1,
            title: 'Prepare', cancellation: 'supported', domainRef: { kind: 'projectCommand',
                purpose: actionId === 'projects.prepare' ? 'setup' : actionId === 'projects.script.run' ? 'script' : 'exec',
                serverId, machineId: 'source', workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath, sourceWorkspace: canonicalInput.workspace },
        } });
        let reviewDigest: string | undefined;
        let receivedConfirmation: unknown;
        let receivedInput: unknown;
        let receivedTarget: unknown;
        let reviewedInput: unknown;
        const confirmation = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async review => {
            reviewedInput = review.input;
            reviewDigest = computeActionReviewDigestV1(actionId, { actionArgs: review.input, preview: review.preview });
            return decision === 'confirm';
        });
        const refusal = { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' };
        await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId: 'source', tokenEpoch: 0,
            requesterInvocation: 'optional', failure: result => result === refusal ? refusal : null,
            execute: (value, context) => {
                receivedInput = value;
                receivedTarget = context.target;
                receivedConfirmation = context.invocation?.presentUserConfirmation;
                if (!receivedConfirmation) return refusal;
                return accepted;
            },
        });
        const result = await createDefaultActionExecutor({ presentUserActionConfirmation: confirmation }).execute(actionId, input,
            { serverId, surface: 'ui', authority: 'present_user', actionRequestId: 'native-held-setup' });

        expect(confirmation, JSON.stringify(result)).toHaveBeenCalledTimes(1);
        expect(reviewDigest).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(reviewedInput).toEqual(canonicalInput);
        if (decision === 'decline') {
            expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(0);
            expect(homes.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`)).toHaveLength(0);
            return;
        }
        expect(receivedInput, JSON.stringify({ result,
            requests: homes.requests.map(row => ({ serverId: row.serverId, path: row.path })) })).toEqual(canonicalInput);
        expect(receivedTarget).toEqual({ kind: 'machine', machineId: 'source' });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: accepted });
        expect(receivedConfirmation).toMatchObject({ actionId, inputDigest: computeActionInputApprovalDigestV1(actionId, canonicalInput),
            requestId: 'native-held-setup', accountId: 'requester', serverId: 'srv_finite_requester',
            target: { kind: 'machine', machineId: 'source' }, reviewDigest });
        expect(homes.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`)).toHaveLength(0);
    });

    it.each(['confirmed_opened', 'managed_opened', 'different_managed_installation', 'invalid_json', 'mismatched', 'mismatched_refusal', 'outcome_unknown', 'acknowledged_502', 'pre_open_refusal'] as const)('keeps original Open custody after HTTP settlement: %s', async settlement => {
        const [{ createProjectOpenController }, { createSessionDraftRepository }, { createSessionDraftCipher },
            { captureLazyActionAccountContext }] = await Promise.all([
            import('@/components/projects/activation/projectOpenController'),
            import('@/sync/ops/sessionDrafts/sessionDraftRepository'),
            import('@/sync/encryption/sessionDraftEncryption'),
            import('./actionAccountContext'),
        ]);
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: settlement === 'confirmed_opened' ? { v: 1 }
                : { v: 1, approvalWaivedSurfaces: { 'projects.open': ['ui'] } },
        } } } });
        // Own non-finite Open uses its incumbent RPC. Foreign custody is the
        // reachable Account HTTP path whose lost acknowledgement must not replay.
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const installationId = 'source-installation';
        const machine = { ...createPlainMachineRowFixture({ id: 'source', accountId: 'custodian' }), ...omitRunnerClaim(ExternalActionMachineBootstrapV1Schema.parse({
            id: 'source', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
            installationId,
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null,
            access: { custodian: { accountId: 'custodian', displayName: 'Custodian' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        })), installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
        homes.answer(requesterHomeId, '/v1/machines', { body: [machine] });
        homes.answer(requesterHomeId, 'GET /v1/machines/source', { body: { machine } });
        homes.answer(requesterHomeId, '/v1/actions/projects.open/execution-authorization', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-open-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_finite_requester',
                machineId: machine.id, installationId: machine.installationId, custodianAccountId: machine.access!.custodian.accountId,
                accountEncryptionMode: 'plain', actionId: 'projects.open', requestId: request.envelope.requestId,
                target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
            } }) };
        } });
        const account = await captureLazyActionAccountContext(serverId);
        const scope = { serverId, accountId: 'requester' };
        const storage = new Map<string, string>();
        let draftRow: SessionDraftRecordV2 | null = null;
        let mutationSequence = 100;
        const repository = createSessionDraftRepository({
            scope, syncEnabled: true,
            randomUUID: () => `00000000-0000-4000-8000-${String(mutationSequence++).padStart(12, '0')}`,
            storage: { getString: key => storage.get(key), getAllKeys: () => [...storage.keys()], set: (key, value) => storage.set(key, value), delete: key => storage.delete(key) },
            cipher: createSessionDraftCipher({ accountStorage: createSessionDraftAccountStorageFixture('plain'),
                getSessionContext: () => { throw new Error('Open cannot create a Session'); }, randomBytes: size => new Uint8Array(size) }),
            // Authenticated retained draft storage/CAS is the persistence boundary;
            // the real repository must settle admission before any Open POST.
            transport: { read: async () => draftRow ? { status: draftRow.content ? 'present' : 'deleted', record: draftRow } : { status: 'absent' },
                list: async () => ({ items: draftRow ? [draftRow] : [] }), mutate: async request => {
                    if (request.expectedRevision !== (draftRow?.revision ?? 'absent')) return { status: 'conflict', current: draftRow ?? { status: 'absent' } };
                    draftRow = { address: request.address, revision: (draftRow?.revision ?? -1) + 1,
                        content: request.content, createdAt: 1, updatedAt: 2 };
                    return { status: 'updated', record: draftRow };
                } },
        });
        const targetManaged = settlement === 'managed_opened' || settlement === 'different_managed_installation'
            ? { managedId: 'accepted-guest', controller: { machineId: 'source', installationId } } : undefined;
        const input = { serverId, machineId: 'source', source: { kind: 'folder' as const, path: '/repo' },
            materialization: { kind: 'attach' as const, ...(targetManaged ? { targetManaged } : {}) } };
        let effects = 0;
        let carriedConfirmation: unknown;
        let openingRequestId: string | undefined;
        rejectOpenJson = settlement === 'invalid_json';
        homes.answer(requesterHomeId, '/v1/actions/projects.open', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            openingRequestId = request.envelope.requestId;
            if (targetManaged) {
                expect(request.envelope).toMatchObject({ input });
                effects += 1;
                return { body: { v: 1, actionId: 'projects.open', requestId: request.envelope.requestId,
                    execution: { ok: true, result: { kind: 'opened', workspace: { v: 2, kind: 'managed',
                        serverId, workspaceId: 'confirmed-project', rootPath: '/repo', ...targetManaged,
                        ...(settlement === 'different_managed_installation' ? {
                            controller: { ...targetManaged.controller, installationId: 'other-installation' },
                        } : {}),
                    }, directory: '/repo', setup: 'notRequired' } } } };
            }
            if (settlement === 'confirmed_opened') {
                carriedConfirmation = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: machine.id, installationId: machine.installationId,
                    serverIdentityId: 'srv_finite_requester', installationXWing: installationXWingFixture(installation.secretKey),
                    includeInvocation: true })?.invocation?.presentUserConfirmation;
                effects += 1;
                return { body: { v: 1, actionId: 'projects.open', requestId: request.envelope.requestId,
                    execution: { ok: true, result: { kind: 'opened', workspace: {
                        serverId, machineId: 'source', workspaceId: 'confirmed-project', rootPath: '/repo',
                    }, directory: '/repo', setup: 'approvalRequired' } } } };
            }
            if (settlement === 'pre_open_refusal') return { status: 409,
                body: { error: 'invalid_request', code: 'target_unavailable', requestId: request.envelope.requestId } };
            effects += 1;
            if (settlement === 'acknowledged_502') return { status: 502 };
            if (settlement === 'mismatched_refusal') return { status: 409,
                body: { error: 'invalid_request', code: 'target_unavailable', requestId: 'another-open' } };
            return { body: { v: 1, actionId: 'projects.open',
                requestId: settlement === 'mismatched' ? 'another-open' : request.envelope.requestId,
                execution: { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { operationId: 'original-open' } } } };
        } });
        const navigation: unknown[] = [];
        const controller = createProjectOpenController({ repository, scope, draftId: '00000000-0000-4000-8000-000000000081',
            initialDraft: input, captureLifetime: () => account.accountLifetime, executor: createDefaultActionExecutor(),
            onOpened: result => { navigation.push(result); } });
        try {
            await controller.submit();
            const snapshot = controller.getSnapshot();
            const settlementCode = snapshot.result && 'errorCode' in snapshot.result ? snapshot.result.errorCode
                : snapshot.result && 'kind' in snapshot.result ? snapshot.result.kind : 'no_result';
            expect(homes.requestsFor('/v1/actions/projects.open'), settlementCode).toHaveLength(1);
            if (settlement === 'managed_opened') {
                expect(snapshot).toMatchObject({ uncertainInput: null, result: { kind: 'opened',
                    workspace: { kind: 'managed', ...targetManaged } } });
                expect(navigation).toEqual([snapshot.result]);
                expect(effects).toBe(1);
                return;
            }
            if (settlement === 'confirmed_opened') {
                expect(carriedConfirmation).toEqual({ actionId: 'projects.open',
                    inputDigest: computeActionInputApprovalDigestV1('projects.open', getActionSpec('projects.open').inputSchema.parse(input)),
                    requestId: openingRequestId, accountId: 'requester', serverId: 'srv_finite_requester',
                    target: { kind: 'machine', machineId: 'source' } });
                expect(snapshot).toMatchObject({ uncertainInput: null, result: { kind: 'opened' } });
                expect(navigation).toEqual([snapshot.result]);
                expect(effects).toBe(1);
                expect(foreignDisclosure).not.toHaveBeenCalled();
                return;
            }
            if (settlement === 'pre_open_refusal') {
                expect(snapshot.uncertainInput, settlementCode).toBeNull();
                expect(snapshot.result, settlementCode).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            } else {
                expect(snapshot, settlementCode).toMatchObject({ uncertainInput: input, result: { kind: 'outcomeUnknown' },
                    canCheck: settlement === 'outcome_unknown' });
                if (settlement === 'outcome_unknown') expect(controller.getSnapshot().result).toEqual({ kind: 'outcomeUnknown', operationId: 'original-open' });
            }
            controller.setDraft({ ...input, source: { kind: 'folder', path: '/edited' } });
            await controller.submit();
            expect(homes.requestsFor('/v1/actions/projects.open')).toHaveLength(settlement === 'pre_open_refusal' ? 2 : 1);
            expect(effects).toBe(settlement === 'pre_open_refusal' ? 0 : 1);
            expect(navigation).toEqual([]);
        } finally { controller.dispose(); account.dispose(); }
    });

    it('copies retained output from the toolbar through the registered Action and actual execution target', async () => {
        // System clipboard only; Copy retains the real UI, Action policy, scope check and byte decoder.
        // The computer answers after the press is over.
        const clipboard = installPressBoundClipboardBoundary();
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const { ProjectCommandOutputPane } = await import('@/components/inbox/actionOperations/ProjectCommandOutputPane');
        const operation = ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation: {
            version: 1, operationId: 'copy-output', revision: 1, actionId: 'projects.script.run', state: 'succeeded',
            scope: { accountId: 'requester', machineId: 'source' }, title: 'Check', createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported',
            domainRef: { kind: 'projectCommand', purpose: 'script', serverId, machineId: 'selected-worker',
                workspaceRefId: 'worker-copy', cwd: '/worker/repo', terminalId: 'retained-terminal' },
        } });
        if (operation.kind !== 'found') throw new Error('Expected retained operation');
        rpcResponses.set(`source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, operation);
        const terminalId = 'retained-terminal';
        const retainedStart = 4;
        const split = retainedStart + TERMINAL_STREAM_MAX_READ_BYTES;
        const retainedPrefix = 'x'.repeat(TERMINAL_STREAM_MAX_READ_BYTES - 1);
        const prefix = new TextEncoder().encode(retainedPrefix + '€').subarray(0, TERMINAL_STREAM_MAX_READ_BYTES);
        const suffix = new Uint8Array([0x82, 0xac, 0x0a]);
        const end = split + suffix.length;
        const frame = (seq: number, byteOffset: number, bytes: Uint8Array) => ({
            t: 'bytes', terminalId, seq, byteOffset, byteLength: bytes.length, encoding: 'base64', data: encodeTerminalStreamBytes(bytes),
        });
        const frames = Array.from({ length: Math.ceil(prefix.length / TERMINAL_STREAM_MAX_FRAME_DECODED_BYTES) },
            (_, seq) => {
                const offset = seq * TERMINAL_STREAM_MAX_FRAME_DECODED_BYTES;
                return frame(seq, retainedStart + offset, prefix.subarray(offset, offset + TERMINAL_STREAM_MAX_FRAME_DECODED_BYTES));
            });
        const readMethod = `selected-worker:${RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES}`;
        rpcResponses.set(readMethod, (request: SocketRpcRequestPayload) => {
            const params = TerminalStreamReadRequestSchema.parse(request.params);
            if (params.byteOffset === 0) return {
                ok: true, terminalId, frames: [{ t: 'gap', terminalId, droppedBeforeByteOffset: retainedStart,
                    nextAvailableByteOffset: retainedStart, reason: 'ring_overflow' }, ...frames],
                nextByteOffset: split, availableByteOffset: end, droppedBeforeByteOffset: retainedStart, done: false,
            };
            expect(params).toMatchObject({ byteOffset: split, maxBytes: suffix.length });
            return { ok: true, terminalId, frames: [frame(frames.length, split, suffix)],
                nextByteOffset: end, availableByteOffset: end + 1, droppedBeforeByteOffset: retainedStart, done: false };
        });
        // The retained terminal view offers Ask about a selection, which resolves its pane through the shell's pane owner.
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const screen = await renderScreen(React.createElement(AppPaneProvider, null, React.createElement(ProjectCommandOutputPane, { operation: { serverId, snapshot: operation.operation,
            observation: 'available', isUnavailableProjection: false }, title: 'Check' })));
        try {
            expect(screen.findByTestId('project-command-output.copy')).not.toBeNull();
            await clipboard.press(() => screen.pressByTestIdAsync('project-command-output.copy'));
            await vi.waitFor(() => expect(clipboard.copied[0]?.length).toBe(TERMINAL_OUTPUT_GAP_MARKER.length + retainedPrefix.length + 2));
            expect(clipboard.copied[0]).toBe(TERMINAL_OUTPUT_GAP_MARKER + retainedPrefix + '€\n');
            expect(clipboard.copied).toHaveLength(1);
            expect(calls.find(call => call.request.method === `source:${ACTION_OPERATION_RPC_METHODS_V2.get}`)?.request.params)
                .toMatchObject({ operationId: 'copy-output' });
            expect(calls.find(call => call.request.method === `selected-worker:${RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES}`)?.request.params)
                .toMatchObject({ terminalId: 'retained-terminal', byteOffset: 0 });
            expect(calls.some(call => /terminal\.(ensure|close)/.test(call.request.method))).toBe(false);
        } finally { await screen.unmount(); disposeExecutor(); vi.unstubAllGlobals(); }
    });
    it.each([true, false])('projects the named override and effective declared demand into the Script row (workspace enabled: %s)', async enabled => {
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const { ProjectScriptsBody } = await import('@/components/projects/projectSetup/ProjectScriptsBody');
        const { ProjectScriptRow } = await import('@/components/projects/projectSetup/ProjectScriptRow');
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const workspaceDemand = { bytes: 8 * 1024 ** 3, basis: { kind: 'declared' } };
        const scriptDemand = { bytes: 4 * 1024 ** 3, basis: { kind: 'declared' } };
        const inspectionMethod = getActionSpec('projects.inspect').bindings!.rpcMethod!;
        rpcResponses.set(`source:${inspectionMethod}`, ProjectDefinitionInspectOutputSchema.parse({
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(JSON.stringify({
                version: 1, workspace: { memoryDemand: workspaceDemand }, scripts: {
                    check: { execution: 'portable', memoryDemand: scriptDemand, source: { kind: 'command', command: 'echo checked' } },
                },
            })) },
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
        }));
        homes.answer(requesterHomeId, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { enabled, destination: { kind: 'machine', machineId: 'selected-worker' }, unavailable: 'ask',
                allowAdHoc: false, scriptOverrides: { check: enabled ? 'primary' : 'workers' }, services: {} } },
        } });
        const inspection = await createProjectManifestActionClient({ workspace, expectedAccountId: 'requester' }).inspect();
        expect(inspection.definition.document).toMatchObject({ status: 'valid', manifest: {
            workspace: { memoryDemand: workspaceDemand }, scripts: { check: { memoryDemand: scriptDemand } },
        } });
        const screen = await renderScreen(React.createElement(ProjectScriptsBody, { workspace, presentation: 'rail', testID: 'scripts' }));
        try {
            await vi.waitFor(() => expect(screen.findAllByType(ProjectScriptRow)[0]?.props.defaultChoice).toEqual(enabled
                ? { kind: 'primary' } : { kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' } }));
            await vi.waitFor(() => expect(screen.findAllByType(ProjectScriptRow)[0]?.props.memoryDemand).toEqual(workspaceDemand));
            if (!enabled) {
                rpcResponses.set('selected-worker:projects.worker.status', { eligible: false, candidate: null, explanation: 'memory_insufficient',
                    observedMemory: { totalBytes: 4 * 1024 ** 3, availableBytes: 1024 ** 3 },
                    load: { kind: 'known', running: 1, queued: 0, accepting: true, runAtMost: 1 } });
                await screen.pressByTestIdAsync('scripts.script:check.run');
                await vi.waitFor(() => expect(screen.findAllByType(ProjectScriptRow)[0]?.props.workerRefusal)
                    .toMatchObject({ reason: 'memory_insufficient' }));
                expect(workerStatusReads.at(-1)).toMatchObject({ machineId: 'selected-worker', input: { memoryDemand: workspaceDemand } });
                expect(ownFiniteRelayRequests('projects.script.run')).toEqual([]);
            }
        } finally { await act(async () => screen.unmount()); disposeExecutor(); }
    });

    it('shows Overview Script status without admitting a Run or opening a worker picker', async () => {
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const { ProjectScriptsBody } = await import('@/components/projects/projectSetup/ProjectScriptsBody');
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        answerExplicitScriptWorkerPlacement();
        const screen = await renderScreen(React.createElement(ProjectScriptsBody, { workspace, presentation: 'widget', testID: 'scripts' }));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('scripts.script:check')).not.toBeNull());
            expect(screen.findByTestId('scripts.script:check.run')).toBeNull();
            expect(screen.findByTestId('scripts.script:check.run.target')).toBeNull();
            expect(ownFiniteRelayRequests('projects.script.run')).toEqual([]);
            expect(workerStatusReads).toEqual([]);
        } finally { await screen.unmount(); disposeExecutor(); }
    });

    it.each(['page', 'rail'] as const)('retains the picked worker through an unchanged inspection refresh before %s Run', async presentation => withPopoverWebGlobals(async () => {
        const { reportPopoverContentLayout } = await import('@/dev/testkit/harness/popoverHarness');
        const { ProjectScriptsBody, ProjectScriptsContent } = await import('@/components/projects/projectSetup/ProjectScriptsBody');
        const { WorkerDestinationPicker } = await import('@/components/projects/workers/WorkerDestinationPicker');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        answerExplicitScriptWorkerPlacement();
        const previousInventory = storage.getState().machineListByServerId;
        const previousInventoryStatus = storage.getState().machineListStatusByServerId;
        const worker = createMachineFixture({ id: 'selected-worker', activeAt: Date.now() });
        storage.setState({ machineListByServerId: { ...previousInventory, [serverId]: [worker] },
            machineListStatusByServerId: { ...previousInventoryStatus, [serverId]: 'idle' } });
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.script.run': ['ui'] } },
        } } } });
        response = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'exact-current-effect' };
        const exact = { kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' } } as const;
        publishMachineActivityForTest([worker]);
        const screen = await renderScreen(React.createElement(ProjectScriptsBody, { workspace, presentation, testID: 'scripts' }), {
            // Native/browser layout is absent in Test Renderer; the picker and activation remain real.
            createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 20, top: 20, width: 300, height: 30 }) }),
        });
        try {
            await vi.waitFor(() => expect(screen.findByTestId('scripts.script:check.run.target')).not.toBeNull());
            await screen.pressByTestIdAsync('scripts.script:check.run.target');
            await act(async () => { reportPopoverContentLayout(screen, { width: 400, height: 500 }); });
            const workerOption = 'scripts.script:check.run.target.list-option:selected-worker';
            await vi.waitFor(() => expect(screen.findByTestId(workerOption)?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync(workerOption);
            expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.selected).toEqual(exact);
            expect(ownFiniteRelayRequests('projects.script.run')).toEqual([]);
            await act(async () => { screen.findAllByType(ProjectScriptsContent)[0]?.props.onRetry(); });
            expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.selected).toEqual(exact);
            const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
            await act(async () => { await upsertServerProfile({ name: 'Refreshed requester', serverUrl }); });
            await vi.waitFor(() => expect(screen.findByTestId('scripts.script:check.run.target')).not.toBeNull());
            await screen.pressByTestIdAsync('scripts.script:check.run.target');
            expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.selected).toEqual(exact);
            await act(async () => { screen.findAllByType(WorkerDestinationPicker)[0]?.props.onRequestClose(); });
            await screen.pressByTestIdAsync('scripts.script:check.run');
            await vi.waitFor(() => expect(ownFiniteRelayRequests('projects.script.run')).toHaveLength(1));
            expect(ownFiniteRelayRequests('projects.script.run')[0]?.input).toMatchObject({
                target: { kind: 'machine', machineId: 'selected-worker' },
                input: { workspace, selection: { kind: 'named', name: 'check' }, choice: exact },
            });
        } finally { await screen.unmount(); disposeExecutor();
            storage.setState({ machineListByServerId: previousInventory, machineListStatusByServerId: previousInventoryStatus }); }
    }));

    it('retains an Ask-each-time Run intent, cancels without dispatch, and resumes with a chosen exact Machine', async () => withPopoverWebGlobals(async () => {
        const { useProjectScriptsController } = await import('@/components/projects/projectSetup/useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { ProjectScriptsBody } = await import('@/components/projects/projectSetup/ProjectScriptsBody');
        const { WorkerDestinationPicker } = await import('@/components/projects/workers/WorkerDestinationPicker');
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        answerExplicitScriptWorkerPlacement();
        const inspectionMethod = getActionSpec('projects.inspect').bindings!.rpcMethod!;
        rpcResponses.set(`source:${inspectionMethod}`, ProjectDefinitionInspectOutputSchema.parse({
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(JSON.stringify({
                version: 1, scripts: { check: { execution: 'portable', source: { kind: 'command', command: 'echo checked' } } },
            })) }, detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
        }));
        homes.answer(requesterHomeId, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { enabled: true, destination: { kind: 'pool', poolId: '10000000-0000-4000-8000-000000000001', selection: 'ask' },
                unavailable: 'ask', allowAdHoc: false, scriptOverrides: {}, services: {} } },
        } });
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.script.run': ['ui'] } },
        } } } });
        const requestedHomes = [serverId];
        const hook = await renderHook(() => useProjectScriptsController(workspace, () => {},
            useServerCredentialAccountScopeBindings(requestedHomes).get(serverId) ?? null));
        try {
            await act(async () => { await hook.getCurrent().run('check', { kind: 'named', name: 'check' }); });
            expect(hook.getCurrent().choiceRequired).toMatchObject({ key: 'check', selection: { kind: 'named', name: 'check' } });
            expect(hook.getCurrent().failure).toBeNull();
            expect(ownFiniteRelayRequests('projects.script.run')).toEqual([]);
            await act(async () => { hook.getCurrent().dismissChoice(); });
            expect(ownFiniteRelayRequests('projects.script.run')).toEqual([]);
            await act(async () => { await hook.getCurrent().run('check', { kind: 'named', name: 'check' }); });
            response = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'exact-current-effect' };
            const exact = { kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' } } as const;
            await act(async () => { await hook.getCurrent().chooseForRun(exact); });
            expect(hook.getCurrent().failure, JSON.stringify(hook.getCurrent().failure)).toBeNull();
            expect(ownFiniteRelayRequests('projects.script.run')).toEqual([expect.objectContaining({ input: expect.objectContaining({
                target: { kind: 'machine', machineId: 'selected-worker' }, input: { workspace, selection: { kind: 'named', name: 'check' }, choice: exact },
            }) })]);
            expect(hook.getCurrent().choiceRequired).toBeNull();
        } finally { await hook.unmount(); }
        const screen = await renderScreen(React.createElement(ProjectScriptsBody, { workspace, presentation: 'rail', testID: 'scripts' }));
        try {
            await vi.waitFor(() => expect(screen.findAllByTestId('scripts.script:check.run').length).toBeGreaterThan(0));
            await screen.pressByTestIdAsync('scripts.script:check.run');
            await vi.waitFor(() => expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.open).toBe(true));
            expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.exactTargetOnly).toBe(true);
            expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.poolSelection).toBe('ask');
            const before = ownFiniteRelayRequests('projects.script.run').length;
            await act(async () => { screen.findAllByType(WorkerDestinationPicker)[0]?.props.onRequestClose(); });
            expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.open).toBe(false);
            expect(ownFiniteRelayRequests('projects.script.run')).toHaveLength(before);
            await screen.pressByTestIdAsync('scripts.script:check.run');
            await vi.waitFor(() => expect(screen.findAllByType(WorkerDestinationPicker)[0]?.props.open).toBe(true));
            const exact = { kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' } } as const;
            await act(async () => { screen.findAllByType(WorkerDestinationPicker)[0]?.props.onChoose(exact); });
            await vi.waitFor(() => expect(ownFiniteRelayRequests('projects.script.run')).toHaveLength(before + 1));
            expect(ownFiniteRelayRequests('projects.script.run').at(-1)?.input).toMatchObject({
                target: { kind: 'machine', machineId: 'selected-worker' },
                input: { workspace, selection: { kind: 'named', name: 'check' }, choice: exact },
            });
        } finally { await act(async () => screen.unmount()); disposeExecutor(); }
    }));

    it('asks for the required setup approval in place when Run is pressed before any review and releases a declined answer', async () => {
        await homes.requireUiApproval(requesterHomeId, 'projects.prepare');
        const { useProjectScriptsController } = await import('@/components/projects/projectSetup/useProjectScriptsController');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const requestedHomes = [serverId];
        const controller = await renderHook(() => useProjectScriptsController(workspace, () => {},
            useServerCredentialAccountScopeBindings(requestedHomes).get(serverId) ?? null));
        let deciding: Promise<unknown> | undefined;
        let settled = false;
        try {
            await vi.waitFor(() => expect(controller.getCurrent().ready).toBe(true));
            const question = holdNativeConfirmation();
            act(() => { deciding = controller.getCurrent().prepare().then(result => {
                settled = true;
                return result;
            }); });
            await vi.waitFor(() => expect(question.presented).toHaveLength(1));
            expect(settled).toBe(false);
            expect(controller.getCurrent().pendingKeys).not.toEqual({});
            // The person answers where they pressed: no stored request and no trip to the Inbox.
            expect(controller.getCurrent().approvalId).toBeNull();
            expect(homes.artifacts(requesterHomeId).list()).toEqual([]);
            expect(router.push).not.toHaveBeenCalled();
            expect(ownFiniteRelayRequests('projects.prepare')).toEqual([]);
            question.settle(false);
            await vi.waitFor(() => expect(settled).toBe(true));
            await act(async () => { await deciding; });
            expect(controller.getCurrent().pendingKeys).toEqual({});
            expect(controller.getCurrent().failure).toMatchObject({ code: 'approval_canceled' });
            expect(ownFiniteRelayRequests('projects.prepare')).toEqual([]);
        } finally { await controller.unmount(); disposeExecutor(); }
    });

    it.each((['projects.prepare', 'projects.script.run', 'projects.compute.exec', 'action.operations.cancel'] as const).flatMap(actionId =>
        (actionId === 'projects.script.run' || actionId === 'projects.compute.exec' ? ['source', 'selected-worker'] : ['source'])
            .map(machineId => ({ actionId, machineId }))))('routes unsigned UI $actionId approval to $machineId with the captured Home', async ({ actionId, machineId }) => {
        // An ordinary press asks in place; a proposal that waits in the Inbox is made explicitly.
        const { createUiApprovalRequest, decideApprovalAsInbox } = await import('@/dev/testkit/harness/approvalInbox');
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        await homes.requireUiApproval(requesterHomeId, actionId);
        const account = await captureLazyActionAccountContext(serverId);
        // A fresh root arriving at Home applies the real policy again. Local
        // replay must not send that second root for an already approved effect.
        homes.answer(requesterHomeId, '/v1/actions/projects.prepare', { select: async body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!('input' in request.envelope)) throw new Error('Expected inline finite Action input');
            const execution = await createDefaultActionExecutor().execute('projects.prepare', request.envelope.input,
                { surface: 'ui', serverId, actionRequestId: request.envelope.requestId });
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.prepare', requestId: request.envelope.requestId, execution }) };
        } });
        // HTTP is the real Machine boundary. Installed native completion is
        // exercised by executeExternalAction.filesystemApprovals.test.ts.
        homes.answer(requesterHomeId, '/v1/actions/approval.request.decide', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide', requestId: envelope.requestId,
                execution: { ok: false, effectAttempted: false, errorCode: 'fixture_machine_refusal', error: 'fixture_machine_refusal' } }) };
        } });
        try {
            const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
            if (machineId === 'selected-worker') answerExplicitScriptWorkerPlacement();
            const choice = machineId === 'source' ? { kind: 'primary' as const }
                : { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId } };
            const input = actionId === 'projects.prepare' ? { workspace,
                phase: 'setup', expectedEffectDigest: 'reviewed-setup-effect', consentScope: 'thisTime' }
                : actionId === 'projects.script.run' ? { workspace, selection: { kind: 'named', name: 'check' }, choice }
                : actionId === 'projects.compute.exec' ? { workspace, executable: 'echo', argv: ['checked'], cwd: '.', choice }
                : { serverId, machineId: 'source', operationId: 'held-script' };
            const artifactId = await createUiApprovalRequest({ serverId, actionId, actionInput: input, actionRequestId: `proposed-${actionId}`,
                externalActionTarget: { kind: 'machine', machineId } });
            const artifact = await account.fetchArtifact(artifactId);
            if (typeof artifact?.body !== 'string') throw new Error('Expected inline approval Artifact body');
            const proposal = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
            const prepareAdmissions = ownFiniteRelayRequests('projects.prepare').length;
            expect(await decideApprovalAsInbox(serverId, artifactId, 'approve'))
                .toMatchObject({ ok: false, effectAttempted: false, errorCode: 'fixture_machine_refusal' });
            expect(proposal.actionArgs).toEqual(input);
            expect(proposal.executionOriginV1).toMatchObject({ serverIdentityId: account.serverIdentityId, machineId });
            const requests = homes.requestsFor('/v1/actions/approval.request.decide');
            expect(requests).toHaveLength(1);
            expect(requests[0].serverUrl).toBe(serverUrl);
            expect(ExternalActionRequestEnvelopeV1Schema.parse(requests[0].input)).toMatchObject({ target: { kind: 'machine', machineId },
                input: { artifactId, serverIdentityId: account.serverIdentityId, originServerId: proposal.executionOriginV1.serverId } });
            expect(getActionSpec('approval.request.decide').inputSchema.safeParse(ExternalActionRequestEnvelopeV1Schema.parse(requests[0].input).input).success).toBe(true);
            expect(ownFiniteRelayRequests('projects.prepare')).toHaveLength(prepareAdmissions);
        } finally { account.dispose(); }
    });

    it('refuses an approved Stop when current Home discovery no longer binds its exact Machine', async () => {
        await homes.requireUiApproval(requesterHomeId, 'action.operations.cancel');
        const { createUiApprovalRequest, decideApprovalAsInbox } = await import('@/dev/testkit/harness/approvalInbox');
        const artifactId = await createUiApprovalRequest({ serverId, actionId: 'action.operations.cancel',
            actionInput: { serverId, machineId: 'source', operationId: 'held-script' }, actionRequestId: 'proposed-stop',
            externalActionTarget: { kind: 'machine', machineId: 'source' } });
        // Mis-bound current Machine discovery is a Home boundary condition;
        // no internal approval or replay collaborator is replaced.
        homes.answer(requesterHomeId, '/v1/machines', { body: [] });
        // The exact Machine read is the same Home discovery (a532f4a1e0), so it no longer binds the Machine either.
        homes.answer(requesterHomeId, 'GET /v1/machines/source', { body: { machine: null } });
        expect(await decideApprovalAsInbox(serverId, artifactId, 'approve'))
            .toMatchObject({ ok: false, effectAttempted: false, errorCode: 'access_denied' });
        // Nobody received the decision, so the question stays open for another try.
        const retained = JSON.parse(homes.artifacts(requesterHomeId).readPlainBody(artifactId) ?? 'null');
        expect(retained).toMatchObject({ status: 'open' });
        expect(retained.execution).toBeUndefined();
        expect(homes.requestsFor('/v1/actions/approval.request.decide')).toEqual([]);
        expect(calls).toEqual([]);
    });

    it.each([
        { actionId: 'projects.prepare', managedWake: false, guestOwned: false },
        { actionId: 'projects.inspect', managedWake: false, guestOwned: false },
        { actionId: 'projects.manifest.update', managedWake: false, guestOwned: false },
        { actionId: 'projects.open', managedWake: false, guestOwned: false },
        { actionId: 'machines.terminal.open', managedWake: false, guestOwned: false },
        { actionId: 'machines.terminal.restart', managedWake: false, guestOwned: false },
        { actionId: 'projects.prepare', managedWake: true, guestOwned: false },
        { actionId: 'projects.prepare', managedWake: true, guestOwned: true },
        { actionId: 'projects.prepare', managedWake: true, guestOwned: true, controllerChanged: true },
    ] as const)('uses the same private public Action root for $actionId (controller wake: $managedWake, own guest: $guestOwned, controller replaced after admission: $controllerChanged) without fabricating a Session', async scenario => {
        const { actionId, managedWake, guestOwned } = scenario;
        const controllerChanged = 'controllerChanged' in scenario && scenario.controllerChanged;
        const homeId = 'srv_foreign_project_requester';
        const homeUrl = 'https://foreign-project-requester.test';
        const exactHome = await homes.addHome({ name: 'Bob requester', serverUrl: homeUrl, serverIdentityId: homeId,
            accountId: 'bob', currentAccount: true, active: false });
        const { resolveServerProfileScopeIdForIdentifier, areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
        const capturedServerId = resolveServerProfileScopeIdForIdentifier(exactHome);
        const token = createAccountTokenForTests('bob', { currentAccount: true });
        // The captured Account explicitly waives its local UI effect prompt.
        // This makes the real delivery port reachable; installed native policy
        // remains independent and still returns its original Ask receipt below.
        homes.answer(exactHome, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { [actionId]: ['ui'] } },
        } } } });
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const machineId = 'alice-project-machine';
        const machine = { ...createPlainMachineRowFixture({ id: machineId, accountId: guestOwned ? 'bob' : 'alice' }), kind: 'persistent', active: true, installationId: 'alice-project-installation',
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), revokedAt: null, replacedByMachineId: null,
            dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian: guestOwned ? { accountId: 'bob', displayName: 'Bob' } : { accountId: 'alice', displayName: 'Alice' },
                role: guestOwned ? 'manage' : 'use', resourceMode: 'plain', accessState: 'ready' } };
        const controllerInstallation = installationKeyPairFixture(new Uint8Array(32).fill(5));
        const controller = { ...machine, id: 'carol-project-controller', installationId: 'carol-controller-installation',
            installationMlDsa65PublicKey: encodeBase64(controllerInstallation.publicKey, 'base64url'),
            access: { custodian: { accountId: 'carol', displayName: 'Carol' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
        homes.answer(exactHome, `/v1/machines/${machineId}`, { body: { machine } });
        // The controller is replaced once Home has minted the authorization naming it, so every later
        // discovery read (the census or the exact read by id, a532f4a1e0) sees the replacement. Home's one
        // admission names the controller; the App sends to that one and does not decide it again (1535ed8a3b1).
        const replacementInstallation = installationKeyPairFixture(new Uint8Array(32).fill(6));
        const currentController = () => controllerChanged && mintedEnvelope !== undefined
            ? { ...controller, installationId: 'replacement-controller-installation',
                installationMlDsa65PublicKey: encodeBase64(replacementInstallation.publicKey, 'base64url') } : controller;
        homes.answer(exactHome, '/v1/machines', { select: () => ({ body: managedWake ? [machine, currentController()] : [machine] }) });
        if (managedWake) homes.answer(exactHome, `/v1/machines/${controller.id}`, { select: () => ({ body: { machine: currentController() } }) });
        foreignDisclosure.mockResolvedValue(false);
        homes.answer(exactHome, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const workspace = { serverId: capturedServerId, workspaceId: 'alice-workspace', machineId, rootPath: '/repo' };
        const input = actionId === 'projects.prepare' ? { workspace, phase: 'setup' }
            : actionId === 'projects.inspect' ? { workspace }
            : actionId === 'projects.manifest.update' ? { workspace, expectedBasis: { kind: 'absent' }, bytes: '{"version":1}' }
            : actionId === 'projects.open' ? { serverId: capturedServerId, machineId,
                source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } }
            : { serverId: capturedServerId, machineId, workspace, terminalKey: 'bob-project-shell', cwd: '/repo' };
        const requestId = `foreign-original-${actionId}`;
        const wakeTarget = { homeId, managedId: 'alice-managed-project', enrolledMachineId: machineId,
            expectedIntentRevision: 0, controller: { machineId: controller.id, installationId: controller.installationId },
            origin: { kind: 'finite-command', actionRequestId: requestId }, reason: 'admitted-work' } as const;
        const approval = { kind: 'approval_request_created', artifactId: 'bob-installed-ask', actionId };
        let mintedEnvelope: unknown;
        let forwarded = 0;
        homes.answer(exactHome, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(foreignDisclosure).not.toHaveBeenCalled();
            expect(request.machineId).toBe(machineId);
            expect(request.envelope).toMatchObject({ requestId, input, target: { kind: 'machine', machineId } });
            mintedEnvelope = request.envelope;
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-project-root',
                ...(managedWake ? { managedFiniteWake: { target: wakeTarget, requesterCredentialDisclosure: controller.access.custodian,
                    accessClass: 'full',
                    ...installationKeysAnswerFixture(controllerInstallation, controller.installationId) } } : {}),
                installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                machineId, installationId: machine.installationId, custodianAccountId: machine.access.custodian.accountId, accountEncryptionMode: 'plain',
                actionId, requestId, target: request.envelope.target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
            } }) };
        } });
        homes.answer(exactHome, `/v1/actions/${actionId}`, { select: body => {
            forwarded += 1;
            // A direct own envelope must not silently bypass Home's managed-controller hint.
            expect(mintedEnvelope).toBeDefined();
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(request.envelope).toEqual(mintedEnvelope);
            expect(JSON.stringify(request)).not.toContain(token);
            expect(JSON.stringify(request)).not.toContain('sessionId');
            expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId, installationId: machine.installationId,
                serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey) })).toEqual(guestOwned ? null
                : { token: createOtherComputerSignInTokenForTests('bob', machineId) });
            if (managedWake) {
                expect(foreignDisclosure).not.toHaveBeenCalled();
                expect(request.executionAuthorization).toMatchObject({ token: 'home-signed-project-root',
                    binding: { machineId, installationId: machine.installationId, requestId,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
                    managedFiniteWake: { target: wakeTarget,
                        requesterAccountContext: { kind: 'installation_sealed_v1', installationId: controller.installationId } } });
                expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'managed_finite_wake', target: wakeTarget }, machineId: controller.id,
                    installationId: controller.installationId, serverIdentityId: homeId,
                    installationXWing: installationXWingFixture(controllerInstallation.secretKey) }))
                    .toEqual({ token: createOtherComputerSignInTokenForTests('bob', controller.id) });
                expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'managed_finite_wake', target: wakeTarget }, machineId: controller.id,
                    installationId: controller.installationId, serverIdentityId: homeId,
                    installationXWing: installationXWingFixture(installation.secretKey) })).toBeNull();
                expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'managed_finite_wake', target: wakeTarget }, machineId: controller.id,
                    installationId: controller.installationId, serverIdentityId: homeId,
                    installationXWing: installationXWingFixture(replacementInstallation.secretKey) })).toBeNull();
            }
            return { body: { v: 1, actionId, requestId, execution: { ok: true, result: approval } } };
        } });
        response = actionId === 'projects.prepare' ? ProjectCommandActionOutputV1Schema.parse({ operation: { version: 1, operationId: 'unsealed-bypass', actionId,
            requestId, scope: { accountId: 'bob', machineId }, state: 'accepted', revision: 1, createdAt: 1,
            title: 'Prepare', cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'setup',
                serverId: capturedServerId, machineId, workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath } } })
            : actionId === 'projects.inspect' ? ProjectDefinitionInspectOutputSchema.parse({
                definition: { basis: { kind: 'absent' }, document: null },
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
            }) : actionId === 'projects.manifest.update' ? { status: 'refused', code: 'write_failed' }
            : actionId === 'projects.open' ? { kind: 'opened', workspace, directory: '/repo', setup: 'notRequired' }
            : { ok: true, terminalId: 'unsealed-bypass', reused: false };
        const result = await createDefaultActionExecutor().execute(actionId, input, { serverId: capturedServerId,
            expectedAccountId: 'bob', surface: 'ui', authority: 'present_user', actionRequestId: requestId });
        expect(forwarded).toBe(1);
        expect(foreignDisclosure).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
        const privateRequests = homes.requests.filter(request => request.path.startsWith(`/v1/actions/${actionId}`));
        expect(privateRequests).toHaveLength(2);
        for (const request of privateRequests) {
            expect(request.serverUrl).toBe(homeUrl);
            expect(areServerProfileIdentifiersEquivalent(request.serverId, capturedServerId)).toBe(true);
            expect(request.token).toBe(token);
        }
        // Prove the real boxed front door was reached before judging receipt projection.
        expect(result).toEqual({ ok: true, result: approval });
    });

    it.each([
        { consentScope: 'thisTime', outcome: 'retains typed review without a grant' },
        { consentScope: 'untilChanged', outcome: 'remembers the human decision before admitted preparation' },
    ] as const)('$consentScope through the real U1 controller: $outcome', async ({ consentScope }) => {
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        const { storage } = await import('@/sync/domains/state/storage');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { useProjectScriptsController } = await import('@/components/projects/projectSetup/useProjectScriptsController');
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const previousOperations = actionOperationStore.getSnapshot().operationsByKey;
        const previousProjectRows = storage.getState().projectAccountRows;
        const previousPinnedWorkspaceRefs = storage.getState().pinnedWorkspaceRefIds;
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const reviewedEffectDigest = 'reviewed-setup-effect';
        // A real Account-owned ActionsSettings waiver admits the Action only.
        // The Action wire scope never grants trust. The mounted UntilChanged
        // human decision deliberately uses its separate approving-Account port.
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.prepare': ['ui'] } },
        } } } });
        const setupReview = ProjectSetupConsentFailureDetailsV1Schema.parse({
            kind: 'pendingApproval', code: 'project_setup_consent_required',
            ...createProjectSetupReviewFixture(['setup'], reviewedEffectDigest), consentScope,
        });
        response = { ok: false, errorCode: 'project_setup_consent_required', error: 'project_setup_consent_required', details: setupReview };
        const project = { serverId, projectId: 'accepted-project' };
        if (consentScope === 'untilChanged') {
            const scope = { serverId, accountId: 'requester' };
            storage.getState().activateProjectAccountRowsScope(scope);
            storage.getState().applyProjectAccountRowsForScope(scope, createProjectAccountRowsFixture(scope, { workspaceRefs: [{
                id: workspace.workspaceId, serverId, machineId: workspace.machineId, rootPath: workspace.rootPath,
                projectKey: project.projectId, createdAtMs: 1,
            }] }));
            const held = ProjectCommandActionOutputV1Schema.parse({ operation: {
                version: 1, operationId: 'remembered-setup', actionId: 'projects.prepare',
                scope: { accountId: 'requester', machineId: 'source' }, state: 'accepted', revision: 1, createdAt: 1,
                title: 'Prepare', cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'setup',
                    serverId, machineId: 'source', workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath, sourceWorkspace: workspace },
                setupReview,
            } }).operation;
            let issued = held;
            const operationReadMethod = `source:${ACTION_OPERATION_RPC_METHODS_V2.get}`;
            homes.answer(requesterHomeId, '/v1/actions/projects.prepare', { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                issued = { ...held, requestId: request.envelope.requestId };
                rpcResponses.set(operationReadMethod, ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation: issued }));
                return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.prepare',
                    requestId: request.envelope.requestId, execution: { ok: true, result: { operation: issued } },
                }) };
            } });
            homes.answer(requesterHomeId, `${PROJECT_TRUST_ROUTE_V1}/read`, { body: { status: 'absent' } });
            homes.answer(requesterHomeId, `${PROJECT_TRUST_ROUTE_V1}/mutate`, { select: body => {
                expect(ProjectTrustMutationRequestV1Schema.parse(body)).toEqual({ project, expectedRevision: 'absent',
                    content: { t: 'plain', v: { project, reviewedEffectDigest, approvedAtMs: expect.any(Number) } },
                });
                const { setupReview: _review, ...resumed } = issued;
                rpcResponses.set(operationReadMethod, ActionOperationGetV1ResponseSchema.parse({ kind: 'found',
                    operation: { ...resumed, revision: 2 },
                }));
                return { body: { status: 'updated', revision: 1, cursor: 1 } };
            } });
        }
        const onChanged = vi.fn();
        const requestedHomes = [serverId];
        const controller = await renderHook(() => {
            const binding = useServerCredentialAccountScopeBindings(requestedHomes).get(serverId) ?? null;
            return useProjectScriptsController(workspace, onChanged, binding);
        });
        try {
            await vi.waitFor(() => expect(controller.getCurrent().ready).toBe(true));
            if (consentScope === 'untilChanged') {
                await act(async () => { await controller.getCurrent().prepare(); });
                await vi.waitFor(() => expect(controller.getCurrent().consent?.operation?.snapshot)
                    .toMatchObject({ operationId: 'remembered-setup', setupReview: { reviewedEffectDigest } }));
                onChanged.mockClear();
            }
            // The mounted operation follows its owner separately from the
            // foreground consent decision tested here.
            const callsBeforeDecision = calls.length;
            await act(async () => {
                await controller.getCurrent().prepare(reviewedEffectDigest, consentScope);
            });
            expect.soft(ownFiniteRelayRequests('projects.prepare', consentScope === 'thisTime')).toEqual([expect.objectContaining({ serverUrl, token: requesterToken,
                input: expect.objectContaining({ target: { kind: 'machine', machineId: 'source' }, input: { workspace, phase: 'setup',
                    ...(consentScope === 'thisTime' ? { expectedEffectDigest: reviewedEffectDigest, consentScope } : {}) },
            }) })]);
            if (consentScope === 'thisTime') expect(calls).toEqual([]);
            expect(controller.getCurrent().failure, JSON.stringify(controller.getCurrent().failure)).toBeNull();
            expect(controller.getCurrent().pendingKeys).toEqual({});
            if (consentScope === 'thisTime') {
                expect.soft(controller.getCurrent().consent).toMatchObject({ code: 'project_setup_consent_required', reviewedEffectDigest, consentScope });
                expect(onChanged).not.toHaveBeenCalled();
                expect(actionOperationStore.getSnapshot().operationsByKey).toBe(previousOperations);
                expect(homes.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`)).toEqual([]);
            } else {
                expect(controller.getCurrent().consent).toBeNull();
                expect(onChanged).toHaveBeenCalledOnce();
                expect([...actionOperationStore.getSnapshot().operationsByKey.values()]).toContainEqual({ serverId,
                    snapshot: expect.objectContaining({ operationId: 'remembered-setup', state: 'accepted', revision: 2,
                        requestId: ownFiniteRelayRequests('projects.prepare')[0]?.input.requestId,
                        scope: { accountId: 'requester', machineId: 'source' } }),
                });
                expect(controller.getCurrent().setupOperation?.snapshot.setupReview).toBeUndefined();
                // Resolve the retained invocation once, then refresh its executable review
                // before remembering Trust and observe that same invocation after the write.
                expect(calls.slice(callsBeforeDecision)).toEqual([expect.objectContaining({ token: requesterToken, request: expect.objectContaining({
                    method: `source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, params: { operationId: 'remembered-setup' },
                }) }), expect.objectContaining({ token: requesterToken, request: expect.objectContaining({
                    method: `source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, params: { operationId: 'remembered-setup', refreshSetupReview: true },
                }) }), expect.objectContaining({ token: requesterToken, request: expect.objectContaining({
                    method: `source:${ACTION_OPERATION_RPC_METHODS_V2.get}`, params: { operationId: 'remembered-setup', refreshSetupReview: true },
                }) })]);
                const mutations = homes.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`);
                expect(mutations).toEqual([expect.objectContaining({ serverUrl, token: requesterToken })]);
                const trustReads = homes.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/read`);
                const expectedTrustRead = expect.objectContaining({ serverUrl, token: requesterToken, input: { project } });
                expect(trustReads).toEqual([expectedTrustRead, expectedTrustRead]);
                const admitted = homes.requests.indexOf(homes.requestsFor('/v1/actions/projects.prepare')[0]!);
                // Offer saved consent at admission, then read the current row basis before updating it.
                expect(homes.requests.indexOf(trustReads[0]!)).toBeLessThan(admitted);
                expect(homes.requests.indexOf(trustReads[1]!)).toBeGreaterThan(admitted);
                expect(homes.requests.indexOf(trustReads[1]!)).toBeLessThan(homes.requests.indexOf(mutations[0]!));
            }
        } finally {
            await controller.unmount();
            disposeExecutor();
            storage.setState({ projectAccountRows: previousProjectRows, pinnedWorkspaceRefIds: previousPinnedWorkspaceRefs });
            if (consentScope === 'untilChanged') actionOperationStore.reset();
        }
    });

    it.each([false, true])('retains the accepted receipt and original request identity at the input Home, including cancellation after ACK: %s', async cancelAfterAck => {
        // This case owns delivery/ACK custody, not confirmation routing. AP1's
        // default Ask remains exercised by the required-review controller case.
        homes.answer(requesterHomeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.prepare': ['ui'] } },
        } } } });
        const controller = new AbortController();
        const input = { workspace: { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' }, phase: 'setup' };
        response = ProjectCommandActionOutputV1Schema.parse({ operation: {
            version: 1, operationId: 'accepted-prepare', actionId: 'projects.prepare', requestId: 'original-prepare',
            scope: { accountId: 'requester', machineId: 'source' }, state: 'accepted', revision: 1, createdAt: 1,
            title: 'Prepare', progress: { kind: 'indeterminate' }, cancellation: 'supported',
            domainRef: { kind: 'projectCommand', purpose: 'setup', serverId, machineId: 'source', workspaceRefId: 'source-workspace', cwd: '/repo' },
        } });
        if (cancelAfterAck) consumeAcknowledgement = () => controller.abort();
        const result = await createDefaultActionExecutor().execute('projects.prepare', input, {
            surface: 'ui', authority: 'present_user', actionRequestId: 'original-prepare',
            signal: controller.signal,
            presentUserConfirmation: { actionId: 'projects.prepare' },
        });
        expect(result, JSON.stringify(result)).toEqual({ ok: true, result: response });
        expect(ownFiniteRelayRequests('projects.prepare')).toEqual([expect.objectContaining({ serverUrl, token: requesterToken,
            input: { v: 1, target: { kind: 'machine', machineId: 'source' }, input, requestId: 'original-prepare' },
        })]);
        expect(calls).toEqual([]);
        expect(controller.signal.aborted).toBe(cancelAfterAck);
    });

    it('delivers a registered client-local Home alias as the captured canonical Home without changing Source checkout identity', async () => {
        const alias = await homes.addHome({ name: 'Portable requester', serverUrl: 'https://finite-portable-requester.test',
            serverIdentityId: 'srv_finite_portable_requester', accountId: 'portable-requester', currentAccount: true, active: false });
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const canonicalHome = resolveServerProfileScopeIdForIdentifier(alias);
        expect(canonicalHome).not.toBe(alias);
        homes.answer(alias, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.prepare': ['ui'] } },
        } } } });
        homes.answer(alias, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        answerOwnMachineActions(alias, 'portable-requester', canonicalHome);
        const workspace = { serverId: alias, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        response = ProjectCommandActionOutputV1Schema.parse({ operation: {
            version: 1, operationId: 'portable-prepare', actionId: 'projects.prepare', requestId: 'portable-request',
            scope: { accountId: 'portable-requester', machineId: 'source' }, state: 'accepted', revision: 1, createdAt: 1,
            title: 'Prepare', cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'setup',
                serverId: canonicalHome, machineId: 'source', workspaceRefId: 'source-workspace', cwd: '/repo',
                sourceWorkspace: { ...workspace, serverId: canonicalHome } },
        } });
        const result = await createDefaultActionExecutor().execute('projects.prepare', { workspace, phase: 'setup' }, {
            serverId: alias, expectedAccountId: 'portable-requester', surface: 'ui', authority: 'present_user',
            actionRequestId: 'portable-request', presentUserConfirmation: { actionId: 'projects.prepare' },
        });
        expect(result, JSON.stringify(result)).toEqual({ ok: true, result: response });
        expect(ownFiniteRelayRequests('projects.prepare')).toEqual([expect.objectContaining({ serverUrl: 'https://finite-portable-requester.test',
            token: createAccountTokenForTests('portable-requester', { currentAccount: true }),
            input: { v: 1, target: { kind: 'machine', machineId: 'source' }, requestId: 'portable-request',
                input: { workspace: { ...workspace, serverId: canonicalHome }, phase: 'setup' } } })]);
        expect(calls).toEqual([]);
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { useProjectScriptsController } = await import('@/components/projects/projectSetup/useProjectScriptsController');
        const { useProjectScriptRun } = await import('@/components/projects/projectSetup/projectScriptRuns');
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        const { actionOperationAddressKey } = await import('@/sync/domains/actionOperations/qualifiedActionOperation');
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const capturedHomes = [canonicalHome];
        const selection = { kind: 'named' as const, name: 'build' };
        response = ProjectCommandActionOutputV1Schema.parse({ operation: {
            version: 1, operationId: 'portable-script', actionId: 'projects.script.run', scope: { accountId: 'portable-requester', machineId: 'source' },
            state: 'accepted', revision: 1, createdAt: 2, title: 'Build', cancellation: 'supported',
            domainRef: { kind: 'projectCommand', purpose: 'script', serverId: canonicalHome, machineId: 'source',
                workspaceRefId: 'source-workspace', cwd: '/repo', sourceWorkspace: { ...workspace, serverId: canonicalHome },
                script: { name: 'build', source: { kind: 'command', command: 'build' } } },
        } });
        // Default placement reads SOURCE definitions and the captured Account's
        // preferences; neither read returns a finite execution receipt.
        const inspectionMethod = getActionSpec('projects.inspect').bindings?.rpcMethod;
        if (!inspectionMethod) throw new Error('Missing canonical project inspection RPC binding');
        rpcResponses.set(`source:${inspectionMethod}`, ProjectDefinitionInspectOutputSchema.parse({
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(JSON.stringify({
                version: 1, scripts: { build: { source: { kind: 'command', command: 'build' } } },
            })) },
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
        }));
        homes.answer(alias, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: createDefaultWorkspaceExecutionSettingsV1() },
        } });
        // Admit the direct Run through real Account settings; the separate Ask-first case remains real.
        homes.answer(alias, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.script.run': ['ui'] } },
        } } } });
        const controller = await renderHook(() => {
            const binding = useServerCredentialAccountScopeBindings(capturedHomes).get(canonicalHome) ?? null;
            const actions = useProjectScriptsController(workspace, () => {}, binding);
            return { actions, operation: useProjectScriptRun(workspace, selection, actions.accountId) };
        });
        try {
            await vi.waitFor(() => expect(controller.getCurrent().actions.ready).toBe(true));
            await act(async () => { await controller.getCurrent().actions.run('build', selection); });
            expect(controller.getCurrent().actions.failure, JSON.stringify(controller.getCurrent().actions.failure)).toBeNull();
            expect([...actionOperationStore.getSnapshot().operationsByKey]
                .filter(([, operation]) => operation.snapshot.operationId === 'portable-script').map(([key]) => key))
                .toEqual([actionOperationAddressKey({ serverId: canonicalHome, operationId: 'portable-script' })]);
            expect(controller.getCurrent().operation?.snapshot.operationId).toBe('portable-script');
            expect(homes.requestsFor('/v1/projects/execution/config/read').map(row => row.token))
                .toEqual([createAccountTokenForTests('portable-requester', { currentAccount: true })]);
        } finally {
            await controller.unmount(); disposeExecutor(); actionOperationStore.reset();
        }
    });

    it('preserves immutable SOURCE intent and exact worker routing while returning the actual strict D18 failure', async () => {
        answerExplicitScriptWorkerPlacement();
        const input = { workspace: { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' },
            selection: { kind: 'named', name: 'check' }, choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' } } };
        const details = ProjectSetupConsentFailureDetailsV1Schema.parse({
            kind: 'pendingApproval', code: 'project_setup_effect_changed', ...createProjectSetupReviewFixture(['setup'], 'current-effect'),
        });
        response = { ok: false, errorCode: 'project_setup_effect_changed', error: 'project_setup_effect_changed', details };
        const executor = createDefaultActionExecutor();
        const client = createProjectManifestActionClient({ workspace: input.workspace, expectedAccountId: 'requester',
            execute: (id, value, context) => executor.execute(id, value, { ...context,
                actionRequestId: 'original-script', presentUserConfirmation: { actionId: 'projects.script.run' } }),
        });
        await expect(client.runScript({ kind: 'named', name: 'check' }, {
            kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' },
        })).rejects.toMatchObject({ code: 'project_setup_effect_changed', consent: details });
        expect(ownFiniteRelayRequests('projects.script.run')).toEqual([expect.objectContaining({ serverUrl, token: requesterToken,
            input: { v: 1, target: { kind: 'machine', machineId: 'selected-worker' }, input, requestId: 'original-script' },
        })]);
    });

    it('honors configured Ask first before any finite dispatch', async () => {
        await homes.requireUiApproval(requesterHomeId, 'projects.compute.exec');
        const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
        const question = holdNativeConfirmation();
        const pending = createDefaultActionExecutor().execute('projects.compute.exec', {
            workspace: { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' }, executable: '/bin/echo', argv: ['reviewed'], cwd: '/repo',
            choice: { kind: 'primary' },
        }, { serverId, expectedAccountId: 'requester', surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
        const expectNothingSent = () => {
            expect(calls).toEqual([]);
            expect(homes.requestsFor('/v1/actions/projects.compute.exec/execution-authorization')).toEqual([]);
            expect(homes.requestsFor('/v1/actions/projects.compute.exec')).toEqual([]);
            expect(homes.requests.some(row => row.path.startsWith('/v1/machines/'))).toBe(false);
            expect(homes.artifacts(requesterHomeId).list()).toEqual([]);
        };
        await vi.waitFor(() => expect(question.presented).toHaveLength(1));
        expectNothingSent();
        question.settle(false);
        expect(await pending).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expectNothingSent();
    });

    it('preserves immutable SOURCE input while enforcing an explicit external target restriction', async () => {
        answerExplicitScriptWorkerPlacement();
        const input = { workspace: { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' },
            selection: { kind: 'named', name: 'check' }, choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'selected-worker' } } };
        response = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'current-effect' };
        const executor = createDefaultActionExecutor();
        const context = { serverId, expectedAccountId: 'requester', surface: 'ui' as const, authority: 'present_user' as const,
            actionRequestId: 'external-target-script', presentUserConfirmation: { actionId: 'projects.script.run' as const } };
        expect(await executor.execute('projects.script.run', input, { ...context,
            externalActionTarget: { kind: 'machine', machineId: 'source' } })).toMatchObject({ ok: false, errorCode: 'target_not_local' });
        expect(ownFiniteRelayRequests('projects.script.run')).toEqual([]);
        expect(await executor.execute('projects.script.run', input, { ...context,
            externalActionTarget: { kind: 'machine', machineId: 'selected-worker' } })).toEqual({ ok: true, result: response });
        expect(ownFiniteRelayRequests('projects.script.run')[0]?.input).toMatchObject({ input,
            target: { kind: 'machine', machineId: 'selected-worker' } });
    });

    it.each(['machine', 'pool'] as const)('uses the canonical saved %s placement rather than SOURCE or the first pool member', async kind => {
        const poolId = '10000000-0000-4000-8000-000000000001';
        const destination = kind === 'machine' ? { kind: 'machine', machineId: 'selected-worker' }
            : { kind: 'pool', poolId, selection: 'automatic' };
        const memoryDemand = { bytes: 8192, basis: { kind: 'declared' } };
        const bytes = JSON.stringify({ version: 1, workspace: { memoryDemand }, scripts: {
            check: { execution: 'portable', source: { kind: 'command', command: 'echo checked' } },
        } });
        const workspace = { serverId, workspaceId: 'source-workspace', machineId: 'source', rootPath: '/repo' };
        const inspectionMethod = getActionSpec('projects.inspect').bindings?.rpcMethod;
        const statusMethod = getActionSpec('projects.worker.status').bindings?.rpcMethod;
        if (!inspectionMethod || !statusMethod) throw new Error('Missing canonical project RPC binding');
        rpcResponses.set(`source:${inspectionMethod}`, ProjectDefinitionInspectOutputSchema.parse({
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(bytes) },
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
        }));
        homes.answer(requesterHomeId, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { enabled: true, destination, unavailable: 'fail', allowAdHoc: false, scriptOverrides: {}, services: {} } },
        } });
        homes.answer(requesterHomeId, '/v1/machines/pools/get', { body: createMachinePoolPrivateViewFixture(createMachinePoolViewFixture({
            id: poolId, name: 'Workers', memberMachineIds: ['ineligible-first-member', 'selected-worker'] })) });
        answerOwnMachineActions(requesterHomeId, 'requester', undefined, ['source', 'ineligible-first-member', 'selected-worker']);
        rpcResponses.set(`ineligible-first-member:${statusMethod}`, {
            eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'not_accepting',
        });
        rpcResponses.set(`selected-worker:${statusMethod}`, {
            eligible: true, candidate: { serverId, machineId: 'selected-worker' }, load: { kind: 'unknown' }, explanation: 'load_unknown',
        });
        response = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'current-effect' };
        const input = { workspace, selection: { kind: 'named', name: 'check' } };
        const executor = createDefaultActionExecutor();
        const client = createProjectManifestActionClient({ workspace, expectedAccountId: 'requester',
            execute: (id, value, context) => executor.execute(id, value, { ...context,
                actionRequestId: 'original-default-script', presentUserConfirmation: { actionId: 'projects.script.run' } }),
        });
        expect(await client.runScript({ kind: 'named', name: 'check' })).toEqual(response);
        expect(ownFiniteRelayRequests('projects.script.run'))
            .toEqual([expect.objectContaining({ serverUrl, token: requesterToken,
                input: { v: 1, target: { kind: 'machine', machineId: 'selected-worker' }, input, requestId: 'original-default-script' },
            })]);
        expect(workerStatusReads.map(row => row.input)).toContainEqual({
            workspace: { serverId, refId: workspace.workspaceId }, destination: { kind: 'machine', machineId: 'selected-worker' },
            purpose: 'finite', memoryDemand,
        });
        expect(homes.requestsFor('/v1/projects/execution/config/read').map(row => row.token)).toEqual([requesterToken]);
        if (kind === 'pool') expect(homes.requestsFor('/v1/machines/pools/get').map(row => row.token)).toEqual([requesterToken]);
    });
});
