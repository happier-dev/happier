import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import '@/sync/ops/actions/defaultActionExecutor';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storage';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainMachineRowFixture, createMachineFixture, createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createExistingSessionDirectoryPreflightResult, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { projectSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { PendingLocalIdSchema } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { ReviewRoundComparisonCaptureV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { useReviewFindingsModel } from './useReviewFindingsModel';
import type { ReviewFindingsMember } from './useReviewFindingsModel';

const effects = vi.hoisted(() => ({
    copy: vi.fn<(text: string) => Promise<boolean>>(),
    push: vi.fn(),
    machineRpc: vi.fn<(request: { method: string; payload: unknown }) => Promise<unknown>>(),
}));
// OS clipboard, navigation and network are the boundaries. Policy, Review Apply and drafts stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => {
    const { createServerScopedMachineRpcBoundaryMock, createServerScopedMachineRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcModuleMock({ importOriginal, overrides: createServerScopedMachineRpcBoundaryMock(effects.machineRpc) });
});
vi.mock('expo-clipboard', () => ({ setStringAsync: effects.copy }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: effects.push } }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const reviewId = 'prepared-destination-review';
const root = buildReviewCommentFixture({ id: 'accepted-comment', reviewId, accountId: 'alice', findingIdentity: 'a'.repeat(64),
    reviewTriageStatus: 'accept', body: 'Current accepted explanation.', findingId: 'finding',
    finding: { id: 'finding', title: 'Accepted defect', summary: 'Stale finding projection.', severity: 'high', category: 'correctness' } });
const review: DecryptedArtifact = { id: reviewId, title: 'Prepared Review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Prepared Review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['first'], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
let serverId = '';
beforeEach(async () => {
    Platform.OS = 'ios';
    await homes.reset();
    serverId = await homes.addHome({ name: 'Prepared Review', serverUrl: 'https://review-prepared.test', accountId: 'alice', currentAccount: true });
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://review-prepared.test', generation: 1 });
    storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
    homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture(review, 'alice'));
    homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: [storePlainReviewCommentFixture(root)], cursor: null } });
    effects.copy.mockReset().mockResolvedValue(true);
    effects.push.mockClear();
    effects.machineRpc.mockReset().mockRejectedValue(new Error('Unexpected Machine RPC'));
    Platform.OS = 'ios';
});
afterEach(async () => {
    await standardCleanup();
    resetSessionDraftRepositoryForTests();
    publishAppliedActiveServerRuntimeAvailability(false);
    await homes.reset();
    vi.unstubAllGlobals();
});

function draftScope() { return captureActiveServerAccountScopeLifetime()!.scope; }
function readDraft(draftId: string) { return readNewSessionDraftFromRepository({ scope: draftScope(), draftId }); }
function readDraftText(draftId: string) {
    return createNewSessionComposerDocumentOwner({ scope: draftScope(), ref: { kind: 'newSession', instanceId: draftId } }).read().document.text;
}
function serveComments(comments: readonly (typeof root)[]) {
    homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: comments.map(storePlainReviewCommentFixture), cursor: null } });
}
function addMachine(id: string) { storage.getState().applyMachines([createMachineFixture({ id })]); }

async function mountModel(canAct = true, selectedRowIds?: readonly string[], comments = [root], members: readonly ReviewFindingsMember[] = [],
    comparisonCapture?: ReviewRoundComparisonCaptureV1) {
    let bound = false;
    const hook = await renderHook(() => {
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        bound = binding !== null;
        return useReviewFindingsModel({ members, reviewerCount: 1,
            record: { round: { reviewId, roundOrdinal: 1, startedAt: 1, state: 'completed', reviewerIds: ['first'], comparisonCapture }, comments },
            serverId, scope: binding?.scope ?? null, accountLifetime: binding, sessionId: null,
            canAct, pending: {}, selectedRowIds, onDecideComment: async () => false });
    });
    await waitForHomeGovernance(() => expect(bound).toBe(true));
    return hook;
}

