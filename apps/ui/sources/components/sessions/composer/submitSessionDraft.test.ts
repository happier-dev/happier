import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { createElement } from 'react';
import { renderHook, renderScreen } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { getPendingMessageVisualState } from '@/components/sessions/pending/pendingMessageVisualState';
import { createPartialFolderAttachmentUpload } from '@/dev/testkit/harness/partialFolderAttachmentUpload';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { PROJECT_SOURCES_READ_BATCH_PATH_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { projectSessionInputReferencesV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { buildUploadedAttachment } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { SessionAttachmentUploadInitRequestV1Schema } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentUploadInitRequestV1';
import { StructuredImageInputV1Schema } from '@happier-dev/protocol/runtime/input/imageInputV1';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createTeamAddress } from '@/sync/domains/teams/teamAddress';
import { applyTeamProjection, resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { settingsParse } from '@/sync/domains/settings/settings';
import { resetAccountSettingsRawSnapshotsForTests, retainAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { applyHomeSessionDefaultsFailure, applyHomeSessionDefaultsProjection, retireHomeSessionDefaultsSnapshot } from '@/sync/store/home/governance/homeSessionDefaultsSnapshots';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let daemonAnswer: (request: SocketRpcRequestPayload) => unknown = () => { throw new Error('Unexpected daemon request'); };
installSessionActionRpcBoundary(request => daemonAnswer(request));
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { createExistingSessionComposerDocumentOwner } = await import('./existingSessionComposerDocumentOwner');
const { captureSessionDraftCurrentness, getOrCreateSessionMessagingDraftMutationAttempt, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } =
    await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { writeSessionAttachmentDrafts, readSessionAttachmentDrafts, resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } =
    await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
const { submitSessionDraft } = await import('./submitSessionDraft');
const originalState = storage.getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let serverId = '';
let registerReplyMachine: () => void;
const sessionId = 'capture-destination';
const installation = installationKeyPairFixture(new Uint8Array(32).fill(7));
const enrolledInstallation = {
    installationId: 'capture-installation',
    installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
};
const target = () => ({ serverId, accountId: 'alice', sessionId });

beforeEach(async () => {
    daemonAnswer = () => { throw new Error('Unexpected daemon request'); };
    await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
    await homes.reset();
    // A draft written by an earlier case is sealed with that case's device key and cannot be reopened by this one.
    await (await import('@/sync/domains/state/browserRecordStorage')).clearBrowserRecords();
    storage.setState(originalState, true);
    const credentials = { token: createAccountTokenForTests('alice', { currentAccount: true }) };
    serverId = await homes.addHome({ name: 'Capture destination', serverUrl: 'https://capture-submit.test',
        serverIdentityId: 'srv_capture_home', accountId: 'alice', credentials });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://capture-submit.test', accountId: 'alice',
        serverIdentityId: 'srv_capture_home', credentials,
        request: createSessionReadBatchFetchBoundary((url, init) => homes.request(url, init)) });
    serverId = connection.serverId;
    storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
    await storage.getState().activateSettingsScope({ serverId, accountId: 'alice' });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId } });
    const machine = { ...createPlainMachineRowFixture({ id: 'machine_1', accountId: 'alice' }),
        ...enrolledInstallation,
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 };
    homes.answer(serverId, '/v1/machines', { body: [machine] });
    homes.answer(serverId, '/v1/machines/machine_1', { body: { machine } });
    registerReplyMachine = () => {
        const replyMachine = { ...machine, operationProtocolCapabilities: {
            ...machine.operationProtocolCapabilities, sessionMessageReply: { protocolVersions: [1] },
        } };
        homes.answer(serverId, '/v1/machines', { body: [replyMachine] });
        homes.answer(serverId, '/v1/machines/machine_1', { body: { machine: replyMachine } });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { body: {
            results: [{ machineId: machine.id, status: 'found', machine: replyMachine }],
        } });
    };
    // This Session uses an ordinary enrolled machine, with no managed wake to admit.
    homes.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
    for (const actionId of ['action.spec.get', 'session.message.send'] as const) {
        homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
            const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'capture-root', installationRecipient: installationRecipientAnswerFixture(installation, 'capture-installation'), binding: { accountId: 'alice', authentication: { kind: 'account', tokenEpoch: 0 },
                serverIdentityId: 'srv_capture_home', machineId: 'machine_1', installationId: 'capture-installation', custodianAccountId: 'alice',
                accountEncryptionMode: 'plain', actionId, requestId: authorized.envelope.requestId,
                target: authorized.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(authorized.envelope) } } };
        } });
    }
    homes.answer(serverId, '/v1/actions/action.spec.get', { select: body => {
        const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, actionId: 'action.spec.get', requestId: authorized.envelope.requestId, execution: { ok: true,
            result: { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), { surface: 'ui', includeOutputSchema: false }) } } } };
    } });
});

afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    resetSessionDraftRepositoryForTests();
    resetAccountSettingsRawSnapshotsForTests();
    retirePresentationNotice('composer-submission-cleanup');
    writeSessionAttachmentDrafts(resolveSessionAttachmentDraftScope(target()), []);
    storage.setState(originalState, true);
});