it('retains the admitted Action refusal when asking a reviewer or implementing accepted findings', async () => {
    await homes.setActionPolicy(serverId, 'execution.run.action', 'ui', 'off');
    await homes.setActionPolicy(serverId, 'review.apply', 'ui', 'off');
    const member: ReviewFindingsMember = { runId: 'reviewer-run', backendId: 'codex', reviewerLabel: 'Codex',
        sessionId: 'retained-session', followUp: { available: true }, questions: [], assumptions: [], findings: [],
        commentByFindingId: new Map(), originalByFindingId: {}, threadsByFindingId: {}, threadRefsByFindingId: {} };
    storage.getState().applySessions([createSessionFixture({ id: 'retained-session', serverId })]);
    const hook = await mountModel(true, undefined, [root], [member]);
    try {
        await act(async () => { expect(await hook.getCurrent().askReviewers('Please explain this finding.')).toBe(false); });
        expect(hook.getCurrent()).toMatchObject({ failure: { errorCode: 'action_disabled', requestId: expect.any(String) } });
        // Only a delivered fix request opens its Session.
        await act(async () => { expect(await hook.getCurrent().implement.runInSession('target-session')).toBe(false); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().implement.busy).toBe(false));
        expect(hook.getCurrent()).toMatchObject({ failure: { errorCode: 'action_disabled', requestId: expect.any(String) } });
    } finally { await hook.unmount(); }
});

it('retries the saved Session delivery after a lost reply and reads eligibility only for a fresh Apply', async () => {
    const machineId = 'fix-computer';
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    homes.answer(serverId, 'GET /v1/features', { body: features });
    homes.answer(serverId, 'GET /v1/features/authenticated', { body: features });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://review-prepared.test', accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        const target = installSessionActionFixture({ homes, storage, serverId, session: {
            id: 'target-session', ownerAccountId: 'alice', encryptionMode: 'plain', active: false,
            metadata: { path: '/repo', host: 'tester.local', homeDir: '/home/alice', machineId, flavor: 'codex' },
        } });
        const computer = createMachineFixture({ id: machineId, active: false, activeAt: Date.now(), presenceProtocolVersion: 1 });
        await publishMachineInventoryForTest({ serverId, accountId: 'alice' }, [computer]);
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: 'alice', machine: computer });
        homes.answer(serverId, `GET /v1/machines/${machineId}`, { body: { machine } });
        homes.answer(serverId, 'GET /v1/machines', { body: [machine] });
        homes.answer(serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });
        const posted: unknown[] = [];
        const committed = new Map<string, unknown>();
        homes.answer(serverId, `POST /v2/sessions/${target.id}/pending`, { select: input => {
            if (!input || typeof input !== 'object') throw new Error('Expected the Pending enqueue body');
            const localId = PendingLocalIdSchema.parse(Reflect.get(input, 'localId'));
            const didWrite = !committed.has(localId);
            posted.push(input);
            if (didWrite) committed.set(localId, input);
            if (posted.length === 1) return { body: {} }; // The Home committed before losing the response.
            return { body: { pending: { localId }, didWrite, requestedAction: Reflect.get(input, 'requestedAction') } };
        } });
        homes.answer(serverId, `GET /v2/sessions/${target.id}/pending`, { body: { pending: [] } });

        const hook = await mountModel(true, [root.id]);
        const text = 'Check the caller before opening the reader. Include a regression test.';
        const send = () => hook.getCurrent().implement.send({
            text, rowIds: [root.id], destination: { kind: 'session', sessionId: target.id },
        });
        try {
            await act(async () => { expect(await Promise.all([send(), send()])).toEqual([false, false]); });
            // The outbox may post the same message again as soon as the Home answers; the Home keeps one.
            const expectOneMessage = () => {
                expect(committed.size).toBe(1);
                for (const post of posted) expect(post).toEqual(posted[0]);
            };
            expectOneMessage();
            expect(JSON.stringify(posted[0])).toContain(text);
            expect(JSON.stringify(posted[0])).not.toContain(root.body);
            expect(hook.getCurrent().failure?.errorCode).toBe('session_input_pending');

            serveComments([{ ...root, reviewTriageStatus: 'reject', serverRevision: 2 }]);
            await act(async () => { expect(await hook.getCurrent().implement.retryInSession?.()).toBe(target.id); });
            expect(posted.length).toBeGreaterThanOrEqual(2);
            expectOneMessage();
            expect(hook.getCurrent().implement.retryInSession).toBeNull();

            await act(async () => { expect(await send()).toBe(false); });
            expectOneMessage();

            const revised = { ...root, body: 'Newly accepted version.', serverRevision: 3 };
            serveComments([revised]);
            await act(async () => {
                expect(await hook.getCurrent().implement.send({
                    text, rowIds: ['unmapped-visible-row'], destination: { kind: 'session', sessionId: target.id },
                })).toBe(false);
            });
            expectOneMessage();
            await act(async () => { expect(await hook.getCurrent().implement.runInSession(target.id)).toBe(true); });
            expect(committed.size).toBe(2);
            expect(JSON.stringify([...committed.values()][1])).toContain(revised.body);
        } finally { await hook.unmount(); }
    } finally { await connection.dispose(); }
});

it.each([false, true])('starts in the prepared Review folder and retries the same first message (reopen: %s)', async (reopen) => {
    const machineId = 'reviewed-computer';
    const sessionId = 'started-from-review';
    const directory = '/work/reviewed';
    const text = '  Check the caller and add a test.\n';
    const reviewed = { ...root, workspace: { machineId, path: directory } };
    const other = { ...reviewed, id: 'alternate-comment', threadId: 'alternate-comment', findingIdentity: 'b'.repeat(64),
        body: 'A separate finding.', finding: { ...reviewed.finding!, id: 'alternate-finding', title: 'Separate defect' } };
    const serverIdentityId = 'srv_prepared_review_native';
    const serverUrl = 'https://review-native-start.test';
    serverId = await homes.addHome({ name: 'Native Review Start', serverUrl, serverIdentityId, accountId: 'alice', currentAccount: true });
    homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture(review, 'alice'));
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    homes.answer(serverId, 'GET /v1/features', { body: features });
    homes.answer(serverId, 'GET /v1/features/authenticated', { body: features });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    homes.answer(serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, {
        body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } },
    });
    const connection = await restoreServerAccountForTest({
        serverUrl, serverIdentityId, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        const computer = createHydratedPlainMachineFixture({ id: machineId, accountId: 'alice',
            machine: { activeAt: Date.now(), presenceProtocolVersion: 1 } });
        const sends: unknown[] = [];
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: 'alice', machine: computer });
        await publishMachineInventoryForTest({ serverId, accountId: 'alice' }, [computer]);
        homes.answer(serverId, `GET /v1/machines/${machineId}`, { body: { machine } });
        homes.answer(serverId, 'GET /v1/machines', { body: [machine] });
        homes.answer(serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });
        homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const births: ReturnType<typeof SessionSpawnNewMachineActionInputV2Schema.parse>[] = [];
        const startedInputIds: string[] = [];
        effects.machineRpc.mockImplementation(async ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
                    v: 2, generation: 1, installedPackagesById: {}, actionsById: {}, resourcesById: {}, settingsById: {},
                    familiesById: {}, diagnostics: [], agentsById: { codex: { id: 'codex',
                        identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, title: 'Codex' } },
                } });
            }
            if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
                return createExistingSessionDirectoryPreflightResult(payload);
            }
            throw new Error(`Unexpected Machine RPC ${method}`);
        });
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId, actionId: 'session.spawn_new', tokenEpoch: 0,
            async execute(received) {
                const input = SessionSpawnNewMachineActionInputV2Schema.parse(received);
                if (!input.creationKey) throw new Error('Review must provide the native start identity');
                const first = births.length === 0;
                const startedSessionId = first ? sessionId : `${sessionId}-${births.length + 1}`;
                const localId = buildSessionSpawnInitialInputLocalIdV1({
                    sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: input.creationKey }),
                });
                births.push(input);
                startedInputIds.push(localId);
                installSessionActionFixture({ homes, storage, serverId, session: {
                    id: startedSessionId, ownerAccountId: 'alice', encryptionMode: 'plain', active: true,
                    metadata: { path: directory, host: 'tester.local', homeDir: '/home/alice', machineId, flavor: 'codex' },
                } });
                if (!first) return projectSessionSpawnNewActionResultV1({
                    type: 'success', disposition: 'created', sessionId: startedSessionId,
                    executionTarget: input.executionTarget!, organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'accepted', localId },
                });
                const { machine: installedMachine } = await answerExternalActionAccountForHome(homes, serverId, {
                    machineId, actionId: 'action.spec.get', tokenEpoch: 0,
                    execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), {
                        surface: 'ui', includeOutputSchema: false,
                    }) }),
                });
                await answerExternalActionAccountForHome(homes, serverId, {
                    machineId, sessionId, actionId: 'session.message.send', tokenEpoch: 0,
                    execute(input) {
                        if (!input || typeof input !== 'object') throw new Error('Expected the retried Session input');
                        const localId = PendingLocalIdSchema.parse(Reflect.get(input, 'localId'));
                        sends.push(input);
                        return { status: 'accepted', localId };
                    },
                });
                homes.answer(serverId, 'GET /v1/machines', { body: [installedMachine] });
                homes.answer(serverId, 'GET /v1/machines?includeRevoked=true', { body: [installedMachine] });
                return projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId,
                    executionTarget: input.executionTarget!, organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'outcomeUnknown', localId, code: 'machine_socket_ack_timeout' } });
            },
        });
        homes.answer(serverId, `GET /v2/sessions/${sessionId}/pending`, { body: { pending: [] } });
        serveComments([reviewed, other]);

        let hook = await mountModel(true, [reviewed.id], [reviewed, other]);
        try {
            await act(async () => {
                expect(await hook.getCurrent().implement.prepareDraft()).toMatchObject({
                    seed: { placement: { kind: 'exactTarget', serverId: serverIdentityId, machineId, directory } },
                });
            });
            const moved = { ...reviewed, serverRevision: 2, workspace: { machineId, path: '/work/other' } };
            serveComments([moved, other]);
            const send = (rowIds = [reviewed.id], editedText = text) =>
                hook.getCurrent().implement.send({ text: editedText, rowIds, destination: { kind: 'newSession' } });
            await act(async () => { expect(await Promise.all([send(), send()])).toEqual([false, false]); });
            expect(births, JSON.stringify({ failure: hook.getCurrent().failure,
                methods: effects.machineRpc.mock.calls.map(([request]) => request.method),
                requests: homes.requests.map(({ method, path }) => [method, path]).slice(-25) })).toEqual([expect.objectContaining({
                executionTarget: { serverId: serverIdentityId, machineId },
                directory: expect.objectContaining({ kind: 'path', path: directory }), initialInput: { text },
            })]);
            expect(sends).toEqual([]);
            expect(hook.getCurrent().failure?.errorCode).toBe('machine_socket_ack_timeout');

            const firstInputId = startedInputIds[0];
            if (reopen) {
                await hook.unmount();
                hook = await mountModel(true, [reviewed.id], [reviewed, other]);
                await act(async () => {
                    expect(await hook.getCurrent().implement.prepareDraft([reviewed.id])).toMatchObject({
                        seed: { placement: { directory: '/work/other' } },
                    });
                    expect(await send()).toBe(true);
                });

                serveComments([{ ...reviewed, serverRevision: 3 }, other]);
                await act(async () => {
                    expect(await hook.getCurrent().implement.prepareDraft([reviewed.id])).toMatchObject({
                        seed: { placement: { directory } },
                    });
                    expect(await send([reviewed.id], 'A different edit.')).toBe(true);
                    expect(await hook.getCurrent().implement.prepareDraft([other.id])).not.toBeNull();
                    expect(await send([other.id])).toBe(true);
                    expect(await hook.getCurrent().implement.prepareDraft([reviewed.id])).not.toBeNull();
                });
                expect(sends).toEqual([]);
                expect(births.slice(1).map(birth => [birth.directory, birth.initialInput])).toEqual([
                    [expect.objectContaining({ path: '/work/other' }), { text }],
                    [expect.objectContaining({ path: directory }), { text: 'A different edit.' }],
                    [expect.objectContaining({ path: directory }), { text }],
                ]);
                await act(async () => { expect(await send()).toBe(true); });
                expect(births).toHaveLength(4);
                expect(sends).toEqual([expect.objectContaining({ localId: firstInputId, message: text })]);

                // The first input settled. Deliberately sending the exact same draft again starts a fresh Session.
                await act(async () => { expect(await send()).toBe(true); });
                expect(births).toHaveLength(5);
                expect(startedInputIds).toEqual([...new Set(startedInputIds)]);
                expect(sends).toHaveLength(1);
                return;
            }

            serveComments([{ ...reviewed, serverRevision: 3, reviewTriageStatus: 'reject' }, other]);
            let retried: string | null | undefined;
            await act(async () => { retried = await hook.getCurrent().implement.retryInSession?.(); });
            expect(sends, JSON.stringify({ failure: hook.getCurrent().failure,
                requests: homes.requests.map(({ method, path }) => [method, path]).slice(-25) })).toEqual([
                expect.objectContaining({ localId: firstInputId, message: text }),
            ]);
            expect(retried).toBe(sessionId);
            expect(births).toHaveLength(1);
            expect(hook.getCurrent().implement.retryInSession).toBeNull();
        } finally { await hook.unmount(); }
    } finally { await connection.dispose(); }
});