describe('submitSessionDraft', () => {
    it.each(['composer', 'action'] as const)('sends shared editor input to Account Pending through %s', async entry => {
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: 'srv_capture_home' },
        } });
        features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const session = installSessionActionFixture({ homes, storage, serverId, session: {
            id: sessionId, active: true, pendingVersion: 2, metadata: null,
            accessLevel: 'edit', canApprovePermissions: false,
        } });
        const pending = createSessionPendingHttpBoundary(sessionId);
        homes.answer(serverId, `POST /v2/sessions/${sessionId}/pending`, { select: async (_body, request) => {
            const response = pending.handle(request.url, request.init);
            if (!response) throw new Error('Expected Account Pending enqueue');
            return { status: response.status, body: await response.json() };
        } });
        const text = 'Review this shared Bot request';
        const localId = 'shared-editor-input';
        if (entry === 'composer') {
            const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
            const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
            const result = await submitAppSessionComposerMessage(createSyncBackedSubmitPort(), {
                session, sessionId, serverId, text, localId, configuredMode: 'agent_queue',
                sessionInactiveResumePolicy: 'online_only', resumeCapabilityOptions: {},
            });
            expect(result, JSON.stringify(result)).toMatchObject({ type: 'success', persistence: 'pending', localId });
        } else {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const result = await createDefaultActionExecutor().execute('session.message.send', {
                sessionId, message: text, localId, reply: 'none', requestedAction: { v: 1, kind: 'enqueue' },
            }, { surface: 'ui', serverId });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
        }
        expect(pending.enqueued.get(localId)).toMatchObject({ content: { t: 'plain', v: { content: { text } } } });
        expect(homes.requestsFor('/v1/actions/session.message.send')).toHaveLength(0);
    });

    it.each([
        { choice: 'absent' }, { choice: 'set' }, { choice: 'refused' }, { choice: 'slow' },
        { choice: 'set', warm: true }, { choice: 'set', confirmed: true },
        { choice: 'set', gitConflict: true }, { choice: 'set', changedPlan: true },
    ] as const)('sends Project settings $choice (observed: $warm, confirmed: $confirmed, Git: $gitConflict, changed: $changedPlan)', async test => {
        const { choice } = test;
        let releaseRead!: () => void;
        const readWaiting = new Promise<void>(resolve => { releaseRead = resolve; });
        onTestFinished(releaseRead);
        const warm = 'warm' in test;
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: 'srv_capture_home' },
        } });
        features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

        const accountScope = { serverId, accountId: 'alice' };
        const projectKey = 'git-checkout';
        const projectRef = { serverId, projectKey };
        const key = { kind: 'project-session-defaults', ...projectRef };
        const projectReadPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`;
        const homeReadPath = '/v1/home/governance/get';
        homes.answer(serverId, `POST ${homeReadPath}`, { body: { homeDefaults: null } });
        homes.answer(serverId, `POST ${projectReadPath}`, choice === 'refused'
            ? { status: 403, body: { error: 'forbidden' } }
            : choice === 'absent'
                ? { body: { status: 'absent' } }
                : { body: { status: 'present', row: { key, revision: 1, content: {
                    t: 'plain', v: { key, value: { settings: { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'always' } } },
                } } }, ...(choice === 'slow' ? { respondAfter: readWaiting } : {}) });
        applyHomeSessionDefaultsProjection(accountScope, { homeDefaults: null }, true);
        onTestFinished(() => retireHomeSessionDefaultsSnapshot(accountScope));
        const session = installSessionActionFixture({ homes, storage, serverId, session: {
            id: sessionId, active: true, pendingVersion: 2, metadata: null, projectKey,
            accessLevel: 'edit', canApprovePermissions: false,
        } });
        const pending = createSessionPendingHttpBoundary(sessionId);
        homes.answer(serverId, `POST /v2/sessions/${sessionId}/pending`, { select: async (_body, request) => {
            const response = pending.handle(request.url, request.init);
            if (!response) throw new Error('Expected plan Start to enqueue in Account Pending');
            return { status: response.status, body: await response.json() };
        } });
        const { sendPlanAdoption, sendConfirmedPlanAdoption, sendPlanInput } = await import('@/components/sessions/plans/sendPlanAdoption');
        const text = 'Start work on this plan';
        const localId = 'plan-start';
        if (warm) {
            const { useProjectSessionDefaults } = await import('@/hooks/projects/useProjectSessionDefaults');
            const observation = await renderHook(() => useProjectSessionDefaults({ projectRef, demanded: true }));
            onTestFinished(() => observation.unmount());
            await vi.waitFor(() => expect(observation.getCurrent().status).toBe('ready'));
        }
        const settingsReadsBeforeSend = homes.requestsFor('/v2/account/settings').length;
        const projectReadsBeforeSend = homes.requestsFor(projectReadPath).length;
        const homeReadsBeforeSend = homes.requestsFor(homeReadPath).length;
        if (warm) {
            expect(projectReadsBeforeSend).toBe(1);
            expect(homeReadsBeforeSend).toBe(1);
            const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
            const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
            const composerSend = await submitAppSessionComposerMessage(createSyncBackedSubmitPort(), {
                session, sessionId, serverId, text, localId: 'composer-start', configuredMode: 'agent_queue',
                requestedAction: { v: 1, kind: 'enqueue' }, resumeCapabilityOptions: {},
            });
            expect(composerSend).toMatchObject({ type: 'success', persistence: 'pending' });
            expect(pending.enqueued.get('composer-start')).toHaveProperty('content.v.meta.workStartPreferencesV1', {
                v: 1, bigWork: 'show_plan_first', bigWorkSource: 'personal-project',
                saveAsTasks: 'always', saveAsTasksSource: 'personal-project',
            });
        }
        const adoption = { sessionId, serverId, localId, requestedAction: { v: 1, kind: 'enqueue' } as const,
            plan: { summary: text }, displayText: text, saved: null };
        if ('gitConflict' in test) {
            const { GitConflictNotice } = await import('@/components/sessions/panes/git/GitConflictNotice');
            const asked = vi.fn();
            const screen = await renderScreen(createElement(GitConflictNotice, {
                sessionId, serverId, operation: { kind: 'merge', canContinue: false, canAbort: true },
                conflictPaths: ['src/conflict.ts'], busy: false, onContinue: () => {}, onAbort: () => {}, onAskedAgent: asked,
            }));
            onTestFinished(() => screen.unmount());
            await screen.pressByTestIdAsync('session-git-conflicts-ask-agent');
            await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
            expect([...pending.enqueued.values()]).toEqual([expect.objectContaining({
                content: { t: 'plain', v: expect.objectContaining({ meta: expect.objectContaining({
                    workStartPreferencesV1: { v: 1, bigWork: 'show_plan_first', bigWorkSource: 'personal-project',
                        saveAsTasks: 'always', saveAsTasksSource: 'personal-project' },
                }) }) },
            })]);
            return;
        }
        let sending: Promise<unknown>;
        if ('confirmed' in test) {
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected the signed-in Account');
            sending = sendConfirmedPlanAdoption({ ...adoption, accountLifetime });
        } else if ('changedPlan' in test) {
            sending = sendPlanInput(adoption, 'Use the changed plan', text);
        } else {
            sending = sendPlanAdoption(adoption);
        }
        void sending.catch(() => {});
        if (choice === 'slow') {
            try {
                await vi.waitFor(() => expect(homes.requestsFor(projectReadPath).length).toBeGreaterThan(0));
                expect(pending.enqueued.has(localId)).toBe(false);
                const row = storage.getState().sessionPending[sessionId]?.messages.find(row => row.localId === localId);
                expect(row).toMatchObject({ displayText: text, source: 'local_outbound' });
                if (!row) throw new Error('Expected the outgoing row while the Project read is open');
                expect(getPendingMessageVisualState(row)).toMatchObject({ kind: 'saving', showSpinner: true });
            } finally { releaseRead(); }
        }
        await sending;
        const sent = pending.enqueued.get(localId);
        const preferences = 'content.v.meta.workStartPreferencesV1';
        expect(sent).toHaveProperty('content.v.meta.displayText', text);
        if (choice === 'absent') expect(sent).not.toHaveProperty(preferences);
        if (choice === 'set' || choice === 'slow') expect(sent).toHaveProperty(preferences, {
            v: 1, saveAsTasks: 'always', saveAsTasksSource: 'personal-project',
            ...('changedPlan' in test ? { bigWork: 'show_plan_first', bigWorkSource: 'personal-project' } : {}),
        });
        if (choice === 'refused') expect(sent).toHaveProperty(preferences, {
            v: 1, notices: [{ id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'personal-project' }],
        });
        if (warm) {
            expect(homes.requestsFor(projectReadPath)).toHaveLength(projectReadsBeforeSend);
            expect(homes.requestsFor(homeReadPath)).toHaveLength(homeReadsBeforeSend);
        }
        expect(homes.requestsFor('/v2/account/settings')).toHaveLength(settingsReadsBeforeSend);
    });

    it.each(['late', 'refused', 'standalone', 'warm', 'cancelled'] as const)('uses the checkout rows for Send when they are %s', async checkout => {
        const scope = { serverId, accountId: 'alice' };
        const checkoutId = 'checkout-id';
        const projectKey = 'checkout-project';
        const sourceId = 'shared-source';
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: 'srv_capture_home' },
        } });
        features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
        applyHomeSessionDefaultsProjection(scope, { homeDefaults: null }, true);
        onTestFinished(() => retireHomeSessionDefaultsSnapshot(scope));
        const session = installSessionActionFixture({ homes, storage, serverId, session: {
            id: sessionId, active: false, pendingVersion: 2, ownerAccountId: 'alice',
            ...(checkout !== 'standalone' ? { projectKey } : {}),
            metadata: { path: '/repo', host: 'devbox', machineId: 'machine_1',
                ...(checkout !== 'standalone' ? { workspaceId: checkoutId } : {}),
                flavor: 'claude', claudeSessionId: 'retained-session' },
        } });
        const rowListPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`;
        const workspaceRefs = [{
            id: checkoutId, projectKey, serverId, machineId: 'machine_1', rootPath: '/repo', createdAtMs: 1,
            source: { sourceId, revision: 1 },
        }];
        const rowsAnswer = createDeferred<void>();
        const rowsRequested = createDeferred<void>();
        onTestFinished(() => rowsAnswer.resolve());
        const { sync } = await import('@/sync/sync');
        applyProjectAccountRowsFixture(storage, { status: 'loading', coverage: 'unknown' });
        homes.answer(serverId, `POST ${rowListPath}`, { select: () => {
            rowsRequested.resolve();
            return checkout === 'refused'
                ? { status: 403, body: { error: 'forbidden' }, respondAfter: rowsAnswer.promise }
                : { body: createPlainProjectAccountRowListFixture({ workspaceRefs: checkout === 'standalone' ? [] : workspaceRefs }),
                    respondAfter: rowsAnswer.promise };
        } });
        const rows = sync.refreshProjectAccountRows(undefined, { fresh: true }).catch((error: unknown) => error);
        await rowsRequested.promise;
        if (checkout === 'warm') {
            rowsAnswer.resolve();
            await rows;
        }
        const censusRequests = homes.requestsFor(rowListPath).length;
        const sharedDefaults = {
            ok: true, canManage: false,
            source: { id: sourceId, revision: 1, name: 'Shared Project', owner: { kind: 'account', accountId: 'bob' },
                audience: [], createdByAccountId: 'bob' },
            sessionDefaults: { revision: 1, defaults: { settings: {
                coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'always',
            } } },
        };
        homes.answer(serverId, `/v1/projects/sources/${sourceId}`, { body: sharedDefaults });
        homes.answer(serverId, `POST ${PROJECT_SOURCES_READ_BATCH_PATH_V1}`, { body: {
            results: [{ sourceId, result: sharedDefaults }],
        } });
        const personalReadPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`;
        homes.answer(serverId, `POST ${personalReadPath}`, { body: { status: 'absent' } });
        const pending = createSessionPendingHttpBoundary(sessionId);
        homes.answer(serverId, `POST /v2/sessions/${sessionId}/pending`, { select: async (_body, request) => {
            const response = pending.handle(request.url, request.init);
            if (!response) throw new Error('Expected the Send to enqueue in Account Pending');
            return { status: response.status, body: await response.json() };
        } });
        const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
        const localId = 'cold-checkout-send';
        const stop = new AbortController();
        const sending = submitAppSessionComposerMessage(createSyncBackedSubmitPort(), {
            session, sessionId, serverId, text: 'Start on this shared Project', localId, configuredMode: 'agent_queue',
            sessionInactiveResumePolicy: 'manual', requestedAction: { v: 1, kind: 'enqueue' },
            resumeCapabilityOptions: {}, actionContext: { surface: 'ui', signal: stop.signal },
        });
        void sending.catch(() => {});
        const preferences = 'content.v.meta.workStartPreferencesV1';
        if (checkout !== 'standalone' && checkout !== 'warm') {
            await vi.waitFor(() => {
                const row = storage.getState().sessionPending[sessionId]?.messages.find(row => row.localId === localId);
                expect(row?.source).toBe('local_outbound');
                if (row) expect(getPendingMessageVisualState(row)).toMatchObject({ kind: 'saving', showSpinner: true });
            });
            expect(pending.enqueued.has(localId)).toBe(false);
            expect(homes.requestsFor(personalReadPath)).toHaveLength(0);
            if (checkout === 'cancelled') {
                stop.abort();
                const result = await sending.catch((error: unknown) => error);
                expect(result).not.toMatchObject({ type: 'success' });
                expect(pending.enqueued.has(localId)).toBe(false);
                expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toHaveLength(0);
                rowsAnswer.resolve();
                await rows;
                return;
            }
            rowsAnswer.resolve();
            await rows;
        }
        const result = await sending;
        expect(result, JSON.stringify(result)).toMatchObject({ type: 'success', persistence: 'pending', localId });
        const sent = pending.enqueued.get(localId);
        if (checkout === 'standalone') {
            expect(sent).not.toHaveProperty(preferences);
            expect(homes.requestsFor(personalReadPath)).toHaveLength(0);
            rowsAnswer.resolve();
            await rows;
        } else if (checkout === 'refused') {
            expect(sent).toHaveProperty(preferences, { v: 1, notices: [
                { id: 'coordinationBigWork', status: 'unavailable', source: 'project' },
                { id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'project' },
            ] });
            expect(homes.requestsFor(personalReadPath)).toHaveLength(0);
        } else {
            expect(sent).toHaveProperty(preferences, {
                v: 1, bigWork: 'show_plan_first', bigWorkSource: 'project', saveAsTasks: 'always', saveAsTasksSource: 'project',
            });
        }
        expect(homes.requestsFor(rowListPath)).toHaveLength(censusRequests);
    });

    it.each(['stop', 'connection lost', 'Account retired'] as const)('settles Send after %s while the Project never answered', async cause => {
        const { sync } = await import('@/sync/sync');
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } =
            await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the signed-in Account');
        const scope = lifetime.scope;
        applyHomeSessionDefaultsProjection(scope, { homeDefaults: null }, true);
        onTestFinished(() => retireHomeSessionDefaultsSnapshot(scope));
        installSessionActionFixture({ homes, storage, serverId, session: {
            id: sessionId, active: true, pendingVersion: 2, metadata: null, projectKey: 'silent-home',
            accessLevel: 'edit', canApprovePermissions: false,
        } });
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: 'srv_capture_home' },
        } });
        features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

        const pending = createSessionPendingHttpBoundary(sessionId);
        homes.answer(serverId, `POST /v2/sessions/${sessionId}/pending`, { select: async (_body, request) => {
            const response = pending.handle(request.url, request.init);
            if (!response) throw new Error('Expected the send to enqueue in Account Pending');
            return { status: response.status, body: await response.json() };
        } });
        const release = createDeferred<void>();
        const stop = new AbortController();
        const readSignals = new Set<AbortSignal>();
        onTestFinished(() => { stop.abort(); release.resolve(); });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { select: (_body, request) => {
            if (request.signal) readSignals.add(request.signal);
            return { respondAfter: release.promise, dispatchThenFail: true };
        } });

        const localId = 'waiting-for-project';
        const settled = vi.fn();
        const sending = sync.submitMessage(sessionId, 'Wait for the Project', undefined, undefined, {
            accountLifetime: lifetime, localId, serverId,
            actionContext: { surface: 'ui', signal: stop.signal },
            requestedAction: { v: 1, kind: 'enqueue' },
        }).then(result => settled(result), error => settled(error));
        await vi.waitFor(() => expect(readSignals.size).toBeGreaterThan(0));
        expect(settled).not.toHaveBeenCalled();
        if (cause === 'stop') stop.abort();
        else if (cause === 'Account retired') retireActiveServerAccountScopeLifetime();
        else release.resolve();

        await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
        await sending;
        if (cause === 'connection lost') {
            expect(pending.enqueued.get(localId)).toHaveProperty('content.v.meta.workStartPreferencesV1', { v: 1, notices: [
                { id: 'coordinationBigWork', status: 'unavailable', source: 'personal-project' },
                { id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'personal-project' },
            ] });
        } else {
            expect(pending.enqueued.has(localId)).toBe(false);
            expect(readSignals.size).toBeGreaterThan(0);
            expect([...readSignals].every(signal => signal.aborted)).toBe(true);
        }
    });

    it.each([
        { name: 'starting', wakeState: 'starting', state: 'starting', policy: 'online_only', route: 'wakes' },
        { name: 'asleep', wakeState: 'asleep', state: 'asleep', policy: 'online_only', route: 'wakes' },
        { name: 'asleep and messages are only queued', wakeState: 'asleep', state: 'asleep', policy: 'manual', route: 'queues' },
        { name: 'asleep with saved work choices', wakeState: 'asleep', state: 'asleep', policy: 'manual', route: 'queues', workChoices: 'available' },
        { name: 'asleep with choices kept from the start', wakeState: 'asleep', state: 'asleep', policy: 'manual', route: 'queues', workChoices: 'kept_from_start' },
        { name: 'asleep with a Bot changed after its start', wakeState: 'asleep', state: 'asleep', policy: 'manual', route: 'queues', workChoices: 'bot_after_start' },
        { name: 'asleep with no Project', wakeState: 'asleep', state: 'asleep', policy: 'manual', route: 'queues', workChoices: 'no_project' },
        { name: 'asleep with a fixed unreadable Team choice', wakeState: 'asleep', state: 'asleep', policy: 'manual', route: 'queues', workChoices: 'team_fixed_unreadable' },
        { name: 'asleep after Home choices were refused', wakeState: 'asleep', state: 'asleep', policy: 'manual', route: 'queues', workChoices: 'home_refused' },
        { name: 'asleep and messages may not start it', wakeState: null, state: 'asleep', policy: 'online_only', route: 'action' },
        { name: 'paused by its provider unnoticed, and only an own device can start it', wakeState: null, state: null, policy: 'online_only', route: 'wakes', startsHere: true },
        { name: 'paused by its provider unnoticed, and messages are only queued', wakeState: null, state: null, policy: 'manual', route: 'queues', startsHere: true },
    ] as const)('takes an ordinary Send while its managed computer is $name', async ({ wakeState, state, policy, route, ...computer }) => {
        const workChoices = 'workChoices' in computer ? computer.workChoices : undefined;
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: 'srv_capture_home' },
        } });
        features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const startsHere = 'startsHere' in computer;
        const runtime = { nativeReady: startsHere, wakeState, state,
            ...(startsHere ? { newSessionWake: { kind: 'unavailable' as const, reason: 'no_controller' as const } } : {}) };
        const ref = { homeId: 'srv_capture_home', managedId: 'retained-guest' };
        const provider = { pluginId: 'custom.compute', localId: 'vm' };
        // The Home's record still says running. Its own start needs no installed provider, which keeps this fixture small.
        homes.answer(serverId, '/v1/machines/managed/actions/get', { body: { id: ref.managedId, homeId: ref.homeId, custodianAccountId: 'alice',
            enrolledMachineId: 'machine_1', homePower: true, launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'same-native' } },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            retention: { kind: 'unused', effect: 'stop', afterMs: 3_600_000 }, wakeOnAcceptedMessage: true,
            observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } } });
        const started: unknown[] = [];
        homes.answer(serverId, '/v1/machines/managed/controller/admit-control', { select: body => {
            started.push({ body, afterMessage: pending.enqueued.size === 1 });
            return { status: 409, body: { error: 'intent_conflict' } };
        } });
        const operationProtocolCapabilities = { sessionInputAdmission: { protocolVersions: [1, 2] } } as const;
        const machine = createHydratedPlainMachineFixture({ id: 'machine_1', accountId: 'alice', machine: {
            active: false, presenceProtocolVersion: 1, managedMachineRef: ref, managedInputRuntime: runtime,
            ...(workChoices
                ? { operationProtocolCapabilities, operationProtocolCapabilitiesRevision: 1 } : {}),
        } });
        // The Machine's input runtime reaches Sync through the store's own apply path, which also feeds the
        // per-Home records the Send Action's Machine resolver reads (a bare setState left stale records).
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const row = { ...createPlainMachineRowFixture({ id: machine.id, accountId: 'alice', machine }), active: false, activeAt: 1,
            presenceProtocolVersion: 1, managedMachineRef: ref, managedInputRuntime: runtime };
        const exactRow = route === 'action' ? { ...row, ...enrolledInstallation,
            operationProtocolCapabilities, operationProtocolCapabilitiesRevision: 1 } : row;
        if (startsHere || workChoices || route === 'action') {
            homes.answer(serverId, '/v1/machines', { body: [exactRow] });
            homes.answer(serverId, '/v1/machines/machine_1', { body: { machine: exactRow } });
        }
        if (workChoices || route === 'action') homes.answer(serverId, 'POST /v1/machines/read-batch', { body: {
            results: [{ machineId: exactRow.id, status: 'found', machine: exactRow }],
        } });
        const teamId = 'engineering';
        const session = installSessionActionFixture({ homes, storage, serverId, session: {
            id: sessionId, active: false, pendingVersion: 2,
            ...(workChoices === 'team_fixed_unreadable' ? { access: {
                ...createSessionAccessFixture('owner'), primaryTeamId: teamId,
            } } : {}),
            metadata: { machineId: machine.id, path: '/repo', host: 'devbox', flavor: 'claude', claudeSessionId: 'retained-session',
                ...(workChoices === 'kept_from_start' ? { work: { sessionStartSettingsV1: {
                    coordinationBigWork: { value: 'start_right_away', source: 'request' },
                    coordinationSaveAsTasks: { value: 'only_when_i_ask', source: 'preset' },
                } } } : workChoices === 'bot_after_start' ? { bot: { kind: 'bot' }, work: {
                    settings: { coordinationBigWork: 'show_plan_first' },
                    sessionStartSettingsV1: { coordinationBigWork: { value: 'start_right_away', source: 'request' } },
                } } : {}) },
        } });
        const pending = createSessionPendingHttpBoundary(sessionId);
        homes.answer(serverId, `POST /v2/sessions/${sessionId}/pending`, { select: async (body, request) => {
            if (route === 'wakes') expect(body).toMatchObject({ resumeWhenAvailable: true });
            else expect(body).not.toMatchObject({ resumeWhenAvailable: true });
            const response = pending.handle(request.url, request.init);
            if (!response) throw new Error('Expected Account Pending enqueue');
            return { status: response.status, body: await response.json() };
        } });
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const refusal = projectExternalActionHttpError('target_unavailable', request.envelope.requestId);
            return { status: refusal.statusCode, body: refusal.payload };
        } });
        const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
        const text = 'One Send while the computer is away';
        const localId = 'managed-starting-input';
        const accountScope = { serverId, accountId: 'alice' };
        const send = (id: string) => submitAppSessionComposerMessage(createSyncBackedSubmitPort(), {
            session, sessionId, serverId, text, localId: id, configuredMode: 'agent_queue',
            sessionInactiveResumePolicy: policy, resumeCapabilityOptions: {},
        });
        const settingsReadsBeforeSend = homes.requestsFor('/v2/account/settings').length;
        if (workChoices) {
            applyHomeSessionDefaultsProjection(accountScope, { homeDefaults: { settings: { coordinationSaveAsTasks: 'always' } } }, true);
            onTestFinished(() => retireHomeSessionDefaultsSnapshot(accountScope));
            retainAccountSettingsRawSnapshot(accountScope, 1, {
                coordinationBigWork: 'show_plan_first',
            });
        }
        if (workChoices === 'home_refused') {
            applyHomeSessionDefaultsFailure(accountScope, { kind: 'forbidden', retryable: false, code: 'home_governance_forbidden' });
        }
        if (workChoices === 'team_fixed_unreadable') {
            applyTeamProjection({ scope: accountScope, address: createTeamAddress(serverId, teamId)!, observedAt: 1,
                team: teamSummaryFixture({ id: teamId, name: 'Engineering', policy: teamPolicyFixture({
                    managedDefaultsStatus: 'available',
                    managedDefaults: { team: { fixedSettings: { coordinationBigWork: null } }, groups: {} },
                }) }),
            });
            onTestFinished(resetTeamsSnapshotsForTests);
            await expect(send(localId)).rejects.toMatchObject({ code: 'settings_repair_required' });
            expect(pending.enqueued.size).toBe(0);
            expect(started).toEqual([]);
            return;
        }
        const result = await send(localId);
        if (route === 'action') {
            expect(homes.requestsFor('/v1/actions/session.message.send'), JSON.stringify(result)).toHaveLength(1);
            expect(pending.enqueued.size).toBe(0);
            expect(started).toEqual([]);
            return;
        }
        expect(result, JSON.stringify(result)).toMatchObject({ type: 'success', persistence: 'pending', localId });
        expect(pending.enqueued.get(localId)).toMatchObject({ content: { t: 'plain', v: { content: { text } } } });
        expect(homes.requestsFor('/v1/actions/session.message.send')).toHaveLength(0);
        expect(started).toEqual(startsHere && route === 'wakes' ? [{ afterMessage: true,
            body: expect.objectContaining({ input: { ...ref, when: 'now', intent: 'start', expectedRevision: 3 } }) }] : []);
        if (workChoices === 'no_project' || workChoices === 'home_refused') {
            const preferences = workChoices === 'no_project' ? {
                v: 1, bigWork: 'show_plan_first', bigWorkSource: 'member', saveAsTasks: 'always', saveAsTasksSource: 'home',
            } : {
                v: 1, bigWork: 'show_plan_first', bigWorkSource: 'member', notices: [{ id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'home' }],
            };
            expect(homes.requestsFor('/v2/account/settings')).toHaveLength(settingsReadsBeforeSend);
            const pendingInput = pending.enqueued.get(localId);
            expect(pendingInput).toMatchObject({ content: { t: 'plain', v: { content: { text } } } });
            expect(pendingInput).toHaveProperty('content.v.meta.workStartPreferencesV1', preferences);
        }
        if (workChoices === 'bot_after_start') {
            expect(pending.enqueued.get(localId)).toHaveProperty('content.v.meta.workStartPreferencesV1', {
                v: 1, bigWork: 'show_plan_first', bigWorkSource: 'bot', saveAsTasks: 'always', saveAsTasksSource: 'home',
            });
        }
        if (workChoices === 'kept_from_start') {
            expect(pending.enqueued.get(localId)).toHaveProperty('content.v.meta.workStartPreferencesV1', {
                v: 1, bigWork: 'start_right_away', bigWorkSource: 'request', saveAsTasks: 'only_when_i_ask', saveAsTasksSource: 'preset',
            });
        }
        if (workChoices === 'available') {
            retainAccountSettingsRawSnapshot(accountScope, 2, {});
            applyHomeSessionDefaultsProjection(accountScope, { homeDefaults: null }, true);
            const nextLocalId = 'next-managed-input';
            expect(await send(nextLocalId)).toMatchObject({ type: 'success', persistence: 'pending', localId: nextLocalId });
            expect(homes.requestsFor('/v2/account/settings')).toHaveLength(settingsReadsBeforeSend);
            expect(pending.enqueued.get(localId)).toMatchObject({ content: { t: 'plain', v: {
                content: { text }, meta: { workStartPreferencesV1: { v: 1, bigWork: 'show_plan_first', saveAsTasks: 'always' } },
            } } });
            expect(pending.enqueued.get(nextLocalId)).toMatchObject({ content: { t: 'plain', v: { content: { text } } } });
            expect(pending.enqueued.get(nextLocalId)).not.toHaveProperty('content.v.meta.workStartPreferencesV1');
        }
    });

    it.each(['composer', 'composer-direct', 'composer-held', 'composer-direct-held', 'composer-settings', 'composer-team-asleep', 'composer-team-direct-predecessor', 'sync', 'sync-direct', 'voice', 'draft', 'public'] as const)('preserves %s Send through its Home delivery route', async entry => {
        const direct = entry.includes('-direct');
        const held = entry.endsWith('-held');
        const teamModel = entry.startsWith('composer-team');
        const predecessor = entry === 'composer-team-direct-predecessor';
        const waitsAtHome = entry === 'composer' || entry === 'composer-held' || entry === 'composer-settings'
            || entry === 'composer-team-asleep' || entry === 'sync';
        const pending = createSessionPendingHttpBoundary(sessionId);
        if (waitsAtHome) {
            const features = createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId: 'srv_capture_home' },
            } });
            features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
            const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
            homes.answer(serverId, `POST /v2/sessions/${sessionId}/pending`, { select: async (body, request) => {
                expect(body).toMatchObject({ localId: 'ui-asleep-input', resumeWhenAvailable: true });
                const response = pending.handle(request.url, request.init);
                if (!response) throw new Error('Expected Account Pending enqueue');
                // The Home has the message, but this delivery does not get its receipt.
                if (entry === 'composer-held') throw new TypeError('Failed to fetch');
                return { status: response.status, body: await response.json() };
            } });
        }
        const machine = createHydratedPlainMachineFixture({ id: 'machine_1', accountId: 'alice',
            machine: { active: false, presenceProtocolVersion: 1 } });
        publishMachineActivity(machine, { active: false, activeAt: machine.activeAt }, []);
        storage.setState({ machines: { ...storage.getState().machines, [machine.id]: machine },
            machineListByServerId: { ...storage.getState().machineListByServerId, [serverId]: [machine] } });
        if (entry === 'composer-settings') {
            // The Home holds the saved choice; a settings read during Send would otherwise replace it with none.
            homes.answer(serverId, '/v2/account/settings', { body: {
                content: { t: 'plain', v: { claudeRemoteMaxThinkingTokens: 8192 } }, version: 1 } });
            storage.getState().applySettings(settingsParse({ claudeRemoteMaxThinkingTokens: 8192 }), 1);
        }
        const session = installSessionActionFixture({ homes, storage, serverId, session: {
            id: sessionId, active: direct, pendingVersion: 2,
            metadata: { machineId: 'machine_1', path: '/repo', host: 'qa-host', flavor: 'claude',
                version: direct ? '0.0.1' : '999.0.0', claudeSessionId: 'retained-session' },
        } });
        const text = entry === 'composer-team-asleep' ? 'Reply exactly L12_FC_R180_UI_ASLEEP_OK. Do not use tools or change files.'
            : 'READY169 UI asleep first attempt SUCCESS';
        const localId = 'ui-asleep-input';
        const permissionMode = teamModel ? 'read-only' : 'safe-yolo';
        const desiredModel = teamModel
            ? { v: 2 as const, updatedAt: 1234, ref: { source: 'team_resource' as const, teamId: 'team-1',
                resourceId: 'team-model', expectedResourceRevision: 7, deliveryMode: 'vendor-native' as const,
                agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'muse-spark-1.3-contributor' } }
            : { v: 1 as const, updatedAt: 1234, ref: {
                agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: 'pc_ui', modelId: 'desired-model' } };
        if (teamModel) homes.answer(serverId, '/v1/actions/action.spec.get', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const refusal = projectExternalActionHttpError('target_unavailable', request.envelope.requestId);
            return { status: refusal.statusCode, body: refusal.payload };
        } });
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(request.envelope).toMatchObject({ target: { kind: 'machine', machineId: 'machine_1' },
                input: { sessionId, message: text, requestedAction: { v: 1, kind: 'send_now' } } });
            if (entry !== 'draft' && entry !== 'public') expect(request.envelope).toMatchObject({ input: {
                permissionModeOverride: permissionMode, modelSelection: desiredModel,
                messageMeta: { displayText: 'Readable composer prompt', appendSystemPrompt: 'Keep my selected context.',
                    providerExtra: { enabled: true }, modelSelectionV1: desiredModel },
            } });
            // The older authenticated receiver's strict Send parser refuses new authored fields
            // before enqueuing input (a7a76a82577 and 27141215f5a^).
            if (predecessor) return { body: { v: 1, actionId: 'session.message.send', requestId: request.envelope.requestId,
                execution: { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' } } };
            return { body: { v: 1, actionId: 'session.message.send', requestId: request.envelope.requestId,
                execution: { ok: true, result: held
                    ? { status: 'held', localId, code: 'session_input_target_unavailable' }
                    : { status: 'accepted', localId } } } };
        } });
        let result: unknown;
        const metaOverrides = { appendSystemPrompt: 'Keep my selected context.', providerExtra: { enabled: true },
            permissionMode, model: desiredModel.ref.modelId, modelSelectionV1: desiredModel };
        if (entry.startsWith('composer')) {
            const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
            const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
            result = await submitAppSessionComposerMessage(createSyncBackedSubmitPort(), { sessionId, session, text, localId,
                displayText: 'Readable composer prompt', metaOverrides,
                configuredMode: 'agent_queue', sessionInactiveResumePolicy: 'online_only', serverId,
                resumeCapabilityOptions: { accountSettings: entry === 'composer-settings'
                    ? { ...storage.getState().settings, claudeRemoteMaxThinkingTokens: 4096 }
                    : storage.getState().settings } });
            if (predecessor) expect(result).toMatchObject({ persistence: 'none', errorCode: 'invalid_parameters',
                wake: { attempted: false, state: 'not_needed' } });
            else if (entry === 'composer-held') expect(result).toMatchObject({ type: 'wake_pending', persistence: 'pending', localId });
            else expect(result).toMatchObject(held
                ? { type: 'wake_pending', persistence: 'pending', localId, errorCode: 'session_input_target_unavailable',
                    wake: { attempted: false, state: 'not_needed' } }
                : { type: 'success', persistence: 'pending', localId });
        } else if (entry === 'sync' || entry === 'sync-direct' || entry === 'voice') {
            const { sync } = await import('@/sync/sync');
            result = await sync.submitMessage(sessionId, text, 'Readable composer prompt', metaOverrides,
                { serverId, localId, ...(direct ? { forceImmediate: true } : {}),
                    ...(entry === 'voice' ? { forceImmediate: true, callerSurface: 'voice_turn', hostAdmissionOrigin: 'voice' } : {}) });
            expect(result).toMatchObject({ type: 'success', persistence: 'pending', localId });
        } else if (entry === 'draft') {
            createExistingSessionComposerDocumentOwner({ scope: target(), ref: { kind: 'session', sessionId } })
                .replaceDocument({ text, structuredInputMentions: [], composerAttachments: [] });
            result = await submitSessionDraft({ sessionTarget: target() });
            expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
        } else {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            result = await createDefaultActionExecutor().execute('session.message.send', {
                sessionId, message: text, localId, reply: 'none', requestedAction: { v: 1, kind: 'send_now' },
            }, { surface: 'ui', serverId });
            expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
        }
        expect(homes.requestsFor('/v1/actions/session.message.send'), JSON.stringify(result)).toHaveLength(waitsAtHome ? 0 : 1);
        if (teamModel || entry === 'draft') expect(homes.requestsFor('/v1/actions/action.spec.get')).toHaveLength(0);
        if (entry === 'draft') expect(homes.requestsFor('/v1/actions/action.spec.get/execution-authorization')).toHaveLength(0);
        expect(homes.requestsFor(`/v2/sessions/${sessionId}/pending`)).toHaveLength(waitsAtHome ? 1 : 0);
        if (waitsAtHome) {
            expect([...pending.enqueued.keys()]).toEqual([localId]);
            expect(pending.enqueued.get(localId)).toMatchObject({
                requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: {
                    content: { text },
                    meta: { appendSystemPrompt: metaOverrides.appendSystemPrompt, providerExtra: metaOverrides.providerExtra,
                        permissionMode, modelSelectionV1: desiredModel, displayText: 'Readable composer prompt',
                        ...(entry === 'composer-settings' ? { claudeRemoteMaxThinkingTokens: 8192 } : {}) },
                } },
            });
        }
    });

    it('returns a typed persistence failure before attempting attachment-only Send', async () => {
        const scope = target();
        const records = await import('@/sync/domains/state/browserRecordStorage');
        // Draft persistence writes its records as one batch through updateBrowserRecords.
        const write = vi.spyOn(records, 'updateBrowserRecords').mockRejectedValue(
            Object.assign(new Error('private storage detail'), { code: 'QuotaExceededError' }));
        try {
            writeSessionAttachmentDrafts(resolveSessionAttachmentDraftScope(scope), [{ id: 'save-failed', status: 'pending',
                source: { kind: 'memory', name: 'notes.txt', bytes: new Uint8Array([1]) } }]);
            expect(await submitSessionDraft({ sessionTarget: scope })).toMatchObject({
                ok: false, errorCode: 'attachment_persistence_failed', effectAttempted: false,
                failureCause: { phase: 'attachment.draft.persist', errorCode: 'QuotaExceededError' },
            });
            expect(readSessionAttachmentDrafts(resolveSessionAttachmentDraftScope(scope))).toHaveLength(1);
        } finally { write.mockRestore(); }
    });

    it('settles an admitted offscreen Session draft after its caller cancels', async () => {
        const scope = target();
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId } });
        owner.replaceDocument({ text: 'Deliver this offscreen draft', structuredInputMentions: [], composerAttachments: [] });
        const cancellation = new AbortController();
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            // The external Home has admitted the effect before the caller retires;
            // its successful receipt remains true when the response arrives.
            cancellation.abort();
            const sent = request.envelope.v === 1 ? request.envelope.input : undefined;
            const localId = isJsonObject(sent) ? sent.localId : undefined;
            return { body: { v: 1, actionId: 'session.message.send', requestId: request.envelope.requestId,
                execution: { ok: true, result: SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId }) } } };
        } });
        expect(await submitSessionDraft({ sessionTarget: scope, signal: cancellation.signal })).toMatchObject({ ok: true });
        expect(cancellation.signal.aborted).toBe(true);
        expect(owner.read().document.text).toBe('');
    });
    it.each([
        { fresh: true, includeWindowText: false }, { fresh: true, includeWindowText: true },
        { fresh: false, includeWindowText: false }, { fresh: false, includeWindowText: true },
    ])('starts frontmost through shared delivery with fresh=$fresh and included text=$includeWindowText', async ({ fresh, includeWindowText }) => {
        const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
        const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');

        const { createNativeScreenCaptureAction } = await import('@/sync/ops/actions/screenCaptureActions');
        const bytes = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX7sAAAAASUVORK5CYII=', 'base64'));
        const nativeCommands: string[] = [];
        const secureStorage = createDesktopSecureStorageBoundary();
        const transferred: number[] = [];
        let uploadCount = 0;
        let prepared = !fresh;
        const windowText = { status: 'ready', text: 'Only explicitly disclosed text', source: null } as const;
        const captured = { captureRef: 'frontmost', kind: 'still', path: '/Pictures/Happier/frontmost.png',
            mimeType: 'image/png', byteSize: bytes.length, pixelSize: { width: 1, height: 1 }, scale: 1,
            origin: null, source: null, windowTextRef: null, disclosure: null };
        const owner = createExistingSessionComposerDocumentOwner({ scope: target(), ref: { kind: 'session', sessionId } });
        const before = owner.read().document;
        storage.setState(state => ({ localSettings: { ...state.localSettings,
            screenCaptureIncludeWindowText: fresh ? includeWindowText : !includeWindowText } }));
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args?: Record<string, unknown>) => {
            if (command.startsWith('desktop_secure_storage_')) return secureStorage.invoke(command, args);
            nativeCommands.push(command);
            if (command === 'desktop_capture_start') {
                expect(args).toMatchObject({ mode: 'still', target: { kind: 'frontmost' }, targetSession: target(), presentCaptureWindow: false });
                return { status: 'completed', operationRef: 1, result: captured };
            }
            if (command === 'desktop_capture_read_result') return captured;
            if (command === 'desktop_capture_read_delivery_state') return { inUse: false,
                disclosure: fresh ? null : { hasMarks: true, includeWindowText }, windowText: fresh ? null : windowText };
            if (command === 'desktop_capture_read_source_png') {
                expect(fresh).toBe(true);
                expect(args?.captureRef).toBe(captured.captureRef);
                return Array.from(bytes);
            }
            if (command === 'desktop_capture_read_prepared_png') {
                expect(prepared).toBe(true);
                return Array.from(bytes);
            }
            if (command === 'desktop_capture_write_prepared_png') {
                expect(args?.disclosure).toEqual({ hasMarks: false, includeWindowText });
                expect(args?.bytes).toEqual(Array.from(bytes)); prepared = true;
                return { captureRef: captured.captureRef, path: '/Pictures/Happier/frontmost-prepared.png', mimeType: 'image/png', byteSize: bytes.length,
                    pixelSize: captured.pixelSize };
            }
            if (command === 'desktop_capture_window_text') {
                if (!prepared) throw 'blurred_capture';
                return windowText;
            }
            if (command === 'desktop_capture_settle') return { status: 'idle' };
            throw new Error('Unexpected desktop command');
        } });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await TokenStorage.setCredentialsForServerUrl('https://capture-submit.test', { serverId },
            { token: createAccountTokenForTests('alice', { currentAccount: true }) });
        daemonAnswer = async request => {
            expect(prepared).toBe(true);
            if (request.method === `${sessionId}:${RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT}`) {
                const input = SessionAttachmentUploadInitRequestV1Schema.parse(request.params);
                expect(input.fileName).toBe('frontmost.png'); uploadCount += 1;
                return { success: true, uploadId: 'frontmost-upload', chunkSizeBytes: bytes.length };
            }
            if (request.method === `${sessionId}:${RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK}`) {
                const { contentBase64 } = request.params as { contentBase64: string };
                transferred.push(...decodeBase64(contentBase64));
                return { success: true };
            }
            if (request.method === `${sessionId}:${RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE}`) return { success: true,
                path: 'frontmost.png', sizeBytes: transferred.length, sha256: 'b'.repeat(64),
                attachmentHandle: { v: 1, sessionId, id: 'frontmost-upload' } };
            throw new Error('Unexpected daemon method');
        };
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'screenCapture.start': ['agent'] } });
        let executionError: unknown;
        const captureAction = createNativeScreenCaptureAction();
        try {
            const result = await createActionExecutor(createActionExecutorBoundaryFixture({ screenCaptureAction: async args => {
                try { return await captureAction(args); } catch (error) { executionError = error; throw error; }
            },
                readActionsSettings: () => settings }))
                .execute('screenCapture.start', { mode: 'screenshot', target: { kind: 'frontmost' } }, { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
                    serverId, runtimeAccountId: 'alice', defaultSessionId: sessionId, defaultSessionMachineId: 'machine_1' });
            expect(executionError).toBeUndefined();
            expect(result).toMatchObject({ ok: true, result: { captureRef: 'frontmost', media: { mediaKind: 'image', mediaId: 'frontmost-upload',
                file: { sessionId, storage: 'session', path: 'frontmost.png', sha256: 'b'.repeat(64) } } } });
            expect(uploadCount).toBe(1);
            expect(transferred).toEqual(Array.from(bytes));
            expect(owner.read().document).toEqual(before);
            if (includeWindowText) expect(result).toMatchObject({ result: { windowText: { text: windowText.text } } });
            else expect(result.ok && result.result).not.toHaveProperty('windowText');
            expect(nativeCommands.filter(command => command === 'desktop_capture_read_delivery_state')).toHaveLength(1);
            expect(nativeCommands).not.toContain('desktop_capture_read_result');
            expect(nativeCommands).not.toContain('desktop_capture_open');
            expect(nativeCommands.filter(command => command === 'desktop_capture_read_prepared_png')).toHaveLength(fresh ? 0 : 1);
            expect(nativeCommands.filter(command => command === 'desktop_capture_read_source_png')).toHaveLength(fresh ? 1 : 0);
            if (!fresh) {
                expect(nativeCommands).not.toContain('desktop_capture_window_text');
            } else {
                expect(nativeCommands.indexOf('desktop_capture_write_prepared_png')).toBeGreaterThan(nativeCommands.indexOf('desktop_capture_read_source_png'));
                expect(nativeCommands.filter(command => command === 'desktop_capture_window_text')).toHaveLength(includeWindowText ? 1 : 0);
            }
        } finally { vi.unstubAllGlobals(); }
    });

    it.each(['reopen', 'retry Send'] as const)('uploads the capture draft after %s', async journey => {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { createRecordingDocument } = await import('@/components/screenCapture/recording/recordingDocument');
        const { sessionAttachmentDraftKey } = await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
        const { loadAttachmentDraftsForKey, retainAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
        const { dispatchDesktopCaptureWindowAction } = await import('@/utils/platform/desktopWindowActionDispatch');
        const scope = target();
        const draftScope = resolveSessionAttachmentDraftScope(scope);
        const draftKey = sessionAttachmentDraftKey(draftScope);
        let release = retainAttachmentDraftsForKey(draftKey);
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId } });
        const names = ['still.png', 'Frame-1250.png', 'clip.mp4'];
        const mimeTypes = ['image/png', 'image/png', 'video/mp4'];
        const imageBytes = [
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX7sAAAAASUVORK5CYII=',
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        ].map(encoded => new Uint8Array(Buffer.from(encoded, 'base64')));
        const video = new Uint8Array(4 * 1024 * 1024).fill(127);
        video.set([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
        const payloadBytes = [...imageBytes, video];
        const expectedCount = journey === 'reopen' ? 3 : 1;
        const pixelSize = { width: 1, height: 1 };
        const frameNote = '0:01.250 — Inspect this moment';
        const recorder = { captureRef: 'clip', path: '/Pictures/Happier/clip.mp4', kind: 'video', mimeType: 'video/mp4', byteSize: video.length,
            pixelSize, scale: 1, origin: null, source: null, windowTextRef: null };
        const still = { ...recorder, captureRef: 'still', path: '/Pictures/Happier/still.png', kind: 'still',
            mimeType: 'image/png', byteSize: imageBytes[0]!.length };
        const nativeReads: string[] = [];
        let nativeRegistryAvailable = true;
        const secureStorage = createDesktopSecureStorageBoundary();
        let reply: unknown;
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args?: Record<string, unknown>) => {
            if (command.startsWith('desktop_secure_storage_')) return secureStorage.invoke(command, args);
            if (command === 'desktop_window_emit_action_result') { reply = args?.payload; return; }
            if (command === 'desktop_capture_settle') return { status: 'idle' };
            nativeReads.push(command);
            if (!nativeRegistryAvailable) throw 'capture_not_found';
            const captureRef = args?.captureRef;
            if (command === 'desktop_capture_read_result') return captureRef === 'clip' ? recorder : still;
            if (command === 'desktop_capture_read_delivery_state') return { inUse: true, disclosure: { hasMarks: true, includeWindowText: false },
                windowText: null, preparedRecording: captureRef === 'clip' ? { captureRef: 'clip', videoRef: 'clip',
                    includeVideo: true, byteSize: video.length + imageBytes[1]!.length,
                    frames: [{ frameRef: 'frame', timeMs: 1250, note: frameNote, pixelSize, byteSize: imageBytes[1]!.length }] } : null };
            if (command === 'desktop_capture_read_prepared_png') return Array.from(imageBytes[captureRef === 'frame' ? 1 : 0]!);
            if (command === 'desktop_capture_retain_prepared_png') return { ...still, captureRef: 'still-retained' };
            if (command === 'desktop_capture_read_source_png') return Array.from(captureRef === 'clip' ? video : imageBytes[0]!);
            if (command === 'desktop_recording_document_read') return createRecordingDocument({
                sourceCaptureRef: 'clip', durationMs: 2500, frameDurationMs: 40, includeWindowText: false });
            throw new Error(`Unexpected desktop command: ${command}`);
        } });
        const press = async (actionIdentifier: 'screenCapture.addToDraft' | 'screenCapture.send',
            captureRef: string, note?: string, retry = false) => {
            await dispatchDesktopCaptureWindowAction({ actionIdentifier, windowLabel: 'capture', requestId: 'capture-delivery',
                data: { captureRef, session: scope, ...(note ? { note } : {}) } },
            createDefaultActionExecutor({ screenCaptureWindowPress: true, screenCaptureSendDraftOnly: retry }));
            return reply;
        };
        owner.replaceDocument({ text: 'Existing words', composerAttachments: [], structuredInputMentions: [] });
        const uploads = new Map<string, Readonly<{
            request: ReturnType<typeof SessionAttachmentUploadInitRequestV1Schema.parse>;
            bytes: number[];
        }>>();
        const finalized: string[] = [];
        daemonAnswer = async request => {
            if (request.method === `${sessionId}:${RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT}`) {
                const input = SessionAttachmentUploadInitRequestV1Schema.parse(request.params);
                const uploadId = `fresh-upload-${uploads.size + 1}`;
                uploads.set(uploadId, { request: input, bytes: [] });
                return { success: true, uploadId, chunkSizeBytes: 64 * 1024 };
            }
            if (!request.params || typeof request.params !== 'object' || !('uploadId' in request.params)
                || typeof request.params.uploadId !== 'string') throw new Error('Expected upload transfer identity');
            const uploadId = request.params.uploadId;
            const upload = uploads.get(uploadId);
            if (!upload) throw new Error('Unknown upload transfer identity');
            if (request.method === `${sessionId}:${RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK}`) {
                const chunk = request.params;
                if (!('index' in chunk) || typeof chunk.index !== 'number'
                    || !('contentBase64' in chunk) || typeof chunk.contentBase64 !== 'string') {
                    throw new Error('Expected attachment chunk content');
                }
                upload.bytes.push(...decodeBase64(chunk.contentBase64));
                return { success: true };
            }
            if (request.method === `${sessionId}:${RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE}`) {
                finalized.push(request.params.uploadId);
                return { success: true, path: `${upload.request.fileName}`, sizeBytes: upload.bytes.length, sha256: 'a'.repeat(64),
                    attachmentHandle: { v: 1, sessionId, id: request.params.uploadId } };
            }
            throw new Error(`Unexpected upload method: ${request.method}`);
        };
        const sent: Array<ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope']> = [];
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (request.envelope.v !== 1) throw new Error('Plain Account must send a plain Action envelope');
            const input = request.envelope.input;
            if (!input || typeof input !== 'object' || !('localId' in input) || typeof input.localId !== 'string') {
                throw new Error('Expected message admission identity');
            }
            sent.push(request.envelope);
            return { body: { v: 1, actionId: 'session.message.send', requestId: request.envelope.requestId,
                execution: { ok: true, result: SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId: input.localId }) } } };
        } });

        try {
            if (journey === 'reopen') {
                expect(await press('screenCapture.addToDraft', 'still', 'Look here')).toMatchObject({ ok: true });
                expect(await press('screenCapture.addToDraft', 'clip')).toMatchObject({ ok: true });
            } else {
                const put = IDBObjectStore.prototype.put;
                const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
                    if (typeof key === 'string' && key.includes('composer-attachment-sources-v1')) {
                        throw new DOMException('Device storage is full', 'QuotaExceededError');
                    }
                    return put.call(this, value, key);
                });
                try {
                    const refused = await press('screenCapture.send', 'still', 'Look here');
                    expect(refused).toMatchObject({ ok: false, errorCode: 'attachment_persistence_failed', details: { captureStaged: true } });
                    expect(uploads.size).toBe(0);
                } finally { write.mockRestore(); }
            }
            const staged = readSessionAttachmentDrafts(draftScope);
            const ids = staged.map(draft => draft.id);
            expect(ids).toHaveLength(expectedCount);
            const text = owner.read().document.text;
            expect(text.match(/Look here/g)).toHaveLength(1);
            const nativeReadCount = nativeReads.length;
            nativeRegistryAvailable = false;
            if (journey === 'reopen') {
                release();
                release = retainAttachmentDraftsForKey(draftKey);
                await loadAttachmentDraftsForKey(draftKey);
                const restored = readSessionAttachmentDrafts(draftScope);
                expect(restored.map(draft => ({ id: draft.id, status: draft.status })))
                    .toEqual(ids.map(id => ({ id, status: 'pending' })));
                for (const [index, draft] of restored.entries()) {
                    if (draft.source.kind !== 'memory') throw new Error('Expected restored attachment bytes');
                    expect(Buffer.from(draft.source.bytes).equals(Buffer.from(payloadBytes[index]!))).toBe(true);
                }
                expect(await submitSessionDraft({ sessionTarget: scope })).toMatchObject({ ok: true, result: { status: 'accepted' } });
            } else {
                expect(await press('screenCapture.send', 'still', 'Look here', true))
                    .toMatchObject({ ok: true, result: { captureRef: 'still', messageRef: expect.any(String) } });
            }
            expect(nativeReads).toHaveLength(nativeReadCount);
            expect(uploads.size).toBe(expectedCount);
            expect(finalized).toEqual(ids.map((_, index) => `fresh-upload-${index + 1}`));
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatchObject({ input: { message: text,
                structuredInput: { sessionAttachments: finalized.map(id => ({ v: 1, sessionId, id })) } } });
            expect(JSON.stringify(sent[0])).not.toContain('desktopPath');
            for (const [index, upload] of [...uploads.values()].entries()) {
                expect(upload.request).toMatchObject({ attachmentId: ids[index], fileName: names[index] });
                expect(Buffer.from(upload.bytes).equals(Buffer.from(payloadBytes[index]!))).toBe(true);
            }
            const descriptors = [...uploads.values()].map((upload, index) => buildUploadedAttachment({ id: String(upload.request.attachmentId),
                name: String(upload.request.fileName), path: String(upload.request.fileName), sizeBytes: upload.bytes.length, mimeType: mimeTypes[index] }));
            const projected = projectSessionInputReferencesV1({ text, references: { uploads: descriptors,
                imageInputs: descriptors.flatMap(upload => upload.structuredInput ? [StructuredImageInputV1Schema.parse(upload.structuredInput)] : []) } }).text.trimEnd();
            expect(projected).toBe(journey === 'reopen'
                ? 'Existing words\n\n[Image #1] Look here\n\n[Image #2] 0:01.250 — Inspect this moment\n\n[File: clip.mp4]'
                : 'Existing words\n\n[Image #1] Look here');
            expect(owner.read().document.text).toBe('');
            expect(readSessionAttachmentDrafts(draftScope)).toEqual([]);
        } finally { release(); vi.unstubAllGlobals(); }
    });

    it('sends a marked picture with its numbered notes after the person words, and the agent reads them beside the picture', async () => {
        const { createImageAnnotator } = await import('@/components/ui/media/annotation/annotatorStore');
        const scope = target();
        const ref = { kind: 'session', sessionId } as const;
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const tokenText = '[Image #1](happier-ref:attachment:marked)';
        const text = `Enter should queue, not interrupt.\n\n${tokenText}`;
        owner.replaceDocument({ text, composerAttachments: [], structuredInputMentions: [{ kind: 'attachment', ref: 'attachment:marked',
            label: 'Image #1', tokenText, start: text.indexOf(tokenText), end: text.indexOf(tokenText) + tokenText.length }] });
        // Mark: three numbered steps through the annotator, a note on the first and the last; the middle stays bare.
        const annotator = createImageAnnotator({ source: { uri: 'blob:settings', width: 800, height: 500, scale: 1 } });
        annotator.apply(['a', 'b', 'c'].map((id, index) => ({ kind: 'mark.add' as const,
            mark: { id, kind: 'step' as const, at: { x: 100 * (index + 1), y: 80 }, color: 'red' as const, size: 'm' as const } })));
        for (const [id, note] of [['a', 'Move this group under Input'], ['c', 'List the microphones here']] as const) {
            const mark = annotator.store.getState().document.marks.find(candidate => candidate.id === id)!;
            annotator.apply([{ kind: 'mark.update', mark: { ...mark, note } as typeof mark }]);
        }
        const attempt = getOrCreateSessionMessagingDraftMutationAttempt({ scope, sessionId,
            currentness: captureSessionDraftCurrentness({ scope, address: ref }), intent: { kind: 'send', target: sessionId } });
        const source = { kind: 'memory' as const, name: 'settings.png', bytes: new Uint8Array([1, 2]), mimeType: 'image/png' };
        writeSessionAttachmentDrafts(resolveSessionAttachmentDraftScope(scope), [{ id: 'marked', status: 'pending', source,
            edit: { original: source, document: annotator.store.getState().document },
            targetUploadedCheckpoints: [{ id: 'marked', target: scope, executionTarget: { serverId, machineId: 'machine_1' },
                messageLocalId: attempt!.localId, uploadedPath: 'settings.png', uploadedSizeBytes: 2,
                uploadedMimeType: 'image/png', attachmentHandle: { v: 1, sessionId, id: 'marked' } }] }]);
        const sent: Array<ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope']> = [];
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            sent.push(request.envelope);
            return { body: { v: 1, actionId: 'session.message.send', requestId: request.envelope.requestId,
                execution: { ok: true, result: SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId: attempt!.localId }) } } };
        } });
        expect(await submitSessionDraft({ sessionTarget: scope })).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(sent).toHaveLength(1);
        const steps = 'Numbered marks on [Image #1]:\n1. Move this group under Input\n2. (no note)\n3. List the microphones here';
        expect(sent[0]).toMatchObject({ input: { message: `${text}\n\n${steps}`,
            structuredInput: { sessionAttachments: [{ id: 'marked', sessionId }] } } });
        const uploads = [buildUploadedAttachment({ id: 'marked', name: 'settings.png', path: 'settings.png', sizeBytes: 2,
            mimeType: 'image/png', attachmentHandle: { v: 1, sessionId, id: 'marked' } })];
        const envelope = sent[0];
        if (!envelope || !("input" in envelope) || !envelope.input || typeof envelope.input !== "object"
            || !("message" in envelope.input) || typeof envelope.input.message !== "string") {
            throw new Error("Expected a plaintext message in the send envelope");
        }
        const { message } = envelope.input;
        expect(projectSessionInputReferencesV1({ text: message, references: { uploads,
            imageInputs: uploads.flatMap(upload => upload.structuredInput ? [StructuredImageInputV1Schema.parse(upload.structuredInput)] : []) } }).text)
            .toBe(`Enter should queue, not interrupt.\n\n[Image #1]\n\n${steps}`);
        expect(readSessionAttachmentDrafts(resolveSessionAttachmentDraftScope(scope))).toEqual([]);
    });

    it.each(['starts', 'refuses to start', 'may not be started by messages'] as const)('takes files to a paused computer only the person\'s devices can start, when it %s', async outcome => {
        const scope = target();
        const localId = 'files-for-a-paused-computer';
        const drafts = [{ id: 'first', status: 'pending' as const,
            source: { kind: 'memory' as const, name: 'first.png', bytes: new Uint8Array([1, 2]), mimeType: 'image/png' },
            targetUploadedCheckpoints: [{ id: 'first', target: scope, executionTarget: { serverId, machineId: 'machine_1' },
                messageLocalId: localId, uploadedPath: 'first.png', uploadedSizeBytes: 2,
                uploadedMimeType: 'image/png', attachmentHandle: { v: 1 as const, sessionId, id: 'first' } }] }];
        const provider = { pluginId: 'custom.compute', localId: 'vm' };
        const ref = { homeId: 'srv_capture_home', managedId: 'one-off' };
        const managed = { id: ref.managedId, homeId: ref.homeId, custodianAccountId: 'alice',
            enrolledMachineId: 'machine_1', homePower: true, launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'same-native' } },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            retention: { kind: 'unused', effect: 'stop', afterMs: 3_600_000 }, wakeOnAcceptedMessage: outcome !== 'may not be started by messages',
            observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } };
        homes.answer(serverId, '/v1/machines/managed/actions/get', { body: managed });
        homes.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [managed] } });
        const row = (active: boolean) => ({ ...createPlainMachineRowFixture({ id: 'machine_1', accountId: 'alice' }), active, activeAt: active ? Date.now() : 1,
            presenceProtocolVersion: 1 as const, managedMachineRef: ref, managedInputRuntime: { nativeReady: true, wakeState: null, state: null,
                newSessionWake: { kind: 'unavailable' as const, reason: 'no_controller' as const } },
            installationId: 'capture-installation', installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(7)).publicKey, 'base64url'),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 });
        const publish = (active: boolean) => {
            homes.answer(serverId, '/v1/machines', { body: [row(active)] });
            homes.answer(serverId, '/v1/machines/machine_1', { body: { machine: row(active) } });
            const { active: online, activeAt, presenceProtocolVersion, managedMachineRef, managedInputRuntime } = row(active);
            storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: 'machine_1', accountId: 'alice', machine: {
                active: online, activeAt, presenceProtocolVersion, managedMachineRef, managedInputRuntime } })], true,
            { sourceServerId: serverId, sourceAccountId: 'alice' });
        };
        publish(false);
        const order: string[] = [];
        homes.answer(serverId, '/v1/machines/managed/controller/admit-control', { select: () => {
            order.push('start');
            if (outcome !== 'starts') return { status: 409, body: { error: 'intent_conflict' } };
            publish(true);
            return { body: { machine: { ...managed, intentRevision: 4 }, replayed: false } };
        } });
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(envelope).toMatchObject({ input: { structuredInput: { sessionAttachments: [{ id: 'first', sessionId }] } } });
            order.push('message');
            return { body: { v: 1, actionId: 'session.message.send', requestId: envelope.requestId,
                execution: { ok: true, result: { status: 'accepted', localId } } } };
        } });
        const { createSessionDraftMessageExecute } = await import('./submitSessionDraft');
        const { resolveAttachmentsUploadConfig } = await import('@/components/sessions/attachments/useAttachmentsUploadConfig');
        const result = await createSessionDraftMessageExecute({ sessionTarget: scope, sourceComposerRef: { kind: 'session', sessionId }, drafts,
            config: resolveAttachmentsUploadConfig(storage.getState().settings), originalMessage: 'Look at this', isCurrent: () => true,
        })('session.message.send', { sessionId, message: 'Look at this', localId, requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none',
            structuredInput: { v: 1, sessionAttachments: [] } },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: 'alice' });
        if (outcome === 'starts') {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
            expect(order).toEqual(['start', 'message']);
            return;
        }
        // The composer keeps the words and files of a refused message, and the refusal says what helps.
        if (outcome === 'refuses to start') expect(result).toMatchObject({ ok: false });
        else {
            const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
            const { t } = await import('@/text');
            expect(resolveActionExecutionFailureMessage(result, ''), JSON.stringify(result)).toBe(t('managedWake.startBeforeSend'));
        }
        expect(order).toEqual(outcome === 'refuses to start' ? ['start'] : []);
    });

    it('includes an eagerly failed folder on Send in an existing Session', async () => {
        const scope = target();
        const ref = { kind: 'session', sessionId } as const;
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const text = 'Inspect the project';
        owner.replaceDocument({ text, composerAttachments: [], structuredInputMentions: [] });
        const draftScope = resolveSessionAttachmentDraftScope(scope);
        const folder = createPartialFolderAttachmentUpload(sessionId, RPC_ERROR_CODES.OUTCOME_UNKNOWN);
        const attempt = getOrCreateSessionMessagingDraftMutationAttempt({ scope, sessionId,
            currentness: captureSessionDraftCurrentness({ scope, address: ref }), intent: { kind: 'send', target: sessionId } });
        const sent: Array<ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope']> = [];
        daemonAnswer = request => folder.answer(request.method.slice(sessionId.length + 1), request.params);
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            sent.push(request.envelope);
            return { body: { v: 1, actionId: 'session.message.send', requestId: request.envelope.requestId,
                execution: { ok: true, result: SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId: attempt!.localId }) } } };
        } });

        const { useAttachmentDraftManager } = await import('../attachments/useAttachmentDraftManager');
        const manager = await renderHook(() => useAttachmentDraftManager({
            enabled: true, maxFileBytes: 1024, memoryKey: sessionAttachmentDraftKey(draftScope),
            eagerUpload: { sessionId, config: { uploadLocation: 'workspace', workspaceRelativeDir: '.uploads',
                vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 },
                transferContext: { kind: 'sessionBound', sessionId,
                    call: async <T,>(method: string, input: unknown): Promise<T> => folder.answer(method, input) as T } },
        }));
        onTestFinished(() => manager.unmount());
        await act(async () => { manager.getCurrent().addWebFiles([], { sources: [folder.source] }); });
        await vi.waitFor(() => expect(readSessionAttachmentDrafts(draftScope)[0]).toMatchObject({
            status: 'error', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN,
        }));
        const draftId = readSessionAttachmentDrafts(draftScope)[0]!.id;
        const originalPath = folder.completionAttempts[0]!.path;
        expect([...folder.committed]).toEqual([[originalPath, [11]]]);
        expect(sent).toEqual([]);
        expect(owner.read().document.text).toBe(text);

        const retried = await submitSessionDraft({ sessionTarget: scope });
        expect(retried, JSON.stringify(folder.completionAttempts)).toMatchObject({ ok: true, result: { status: 'accepted', localId: attempt!.localId } });
        expect(folder.folder).toMatchObject({ id: draftId, path: expect.stringMatching(/\/project$/) });
        const root = folder.folder!.path;
        expect(`${root}/a.txt`).not.toBe(originalPath);
        expect([...folder.committed]).toEqual([[originalPath, [11]], [`${root}/a.txt`, [11]], [`${root}/b.txt`, [22]], [root, []]]);
        expect([...folder.uploads.values()].slice(2).map(({ request }) => request.messageLocalId)).toEqual(Array(3).fill(attempt!.localId));
        expect(sent).toMatchObject([{ input: { message: text, localId: attempt!.localId,
            structuredInput: { sessionAttachments: [folder.folder!.attachmentHandle] } } }]);
        expect(owner.read().document.text).toBe('');
        expect(readSessionAttachmentDrafts(draftScope)).toEqual([]);
    });

    it('never sends an unmounted draft that was addressed to somebody else to the main Agent', async () => {
        const scope = target();
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId } });
        owner.replaceDocument({ text: 'For alpha only', structuredInputMentions: [], composerAttachments: [] });
        writeExistingSessionDraft({ scope, sessionId, patch: { routing: { recipient: { mode: 'manual',
            recipient: { kind: 'agent_team_member', teamId: 'team-a', memberId: 'alpha@team-a' } } } } });
        let sent = 0;
        homes.answer(serverId, '/v1/actions/session.message.send', { select: () => {
            sent += 1;
            return { body: {} };
        } });
        expect(await submitSessionDraft({ sessionTarget: scope })).toMatchObject({ ok: false, errorCode: 'session_input_target_unavailable' });
        expect(sent).toBe(0);
        expect(owner.read().document.text).toBe('For alpha only');
        writeExistingSessionDraft({ scope, sessionId, patch: { routing: { recipient: null } } });
        owner.replaceDocument({ text: '', structuredInputMentions: [], composerAttachments: [] });
    });

    it('refuses an unmounted draft whose attachment marker has no held file', async () => {
        const scope = target();
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId } });
        const token = '[missing](happier-ref:attachment:gone)';
        const text = `See ${token} please`;
        owner.replaceDocument({ text, structuredInputMentions: [{ kind: 'attachment', ref: 'attachment:gone', label: 'missing', tokenText: token,
            start: 4, end: 4 + token.length }], composerAttachments: [] });

        expect(await submitSessionDraft({ sessionTarget: scope })).toMatchObject({
            ok: false, errorCode: 'attachment_unavailable', effectAttempted: false,
        });
        expect(owner.read().document.text).toBe(text);
        expect(homes.requestsFor('/v1/actions/session.message.send')).toHaveLength(0);
    });

    it('retries only the referenced files from an unmounted draft and settles them after acceptance', async () => {
        const scope = target();
        const ref = { kind: 'session', sessionId } as const;
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const text = 'Existing words\n\n[Image #1](happier-ref:attachment:first) first note\n\n[Image #2](happier-ref:attachment:second) second note';
        const mentions = ['first', 'second'].map((id, index) => {
            const tokenText = `[Image #${index + 1}](happier-ref:attachment:${id})`;
            const start = text.indexOf(tokenText);
            return { kind: 'attachment', ref: `attachment:${id}`, label: `Image #${index + 1}`, tokenText, start, end: start + tokenText.length };
        });
        owner.replaceDocument({ text, structuredInputMentions: mentions, composerAttachments: [] });
        const attempt = getOrCreateSessionMessagingDraftMutationAttempt({ scope, sessionId,
            currentness: captureSessionDraftCurrentness({ scope, address: ref }), intent: { kind: 'send', target: sessionId } });
        expect(attempt).not.toBeNull();
        writeSessionAttachmentDrafts(resolveSessionAttachmentDraftScope(scope), ['first', 'second', 'removed'].map(id => ({ id, inline: true, status: 'pending',
            source: { kind: 'memory', name: `${id}.png`, bytes: new Uint8Array([1, 2]), mimeType: 'image/png' },
            targetUploadedCheckpoints: [{ id, target: scope, executionTarget: { serverId, machineId: 'machine_1' },
                messageLocalId: attempt!.localId, uploadedPath: `${id}.png`, uploadedSizeBytes: 2,
                uploadedMimeType: 'image/png', attachmentHandle: { v: 1, sessionId, id } }],
        })));
        const sent: Array<ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope']> = [];
        let accepted = false;
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            sent.push(request.envelope);
            return { body: { v: 1, actionId: 'session.message.send', requestId: request.envelope.requestId,
                execution: accepted ? { ok: true, result: SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId: attempt!.localId }) }
                    : { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } } };
        } });
        const refused = await submitSessionDraft({ sessionTarget: scope });
        expect(refused).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(owner.read().document.text).toBe(text);
        accepted = true;
        expect(await submitSessionDraft({ sessionTarget: scope })).toMatchObject({ ok: true, result: { status: 'accepted', localId: attempt!.localId } });
        expect(sent).toHaveLength(2);
        for (const envelope of sent) expect(envelope).toMatchObject({ input: { message: text, localId: attempt!.localId,
            structuredInput: { sessionAttachments: [{ id: 'first', sessionId }, { id: 'second', sessionId }] } } });
        // Attachment tokens bind through issued upload selections, not the generic mention wire.
        // Consume the same typed remote descriptors through the actual provider marker owner.
        const uploads = ['first', 'second'].map(id => buildUploadedAttachment({ id, name: `${id}.png`,
            path: `${id}.png`, sizeBytes: 2, mimeType: 'image/png', attachmentHandle: { v: 1, sessionId, id } }));
        const projected = projectSessionInputReferencesV1({ text, references: { uploads,
            imageInputs: uploads.flatMap(upload => upload.structuredInput ? [StructuredImageInputV1Schema.parse(upload.structuredInput)] : []) } });
        expect(projected.text).toBe('Existing words\n\n[Image #1] first note\n\n[Image #2] second note');
        expect(owner.read().document.text).toBe('');
        expect(readSessionAttachmentDrafts(resolveSessionAttachmentDraftScope(scope)).map(draft => draft.id)).toEqual(['removed']);
    });

    it.each([
        { status: 'alreadyAccepted', failedStage: 'source-snapshot' },
        { status: 'replied', failedStage: 'target-snapshot' },
        { status: 'rejected', failedStage: 'target-snapshot' },
    ] as const)('preserves $status when $failedStage cleanup fails', async ({ status, failedStage }) => {
        const { ComposerAttachmentDraftV1Schema } = await import('@happier-dev/protocol/runtime/input/composerAttachmentV1');
        const { ComposerContentClaimRequestV1Schema } = await import('@happier-dev/protocol/runtime/input/composerContentV1');
        const scope = target();
        const ref = { kind: 'session', sessionId } as const;
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const text = 'Review the attached picture';
        const kind = { pluginId: 'com.example.media', localId: 'image' };
        const attachment = ComposerAttachmentDraftV1Schema.parse({
            v: 1, instanceId: 'picture', attachment: kind, key: 'photo', value: {},
            presentation: { label: 'Picture', typeLabel: 'Image' },
            content: { kind: 'stagedMedia', handle: {
                v: 1, id: 'draft-stage', executionTarget: { serverId, machineId: 'machine_1' },
                owner: kind, mediaKind: 'image', mimeType: 'image/png', name: 'picture.png', sizeBytes: 4, sha256: 'a'.repeat(64),
            } },
        });
        owner.replaceDocument({ text, composerAttachments: [attachment], structuredInputMentions: [] });
        const releases: string[] = [];
        daemonAnswer = request => {
            if (request.method.endsWith(RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CLAIM)) {
                const { handle } = ComposerContentClaimRequestV1Schema.parse(request.params);
                return { success: true, newlyAcquired: true,
                    handle: { ...handle, id: handle.id === 'draft-stage' ? 'source-snapshot' : 'target-snapshot' } };
            }
            if (request.method.endsWith(RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_RELEASE)) {
                const id = (request.params as { handle: { id: string } }).handle.id;
                releases.push(id);
                return id === failedStage ? { success: false, error: 'Machine unavailable' } : { success: true };
            }
            throw new Error('Unexpected daemon request');
        };
        const code = 'session_input_target_unavailable';
        homes.answer(serverId, '/v1/actions/session.message.send', { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(envelope).toMatchObject({ input: { structuredInput: { composerAttachments: [
                { content: { handle: { id: 'target-snapshot' } } },
            ] } } });
            const localId = 'input' in envelope && isJsonObject(envelope.input) ? envelope.input.localId : undefined;
            const result = SessionMessageSendResultV1Schema.parse(status === 'rejected' ? { status, code }
                : status === 'replied' ? { status, localId, outcome: { kind: 'pass' } } : { status, localId });
            return { body: { v: 1, actionId: 'session.message.send', requestId: envelope.requestId, execution: { ok: true, result } } };
        } });
        if (status === 'replied') {
            registerReplyMachine();
            const { createSessionDraftMessageExecute } = await import('./submitSessionDraft');
            const { resolveAttachmentsUploadConfig } = await import('@/components/sessions/attachments/useAttachmentsUploadConfig');
            const { captureSessionComposerMessageAttachments } = await import('./sessionComposerMessaging');
            const localId = 'picture-request';
            const snapshot = await captureSessionComposerMessageAttachments({
                structuredInput: { v: 1, composerAttachments: [attachment] },
                sourceComposerRef: ref, messageLocalId: localId, isCurrent: () => true,
            });
            expect(snapshot).not.toBeNull();
            try {
                const execute = createSessionDraftMessageExecute({ sessionTarget: scope, sourceComposerRef: ref, drafts: [],
                    config: resolveAttachmentsUploadConfig(storage.getState().settings), originalMessage: text, isCurrent: () => true });
                const result = await execute('session.message.send', {
                    sessionId, message: text, localId, requestedAction: { v: 1, kind: 'send_now' }, reply: 'wait', timeoutSeconds: 30,
                    structuredInput: snapshot?.structuredInput,
                }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: 'alice' });
                expect(result).toMatchObject({ ok: true, result: { status, localId, outcome: { kind: 'pass' } } });
            } finally { await snapshot?.releaseSnapshots(); }
        } else {
            const result = await submitSessionDraft({ sessionTarget: scope });
            expect(result).toMatchObject(status === 'rejected' ? { ok: false, errorCode: code } : { ok: true, result: { status } });
            expect(owner.read().document.text).toBe(status === 'rejected' ? text : '');
        }
        expect(releases).toContain(failedStage);
        expect(readPresentationNotice()).toMatchObject({ key: 'composer-submission-cleanup', severity: 'warning' });
    });
});