it('prepares only selected canonical accepted findings while leaving the other accepted finding out', async () => {
    const other = { ...root, id: 'unselected-comment', threadId: 'unselected-comment', findingIdentity: 'b'.repeat(64),
        body: 'Unselected accepted explanation.', finding: { ...root.finding!, id: 'other-finding', title: 'Another accepted defect' } };
    homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: [root, other].map(storePlainReviewCommentFixture), cursor: null } });
    const hook = await mountModel(true, [root.id], [root, other]);
    try {
        expect(hook.getCurrent().implement.count).toBe(1);
        await act(async () => { expect(await hook.getCurrent().implement.copyPrompt()).toBe(true); });
        expect(effects.copy.mock.calls[0]?.[0]).toContain(root.body);
        expect(effects.copy.mock.calls[0]?.[0]).not.toContain(other.body);
    } finally { await hook.unmount(); }
});

it('copies the complete current prompt without a Session and opens a readable New Session draft with the findings as cards', async () => {
    const hook = await mountModel();
    try {
        let copied = false;
        await act(async () => { copied = await hook.getCurrent().implement.copyPrompt(); });
        expect(copied, JSON.stringify({ error: hook.getCurrent().error, requests: homes.requests.map(request => ({ method: request.method, path: request.path })) })).toBe(true);
        const prompt = effects.copy.mock.calls[0]?.[0];
        expect(prompt).toContain('Current accepted explanation.');
        expect(prompt).not.toContain('Stale finding projection.');
        expect(effects.push).not.toHaveBeenCalled();
        await act(async () => { await hook.getCurrent().implement.runInNewSession(); });
        const navigation = effects.push.mock.calls[0]?.[0];
        expect(navigation).toMatchObject({ pathname: '/new', params: { draftId: expect.any(String) } });
        const text = readDraftText(navigation.params.draftId);
        // The person reads their own request; Action names and ids travel with the card.
        expect(text).toBeTruthy();
        expect(text).not.toContain('reviews.comments.');
        expect(text).not.toContain('Current accepted explanation.');
        expect(text).not.toContain('{');
        const [card] = readDraft(navigation.params.draftId)?.composerAttachmentSeeds ?? [];
        expect(card).toMatchObject({ pluginId: 'happier.app-context', attachmentLocalId: 'descriptive-evidence',
            value: { presentation: { label: 'Accepted defect' } } });
        expect(JSON.stringify(card)).toContain('Current accepted explanation.');
        expect(JSON.stringify(card)).toContain('expectedServerRevision');
        expect(JSON.stringify(card)).toContain('reviews.comments.bulkTransition');
        // Nothing here names a folder, so the draft keeps the person's usual one.
        expect(readDraft(navigation.params.draftId)?.selectedMachineId).toBeNull();
        expect(homes.requests.some(request => request.path.includes('/messages'))).toBe(false);
    } finally { await hook.unmount(); }
});

it('opens the draft on the computer and in the folder that was reviewed', async () => {
    addMachine('reviewed-machine');
    const first = { ...root, workspace: { machineId: 'reviewed-machine', path: '/repo/pull-request' } };
    const second = { ...first, id: 'second-comment', threadId: 'second-comment', findingIdentity: 'c'.repeat(64),
        finding: { ...root.finding!, id: 'second-finding', title: 'Second defect' } };
    serveComments([first, second]);
    const hook = await mountModel(true, undefined, [first, second]);
    try {
        expect(hook.getCurrent().implement).toHaveProperty('prepareDraft', expect.any(Function));
        await act(async () => {
            const preview = await hook.getCurrent().implement.prepareDraft();
            expect(preview).toMatchObject({
                commentIds: [first.id, second.id],
                seed: { placement: { kind: 'exactTarget', serverId, machineId: 'reviewed-machine', directory: '/repo/pull-request' } },
            });
            expect(preview?.prompt).toContain(first.body);
        });
        expect(effects.push).not.toHaveBeenCalled();
        expect(homes.requests.some(request => request.method === 'POST' && request.path.includes('/messages'))).toBe(false);
        await act(async () => { expect(await hook.getCurrent().implement.runInNewSession()).toBe(true); });
        const draft = readDraft(effects.push.mock.calls[0]?.[0].params.draftId);
        expect(draft).toMatchObject({ selectedMachineId: 'reviewed-machine', selectedPath: '/repo/pull-request' });
        // Each finding is its own card.
        expect(draft?.composerAttachmentSeeds).toHaveLength(2);
    } finally { await hook.unmount(); }
});

it('uses the folder this round captured when the findings came from different folders', async () => {
    addMachine('reviewed-machine');
    const first = { ...root, workspace: { machineId: 'reviewed-machine', path: '/repo/round-one' } };
    const second = { ...first, id: 'second-comment', threadId: 'second-comment', findingIdentity: 'c'.repeat(64),
        workspace: { machineId: 'reviewed-machine', path: '/repo/round-two' } };
    serveComments([first, second]);
    const hook = await mountModel(true, undefined, [first, second], [], { target: { kind: 'machine', machineId: 'reviewed-machine' },
        input: { cwd: '/repo/round-two', comparisonId: 'comparison', source: { kind: 'workingTree' } } });
    try {
        await act(async () => { expect(await hook.getCurrent().implement.runInNewSession()).toBe(true); });
        expect(readDraft(effects.push.mock.calls[0]?.[0].params.draftId)).toMatchObject({
            selectedMachineId: 'reviewed-machine', selectedPath: '/repo/round-two' });
    } finally { await hook.unmount(); }
});

it('keeps the usual folder for a computer this person cannot use, and the whole prompt when a finding does not fit a card', async () => {
    const elsewhere = { ...root, workspace: { machineId: 'someone-elses-machine', path: '/repo' },
        finding: { ...root.finding!, patch: `@@ -1 +1 @@\n-old\n+${'n'.repeat(20_000)}` } };
    serveComments([elsewhere]);
    const hook = await mountModel(true, undefined, [elsewhere]);
    try {
        await act(async () => { expect(await hook.getCurrent().implement.runInNewSession()).toBe(true); });
        const { draftId } = effects.push.mock.calls[0]?.[0].params;
        expect(readDraft(draftId)?.selectedMachineId).toBeNull();
        expect(readDraftText(draftId)).toContain('Current accepted explanation.');
    } finally { await hook.unmount(); }
});

it('honors the clipboard Action policy and does not open an empty draft when acceptance changed at the owner', async () => {
    await homes.setActionPolicy(serverId, 'clipboard.write', 'ui', 'off');
    const hook = await mountModel();
    try {
        await act(async () => { expect(await hook.getCurrent().implement.copyPrompt()).toBe(false); });
        expect(effects.copy).not.toHaveBeenCalled();
        homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture(review, 'alice'));
        homes.answer(serverId, 'GET /v1/reviews/comments', { body: {
            items: [storePlainReviewCommentFixture({ ...root, reviewTriageStatus: 'defer', serverRevision: 2 })], cursor: null } });
        await act(async () => { await hook.getCurrent().implement.runInNewSession(); });
        expect(effects.push).not.toHaveBeenCalled();
    } finally { await hook.unmount(); }
});

it.each([
    { disabled: false, browserRefuses: false },
    { disabled: true, browserRefuses: false },
    { disabled: false, browserRefuses: true },
])('reserves the gesture and reports the clipboard outcome ($disabled, $browserRefuses)', async ({ disabled, browserRefuses }) => {
    Platform.OS = 'web';
    await homes.reset();
    serverId = await homes.addHome({ name: 'Prepared Review Web', serverUrl: 'https://review-prepared-web.test', accountId: 'alice', currentAccount: true });
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://review-prepared-web.test', generation: 1 });
    storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
    homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture(review, 'alice'));
    homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: [storePlainReviewCommentFixture(root)], cursor: null } });
    if (disabled) await homes.setActionPolicy(serverId, 'clipboard.write', 'ui', 'off');
    class ClipboardItemBoundary {
        constructor(readonly content: Readonly<Record<string, Promise<Blob>>>) {}
    }
    const copied: string[] = [];
    const write = vi.fn(async (items: readonly ClipboardItemBoundary[]) => {
        const text = await (await items[0]!.content['text/plain']!).text();
        if (browserRefuses) throw new DOMException('Clipboard denied', 'NotAllowedError');
        copied.push(text);
    });
    vi.stubGlobal('ClipboardItem', ClipboardItemBoundary);
    vi.stubGlobal('navigator', { clipboard: { write } });
    const hook = await mountModel();
    try {
        await act(async () => {
            const result = hook.getCurrent().implement.copyPrompt();
            expect(write).toHaveBeenCalledOnce();
            expect(copied).toEqual([]);
            expect(await result).toBe(!disabled && !browserRefuses);
        });
        if (disabled) {
            expect(copied).toEqual([]);
            expect(hook.getCurrent().failure).toMatchObject({ errorCode: 'action_disabled' });
        } else if (browserRefuses) {
            expect(copied).toEqual([]);
            expect(hook.getCurrent().failure).toMatchObject({ errorCode: 'clipboard_unavailable' });
        } else {
            expect(copied).toEqual([expect.stringContaining('Current accepted explanation.')]);
        }
        expect(effects.copy).not.toHaveBeenCalled();
    } finally { await hook.unmount(); }
});

it('lets a readable Review copy accepted findings without permission to change its decisions', async () => {
    const hook = await mountModel(false);
    try {
        let copied = false;
        await act(async () => { copied = await hook.getCurrent().implement.copyPrompt(); });
        expect(copied, JSON.stringify({ error: hook.getCurrent().error, requests: homes.requests.map(request => ({ method: request.method, path: request.path })) })).toBe(true);
        expect(effects.copy.mock.calls[0]?.[0]).toContain('Current accepted explanation.');
        expect(effects.push).not.toHaveBeenCalled();
    } finally { await hook.unmount(); }
});
