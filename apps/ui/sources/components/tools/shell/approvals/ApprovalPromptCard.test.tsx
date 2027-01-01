import { createApprovedSecondOpinionFixture } from '@/dev/testkit/fixtures/approvedSecondOpinionFixture';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { artifactHtmlBundleFromBodyV1, ARTIFACT_HTML_BUNDLE_MIME_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { makeToolCall, renderWithSessionTranscriptSource, createTestSessionTranscriptSource, createActionExecutorBoundaryFixture, expandDisclosureAsync } from '@/dev/testkit';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ApprovalRequestSchema, ApprovalRequestV2Schema, type ApprovalRequest, type ApprovalRequestV1, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import { API_TOKEN_FULL_GRANT_V1} from '@happier-dev/protocol/auth/apiTokenGrant';
import { StrictJsonValueSchema} from '@happier-dev/protocol/json/strictJsonValue';
import { buildApprovalRequestArtifactHeaderV1, buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/invokeActionIdV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { deriveTranscriptInteraction, deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { deriveReadOnlyTranscriptInteraction } from '@/components/sessions/transcript/forkContext/deriveReadOnlyTranscriptInteraction';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { COMPOSER_SETTLED_APPROVAL_PRESENTATIONS, TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS } from './transcriptSettledApprovalPresentations';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { buildDiscussionRequesterApprovalArtifact } from '@/dev/testkit/fixtures/discussionRequesterApprovalArtifact';
import { buildSettledSignedSessionApprovalOrigin } from '@/dev/testkit/fixtures/signedSessionApprovalOrigin';
import { createSessionSurfaceNoteDocumentV1 } from '@happier-dev/protocol/sessions/board';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { SECRET_REQUEST_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/executor/approvalOrigins';
import { createDefaultWorkspaceExecutionSettingsV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { t } from '@/text';
import { Modal } from '@/modal';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { UserProfileSchema } from '@happier-dev/protocol/social/friends';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import type { ComputerTargetPickerModal } from '@/components/computer/showComputerTargetPicker';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
let homeId: string;
let headerHomeId: string;
let v1HomeId: string;
let webLocks: ReturnType<typeof installWebLockManagerMock> | undefined;
const daemonRpc = vi.hoisted(() => vi.fn<Parameters<typeof createServerScopedMachineRpcBoundaryMock>[0]>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => createServerScopedMachineRpcBoundaryMock(daemonRpc));
const runtimePermissionDecisionSpy = vi.fn(async () => {});
const routerPushSpy = vi.hoisted(() => vi.fn());
function createApprovalTestSource(canSendMessages = true) {
    return createTestSessionTranscriptSource({
        sessionId: 'session-1', navigate: routerPushSpy,
        interaction: { canSendMessages, canApprovePermissions: true },
        actions: { respondToPermission: runtimePermissionDecisionSpy, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
    });
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: (props: any) => React.createElement('View', props, props.children),
        Pressable: (props: any) => React.createElement('Pressable', props, props.children),
        ActivityIndicator: (props: any) => React.createElement('ActivityIndicator', props, null),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: any) => React.createElement('Ionicons', props, null),
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPushSpy } }).module;
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const actualText = await vi.importActual<typeof import('@/text')>('@/text');
    return createTextModuleMock({
        getPreferredLanguage: actualText.getPreferredLanguage,
        getTranslationValue: (key) => key === 'actionPresentation.approvalSummaries'
            ? actualText.getTranslationValue(key)
            : undefined,
        translate: (key, params) => {
            if (key === 'actionPresentation.title' && params?.actionId === SECRET_REQUEST_ACTION_ID_V1) {
                return actualText.t(key, params as Parameters<typeof actualText.t<'actionPresentation.title'>>[1]);
            }
            if (key === 'sessionRemotePermissionGrants.consent.onTarget' && typeof params?.target === 'string') {
                return actualText.t(key, { target: params.target });
            }
            if (key === 'approvals.readResultDestination' && params && 'sessionName' in params) {
                return actualText.t(key, { sessionName: String(params.sessionName), machineName: String(params.machineName) });
            }
            if (key === 'channelAnswer.from' && typeof params?.account === 'string') return actualText.t(key, { account: params.account });
            if (key === 'managedWake.starting') {
                return actualText.t(key, params as Parameters<typeof actualText.t<'managedWake.starting'>>[1]);
            }
            if (key === 'workflows.triggers.checks.consentFacts' && params && 'name' in params) return `Set up by ${params.name}`;
            if (key === 'workflows.triggers.checks.consentTitle' && params && 'workflow' in params) return String(params.workflow);
            if (key === 'approvals.failureNotRun' && params && 'action' in params) return `approvals.failureNotRun:${String(params.action)}`;
            if (key === 'projects.scripts.adhocFilesCopy' && typeof params?.machine === 'string') {
                return actualText.t(key, { machine: params.machine });
            }
            return key;
        },
    });
});

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
    TextInput: (props: any) => React.createElement('TextInput', props),
    TextSelectabilityScope: (props: any) => props.children,
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

await loadSyncSingletonForTests();
const { ApprovalPromptCard } = await import('./ApprovalPromptCard');
const { ApprovalPromptRoomContext } = await import('./ApprovalPromptChrome');
const { storage } = await import('@/sync/domains/state/storage');
const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const initialState = storage.getState();

async function seedApproval(request: ApprovalRequest, serverId = homeId) {
    const response = await home.artifacts(serverId).handle('/v1/artifacts', {
        method: 'POST', body: JSON.stringify({
            id: 'approval-1', header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }),
    });
    expect(response?.ok).toBe(true);
}

function readApproval(serverId = homeId) {
    return ApprovalRequestSchema.parse(JSON.parse(home.artifacts(serverId).readPlainBody('approval-1') ?? 'null'));
}

async function expectDecision(decision: 'approve' | 'reject', serverId = homeId) {
    await vi.waitFor(() => expect(readApproval(serverId)).toMatchObject({ decision: { kind: decision } }));
    const updates = home.requestsFor('/v1/artifacts/approval-1').filter(request => request.input !== null);
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.every(request => request.serverId === serverId)).toBe(true);
}

function approvalRequest(): ApprovalRequestV1 {
    return {
        v: 1,
        status: 'open',
        createdAtMs: 1,
        updatedAtMs: 1,
        createdBy: { surface: 'agent' as const, sessionId: 'session-1' },
        requestedSurface: 'agent',
        actionId: 'session.list',
        actionArgs: {},
        summary: 'List sessions before continuing',
        preview: { summary: 'Agent wants to inspect active sessions' },
    };
}

async function invitationApprovalRequest(includePreview = true): Promise<ApprovalRequestV2> {
    let prepared: ApprovalRequest | null = null;
    const bearer = 'a'.repeat(43);
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        // The authenticated Home owns exchanging the bearer for deferred custody.
        homeDomainAction: async ({ actionId, input }) => {
            expect(actionId).toBe('teams.invitations.accept.prepareApproval');
            expect(input).toEqual({ v: 1, token: bearer });
            return {
                outcome: 'ok', continuation: {
                    v: 1, kind: 'post_auth_invitation', reference: 'prepared-invitation-reference', teamId: 'team-acme',
                },
                preview: {
                    home: { serverId: 'srv-home-acme', displayName: 'Acme Home', storageMode: 'encrypted' },
                    team: { teamId: 'team-acme', name: 'Acme Platform', logo: null, accentSeed: 'team-acme' },
                    role: 'member', historyAccess: 'from_membership', state: 'active',
                    expiresAt: 1234, recipientEmailMask: 'a•••@example.com',
                },
            };
        },
        approvalsCreate: async ({ request }) => {
            prepared = request;
            return { artifactId: 'approval-1' };
        },
    }));
    expect(await executor.execute('approval.request.create', {
        actionId: 'teams.invitations.accept', actionArgs: { v: 1, token: bearer },
        summary: 'Accept invitation', createdBy: { surface: 'system' },
    }, { surface: 'mcp', authority: 'present_user', serverId: homeId,
        runtimeAccountId: 'account-1', actionRequestId: 'request-invitation-1', actionCaller: { kind: 'host' },
    })).toMatchObject({ ok: true, result: { artifactId: 'approval-1' } });
    const invitation = ApprovalRequestV2Schema.parse(prepared);
    expect(JSON.stringify(invitation)).not.toContain(bearer);
    const request = daemonApprovalRequest();
    return withApiAdmission({
        ...request,
        actionId: 'teams.invitations.accept',
        // Missing stored presentation models an incomplete bearer-only request.
        actionArgs: includePreview ? invitation.actionArgs : { v: 1, token: bearer },
        summary: 'Accept invitation',
        executionOriginV1: {
            ...request.executionOriginV1,
            actionId: 'teams.invitations.accept',
        },
        ...(includePreview ? { preview: invitation.preview } : {}),
    });
}

function daemonApprovalRequest(): ApprovalRequestV2 {
    return withApiAdmission({
        v: 2,
        status: 'open',
        createdAtMs: 1,
        updatedAtMs: 1,
        createdBy: { surface: 'system', sessionId: 'session-1' },
        requestedSurface: 'api',
        executionOriginV1: {
            v: 1,
            authority: 'account_automation',
            surface: 'api',
            caller: { kind: 'host' },
            serverId: 'local-A',
            serverIdentityId: 'srv_stable-home-a',
            accountId: 'account-1',
            principalId: 'principal-1',
            credentialId: 'credential-1',
            sessionId: 'session-1',
            machineId: 'machine-exact',
            target: { kind: 'session', sessionId: 'session-1' },
            actionId: 'session.archive',
            requestId: 'request-1',
        },
        // Title writes are Account-placed; this fixture exercises Session-daemon replay.
        actionId: 'session.archive',
        actionArgs: { sessionId: 'session-1' },
        summary: 'Archive session',
    });
}

function withApiAdmission(request: ApprovalRequestV2): ApprovalRequestV2 {
    // The daemon is the foreign verifier; keep its admitted API input signed by
    // the real protocol owner rather than bypassing UI origin currentness.
    const origin = request.executionOriginV1;
    if (!origin.machineId || !origin.target || !origin.serverIdentityId || !origin.accountId
        || !origin.principalId || !origin.credentialId) throw new Error('API admission fixture is incomplete');
    const authorization = {
        v: 1 as const,
        token: 'approval-invocation-authorization',
        binding: {
            serverIdentityId: origin.serverIdentityId, accountId: origin.accountId,
            // This foreign admission selected a same-Account daemon installation.
            custodianAccountId: origin.accountId, installationId: 'installation-exact',
            principalId: origin.principalId, credentialId: origin.credentialId,
            grant: API_TOKEN_FULL_GRANT_V1, machineId: origin.machineId, actionId: request.actionId,
            requestId: origin.requestId, target: origin.target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
                v: 1, requestId: origin.requestId, target: origin.target, input: StrictJsonValueSchema.parse(request.actionArgs),
            }),
        },
    };
    const key = installationKeyPairFixture(new Uint8Array(32).fill(9));
    return ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
        ...origin, externalActionExecutionAuthorization: authorization,
        externalActionInputSignature: signExternalActionApprovalInputV1({
            authorizationToken: authorization.token, actionId: request.actionId, target: origin.target,
            input: request.actionArgs, privateKey: key.secretKey,
        }),
    } });
}

function unplacedApiApprovalRequest(): ApprovalRequestV2 {
    const approval = daemonApprovalRequest();
    const { machineId: _machineId, externalActionExecutionAuthorization: _authorization,
        externalActionInputSignature: _signature, ...executionOriginV1 } = approval.executionOriginV1;
    return { ...approval, executionOriginV1 };
}

function localUiApprovalRequest(serverId = homeId): ApprovalRequestV2 {
    const approval = daemonApprovalRequest();
    return {
        ...approval,
        actionId: 'session.title.set',
        actionArgs: { sessionId: 'session-1', title: 'Current title' },
        summary: 'Set session title',
        requestedSurface: 'ui',
        executionOriginV1: {
            v: 1,
            authority: 'present_user',
            surface: 'ui',
            caller: { kind: 'host' },
            serverId,
            sessionId: 'session-1',
            target: { kind: 'session', sessionId: 'session-1' },
            actionId: 'session.title.set',
            requestId: 'request-ui-1',
        },
    };
}

function approvalArtifact(serverId?: string): Pick<DecryptedArtifact, 'id' | 'header'> {
    return {
        id: 'approval-1',
        header: {
            title: null,
            ...(serverId ? { serverId } : {}),
        },
    };
}

describe('ApprovalPromptCard', () => {
    beforeEach(async () => {
        webLocks = installWebLockManagerMock();
        await home.reset();
        homeId = await home.addHome({ name: 'Home A', serverUrl: 'https://approval-home-a.example',
            serverIdentityId: 'srv_stable-home-a', accountId: 'account-1', currentAccount: true });
        // Replay first admits the exact daemon's custody from its Home's genuine machine census.
        const machineRow = { ...createPlainMachineRowFixture({ id: 'machine-exact', accountId: 'account-1' }),
            installationId: 'installation-exact' };
        home.answer(homeId, 'GET /v1/machines', { body: [machineRow] });
        // The external Action transport reads its exact Machine by id (read-batch over this row).
        home.answer(homeId, 'GET /v1/machines/machine-exact', { body: { machine: machineRow } });
        headerHomeId = await home.addHome({ name: 'Header Home', serverUrl: 'https://approval-header.example',
            serverIdentityId: 'srv_stable-home-b', accountId: 'account-1', active: false });
        v1HomeId = await home.addHome({ name: 'V1 Home', serverUrl: 'https://approval-v1.example',
            accountId: 'account-1', active: false });
        storage.setState({ sessions: { 'session-1': createSessionFixture({ id: 'session-1', serverId: homeId }) } });
        daemonRpc.mockReset();
        daemonRpc.mockResolvedValue({ ok: true, result: { status: 'executed' } });
        runtimePermissionDecisionSpy.mockClear();
        routerPushSpy.mockClear();
    });
    afterEach(async () => {
        standardCleanup();
        await home.reset();
        storage.setState(initialState, true);
        webLocks?.restore();
        webLocks = undefined;
    });

    async function renderCard(approval: ApprovalRequest, options: Readonly<{
        serverId?: string; header?: boolean; chrome?: 'inline'; location?: { kind: 'top'; messageId: string; seq: number };
        toolOutput?: string; settledPresentation?: 'line';
    }> = {}) {
        const serverId = options.serverId ?? homeId;
        await seedApproval(approval, serverId);
        return renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(options.header === false ? undefined : serverId)}
            approval={approval} sessionId="session-1" canApprove chrome={options.chrome} location={options.location}
            toolOutput={options.toolOutput} settledPresentation={options.settledPresentation}
        />, createApprovalTestSource());
    }

    it('reviews an open file change over the transcript without leaving its editor', async () => {
        const base = daemonApprovalRequest();
        const actionId = 'file.editor.save';
        const approval = ApprovalRequestV2Schema.parse({ ...base, actionId, actionArgs: { tabId: 'file:src/main.ts' },
            executionOriginV1: { ...base.executionOriginV1, actionId }, summary: 'Save draft',
            preview: { fileEditorReview: { path: 'src/main.ts', baseHash: 'disk', draftDigest: 'a'.repeat(64) } } });
        const screen = await renderCard(approval);
        await screen.pressByTestIdAsync('approval-prompt-approve');
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ artifactId: 'approval-1', serverId: homeId }),
            chrome: expect.objectContaining({ phonePresentation: 'sheet' }),
        }));
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(readApproval()).toMatchObject({ status: 'open' });
        expect(readApproval()).not.toHaveProperty('decision');
    });


    it.each(['projects.compute.exec', 'projects.script.run'] as const)('shows the saved worker and source checkout for %s after preferences change', async actionId => {
        const source = createMachineFixture({ id: 'checkout-source', metadata: createMachineMetadataFixture({ displayName: 'Source laptop' }) });
        const worker = createMachineFixture({ id: 'saved-worker', metadata: createMachineMetadataFixture({ displayName: 'Saved build worker' }) });
        storage.getState().applyMachines([source, worker], true, { sourceServerId: homeId });
        const workspace = { serverId: homeId, machineId: source.id, workspaceId: 'checkout', rootPath: '/work/repo' };
        const address = { serverId: homeId, refId: workspace.workspaceId };
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { openWorkspaceExecutionConfigClient } = await import('@/sync/api/workspaces/workspaceExecutionConfigClient');
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        const preferences = await openWorkspaceExecutionConfigClient(account, 'identity');
        if ('status' in preferences) throw new Error(`Workspace preferences are ${preferences.status}`);
        const primary = { ...createDefaultWorkspaceExecutionSettingsV1(), allowAdHoc: true };
        const enabled = { ...primary, enabled: true as const, destination: { kind: 'machine' as const, machineId: worker.id } };
        home.answer(homeId, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 1, content: { t: 'plain', v: enabled } } });
        const selected = await preferences.get({ workspace: address });
        if (selected.status !== 'ready' || selected.preference.destination?.kind !== 'machine') throw new Error('Expected the saved worker preference');
        const prior = localUiApprovalRequest(homeId);
        const actionArgs = actionId === 'projects.compute.exec'
            ? { workspace, executable: 'tool', argv: [], cwd: workspace.rootPath }
            : { workspace, selection: { kind: 'named', name: 'check' } };
        const approval = ApprovalRequestV2Schema.parse({ ...prior, actionId,
            actionArgs,
            executionOriginV1: buildApprovalExecutionOriginV1({
                actionId, input: actionArgs, targetSessionId: null,
                context: { serverId: homeId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    executionRunTargetMachineId: selected.preference.destination.machineId, actionRequestId: 'project-command-review' },
            }),
        });
        await seedApproval(approval);
        home.answer(homeId, '/v1/projects/execution/config/read', { body: { status: 'present', revision: 2, content: { t: 'plain', v: primary } } });
        expect(await preferences.get({ workspace: address })).toMatchObject({ status: 'ready', revision: 2, preference: { enabled: false } });
        const { ApprovalDetailScreen } = await import('@/components/approvals/ApprovalDetailScreen');
        const prompt = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)} approval={readApproval()} sessionId="session-1" canApprove
        />, createApprovalTestSource());
        const review = await renderScreen(<ApprovalDetailScreen artifactId="approval-1" serverId={homeId} />);
        expect(prompt.getTextContent()).toContain('Saved build worker');
        const copy = 'A fresh copy of Source laptop’s checkout. Nothing copies back.';
        expect(prompt.getTextContent()).toContain(copy);
        await vi.waitFor(() => {
            expect(review.getTextContent()).toContain('Saved build worker');
            expect(review.getTextContent()).toContain(copy);
        });
    });

    it('withdraws from the mounted Home when the saved Home also has that approval', async () => {
        const saved = localUiApprovalRequest(homeId);
        const approval = ApprovalRequestV2Schema.parse({
            ...saved, executionOriginV1: { ...saved.executionOriginV1, accountId: 'account-1' },
        });
        await seedApproval(approval, homeId);
        await seedApproval(approval, headerHomeId);
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)}
            approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, { ...createApprovalTestSource(), serverId: headerHomeId });

        await screen.pressByTestIdAsync('approval-prompt-reject');

        await vi.waitFor(() => expect(readApproval(headerHomeId).status).toBe('canceled'));
        expect(readApproval(homeId).status).toBe('open');
    });

    it('opens the tool in the mounted Home from the composer permission card', async () => {
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        const screen = await renderWithSessionTranscriptSource(<AgentInputPermissionRequests
            sessionId="session-1" serverId={headerHomeId}
            permissionRequests={[{ id: 'tool-permission', kind: 'permission', tool: 'FixtureTool', arguments: {}, createdAt: null }]}
            permissionLocationsById={new Map([['tool-permission', { kind: 'top', messageId: 'tool-message', seq: 7 }]])}
            metadata={null} canApprovePermissions maxHeightPx={200}
            onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}}
        />, { ...createApprovalTestSource(), serverId: headerHomeId });

        await screen.pressByTestIdAsync('permission-prompt-view-tool');

        expect(routerPushSpy).toHaveBeenCalledWith(
            `/session/session-1?serverId=${encodeURIComponent(headerHomeId)}&jumpSeq=7`,
        );
    });

    it('recomputes the card and resend state only for the approval being answered', async () => {
        const { decideApprovalHere } = await import('@/sync/domains/artifacts/approvalsDecidingHere');
        const { useApprovalResultResend } = await import('@/components/approvals/useApprovalResultResend');
        const artifact = approvalArtifact(homeId);
        const approval = localUiApprovalRequest();
        const cardCommits = vi.fn();
        const resendCommits = vi.fn();
        function Resend() {
            useApprovalResultResend({
                artifactId: artifact.id, request: approval, serverId: homeId,
                delivery: undefined, allowed: false, decide: async () => false,
            });
            return null;
        }
        await renderWithSessionTranscriptSource(<>
            <React.Profiler id="approval-card" onRender={cardCommits}>
                <ApprovalPromptCard artifact={artifact} approval={approval} sessionId="session-1" canApprove />
            </React.Profiler>
            <React.Profiler id="approval-resend" onRender={resendCommits}><Resend /></React.Profiler>
        </>, createApprovalTestSource());

        async function answerAndCount(artifactId: string) {
            cardCommits.mockClear();
            resendCommits.mockClear();
            let finish = () => {};
            const effect = new Promise<boolean>(resolve => { finish = () => resolve(true); });
            let decision: Promise<boolean> | undefined;
            await act(async () => { decision = decideApprovalHere(artifactId, 'approve', () => effect); });
            await act(async () => { finish(); await decision; });
            return { card: cardCommits.mock.calls.length, resend: resendCommits.mock.calls.length };
        }

        expect(await answerAndCount(artifact.id)).toEqual({ card: 2, resend: 2 });
        expect(await answerAndCount('another-session-approval')).toEqual({ card: 0, resend: 0 });
    });

    describe('for a deployment an Agent asks for', () => {
        const environmentId = 'cenvironmentrawid00000001';
        const targetLinkId = 'link-1';

        /** The Home's own answers: the Environment, its Project, its live version and the Domain that serves it. */
        async function answerEnvironment() {
            const { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 }
                = await import('@happier-dev/deployments/testing/v1');
            const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
            const { DeploymentDomainHeaderV1Schema } = await import('@happier-dev/protocol/deployments/deploymentDomainV1');
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const base = createDeploymentEnvironmentDetailV1();
            const environment = { ...base.environment, id: environmentId, serverId: 'srv_stable-home-a', contentArtifactId: 'art-environment',
                runtimeTargetLinkId: targetLinkId, projectSourceId: 'source-app' };
            const receiptFixture = createDeploymentReceiptDetailV1();
            const receipt = { ...receiptFixture.deployment, id: 'deployment-live', environmentId, targetLinkId, contentArtifactId: 'art-receipt' };
            const link = createDeploymentTargetLinkHeaderV1({ id: targetLinkId, environmentId, targetKind: 'ownServer',
                machines: ['machine-exact'], activeDeploymentId: receipt.id, members: [{ machineId: 'machine-exact', installationId: 'installation-exact', state: 'active' }] });
            const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'domain-1', environmentId, targetLinkId, revision: 1, state: 'active',
                contentArtifactId: 'art-domain', contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account-1',
                createdAtMs: 1, updatedAtMs: 1, placements: [] });
            const writer = await captureLazyActionAccountContext(homeId);
            try {
                await writer.createArtifactDocument({ artifactId: 'art-environment',
                    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
                    body: JSON.stringify({ ...base.content, name: 'Production' }) });
                await writer.createArtifactDocument({ artifactId: 'art-receipt',
                    header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Build' }, body: JSON.stringify(receiptFixture.content) });
                await writer.createArtifactDocument({ artifactId: 'art-domain', header: { kind: 'deployment-domain.v1', title: 'shop.example.test' },
                    body: JSON.stringify({ hostname: 'shop.example.test', target: { service: 'app', containerPort: 3000 } }) });
            } finally {
                writer.dispose();
            }
            const machine = createMachineFixture({ id: 'machine-exact', metadata: { displayName: 'Studio server', host: 'studio.local',
                platform: 'linux', happyCliVersion: '0.0.0-test', happyHomeDir: '/h', homeDir: '/h' } });
            storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [homeId]: [machine] },
                machineListStatusByServerId: { [homeId]: 'idle' } });
            const path = `/v1/deployments/environments/${environmentId}`;
            home.answer(homeId, `GET ${path}`, { body: { ok: true, environment, targetLinks: [link] } });
            home.answer(homeId, `GET ${path}/domains`, { body: { ok: true, environmentId, revision: 1, domains: [domain], nextCursor: null } });
            home.answer(homeId, `GET /v1/deployments/receipts/${receipt.id}`, { body: { ok: true, deployment: receipt, cancellable: false } });
            home.answer(homeId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: { id: 'source-app', revision: 1,
                name: 'Library', audience: [], owner: { kind: 'account', accountId: 'account-1' }, createdByAccountId: 'account-1' } } });
        }

        it.each([
            ['deployments.deploy', undefined],
            ['deployments.rollback', 'restoreBackup'],
        ] as const)('says for %s which Project, version, computer and address it changes, by name', async (actionId, rollbackData) => {
            await answerEnvironment();
            const machineReview = { inspection: 'complete', risks: [], services: [],
                target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } };
            const actionArgs = { serverId: homeId, environmentId, expectedRevision: 3, requestKey: 'request-key-1',
                deploymentId: 'cdeploymentrawid000000001' };
            const screen = await renderCard(ApprovalRequestSchema.parse({ ...approvalRequest(), actionId, actionArgs, summary: 'Change Production',
                preview: { actionId, actionArgs, summary: 'Change Production', deploymentReview: { ...machineReview,
                    environment: { id: environmentId, name: 'Production' },
                    revision: { kind: 'repository', sha: 'a'.repeat(40) },
                    replaces: { deploymentId: 'deployment-live', revision: { kind: 'repository', sha: 'b'.repeat(40) } },
                    ...(rollbackData ? { rollbackData } : {}),
                    runtimeMachines: [{ machineId: 'machine-exact', review: machineReview }] } } }), { chrome: 'inline' });
            // Details is still folded: this is what stands beside Approve.
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('shop.example.test'));
            const facts = screen.getTextContent();
            for (const fact of ['Library', 'aaaaaaa', 'projects.deployments.review.replacesNote', 'Studio server',
                ...(rollbackData ? ['projects.deployments.review.rollbackDataRestored'] : [])]) expect(facts).toContain(fact);
            // The exact ids stay for whoever needs them, one press away.
            expect(screen.getTextContent()).not.toContain(environmentId);
            await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
            expect(screen.getTextContent()).toContain(environmentId);
        });

        it.each([
            ['deployments.domains.add', { domainId: 'cdomainrawid0000000000001', targetLinkId, expectedTargetLinkRevision: 1, requestKey: 'request-key-1',
                content: { hostname: 'new.example.test', target: { service: 'app', containerPort: 3000 } } }],
            ['deployments.backups.restore', { mode: 'prepare', machineId: 'machine-exact', installationId: 'installation-exact', targetLinkId,
                deploymentId: 'cdeploymentrawid000000001', source: { kind: 'repository', snapshotId: 'snapshot', backupOperationId: 'backup' } }],
        ] as const)('names the Project and Environment %s changes', async (actionId, input) => {
            await answerEnvironment();
            const actionArgs = { serverId: homeId, environmentId, expectedRevision: 3, ...input };
            const screen = await renderCard(ApprovalRequestSchema.parse({ ...approvalRequest(), actionId, actionArgs, summary: 'Change Production',
                preview: { actionId, actionArgs, summary: 'Change Production' } }), { chrome: 'inline' });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('shop.example.test'));
            for (const fact of ['Library', 'Production']) expect(screen.getTextContent()).toContain(fact);
            expect(screen.getTextContent()).not.toContain(environmentId);
            for (const id of ['approvals.details-disclosure', 'approvals.technical-details']) await expandDisclosureAsync(screen.findAllByTestId(id));
            expect(screen.getTextContent()).toContain(environmentId);
        });
    });

    it.each([['preauthorized', 'Preauthorized', false], ['none', 'None', false], ['preauthorized', 'Preauthorized', true]] as const)(
        'says beside Approve which administrator access a new machine gets (%s, %s, from a preset: %s)', async (adminAccessAtCreation, words, fromPreset) => {
        const actionId = 'machines.managed.acquire' as const;
        const enrollmentIdentity = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation };
        const actionArgs = fromPreset ? { selection: { kind: 'preset', homeId, id: 'preset', revision: 1 },
            presetContentOverride: { content: { t: 'plain', v: { enrollmentIdentity } } } }
            : { selection: { kind: 'one-off', homeId, launch: {
                provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Build box', choices: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }, enrollmentIdentity };
        const base = daemonApprovalRequest();
        const screen = await renderCard(withApiAdmission({ ...base, actionId, actionArgs, executionOriginV1: { ...base.executionOriginV1, actionId },
            summary: 'Create managed machine', preview: { actionId, actionArgs, summary: 'Create managed machine' } }), { chrome: 'inline' });
        // Details is still folded: approving here also answers the step that sets this access.
        expect(screen.getTextContent()).toContain(`Administrator access ${words}`);
    });

    it('uses the Action title in the Session private-entry tray', async () => {
        const action = getActionSpec(SECRET_REQUEST_ACTION_ID_V1);
        const actionArgs = { purpose: 'Read an authorized test value', delivery: { kind: 'session_commands', variable: 'TEST_VALUE' } };
        const summary = buildApprovalPreviewSummary(action, actionArgs);
        const request = ApprovalRequestSchema.parse({
            ...approvalRequest(),
            actionId: action.id,
            actionArgs,
            summary,
            preview: { summary },
        });
        await seedApproval(request);
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)}
            approval={request} sessionId="session-1" canApprove confidentialTray={{ serverId: homeId }}
        />, createApprovalTestSource());
        expect(screen.getTextContent()).toContain(action.title);
        expect(screen.getTextContent()).not.toContain(summary);
    });

    it('shows the admitted approval profile on an ordinary held send', async () => {
        const { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } = await import('@happier-dev/protocol/actions/approvalProfiles');
        const request = ApprovalRequestSchema.parse({
            ...approvalRequest(),
            actionId: 'session.message.send',
            actionArgs: { sessionId: 'session-1', message: 'Send the requested update' },
            preview: { summary: 'Send the requested update' },
            approval: { result: 'required', profile: {
                status: 'available', requestedId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
            } },
        });
        const screen = await renderCard(request);
        expect(screen.getTextContent()).toContain('approvalProfilePage.externalRestrictedTitle');
        const ordinary = await renderCard({ ...request, approval: { result: 'required' } }, { serverId: headerHomeId });
        expect(ordinary.getTextContent()).not.toContain('approvalProfilePage.externalRestrictedTitle');
    });

    const WORKFLOW_RUN_ID = '00000000-0000-4000-8000-000000000001';
    const workflowApprovalRequest = (recorded: object) => {
        const base = daemonApprovalRequest();
        return ApprovalRequestV2Schema.parse({ ...base, requestedSurface: 'agent', executionOriginV1: {
            v: 1, authority: 'account_automation', surface: 'agent', serverId: 'local-A', serverIdentityId: 'srv_stable-home-a',
            accountId: 'account-1', sessionId: 'session-1',
            machineId: 'machine-exact', target: base.executionOriginV1.target, actionId: base.actionId, requestId: 'request-1',
            caller: { kind: 'workflowRun', runId: WORKFLOW_RUN_ID,
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
            approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, ...recorded,
        } });
    };

    it('says why a Workflow request asks, from the reason its Run recorded, and nothing without one', async () => {
        const held = await renderCard(workflowApprovalRequest({ approvalProfileSource: 'trigger' }));
        // This device can't read the Run here, so the sentence offers no link.
        await vi.waitFor(() => expect(held.getTextContent()).toContain('workflows.triggers.guided.profile.stranger.asking'));
        expect(held.findByTestId('approval-prompt-reason-change')).toBeNull();

        const unrecorded = await renderCard(workflowApprovalRequest({}), { serverId: headerHomeId });
        expect(unrecorded.getTextContent()).not.toContain('guided.profile.');
    });

    it.each([
        { who: 'its owner', ownerAccountId: 'account-1', opens: true },
        // Only the trigger's owner can change it, so nobody else gets a link that ends in a refusal.
        { who: 'another Account', ownerAccountId: 'account-2', opens: false },
    ])('says the trigger asks first, and opens it for $who: $opens', async ({ ownerAccountId, opens }) => {
        storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
        const previous = getAppliedActiveServerSnapshot();
        const available = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        onTestFinished(() => publishAppliedActiveServerSnapshot(previous, available));
        // The Run row as the Run list answers it: a pull request trigger is recorded as a conversation with its trigger.
        storage.getState().applyWorkflowRunListPage({ windowId: 'all', mode: 'replace', nextCursor: null, metadataByRunId: {},
            runs: [createWorkflowRunSummaryFixture({ id: WORKFLOW_RUN_ID, ownerAccountId, origin: { kind: 'automation',
                automationId: 'automation-1', cause: { kind: 'conversation', triggerId: AutomationTriggerIdSchema.parse('trigger-1'),
                    occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs'), occurredAt: 1_800_000_000_000 } } })] });
        const held = await renderCard(workflowApprovalRequest({ approvalProfileSource: 'trigger' }));
        await vi.waitFor(() => expect(held.getTextContent()).toContain('workflows.triggers.guided.profile.stranger.asking'), { timeout: 10_000 });
        if (!opens) {
            expect(held.findByTestId('approval-prompt-reason-change')).toBeNull();
            return;
        }
        // Read aloud on its own, the link still says what it changes.
        expect(held.findByTestId('approval-prompt-reason-change')?.props.accessibilityLabel).toBe('workflows.triggers.guided.profile.applies.changeTriggerLabel');
        await held.pressByTestIdAsync('approval-prompt-reason-change');
        expect(String(routerPushSpy.mock.lastCall?.[0])).toContain('triggerId=trigger-1');
    });

    function preparedMachinePetApproval(): ApprovalRequest {
        return ApprovalRequestSchema.parse({
            ...approvalRequest(),
            actionId: 'pet.import',
            actionArgs: { source: { kind: 'machine', machineId: 'machine-exact', sourceKey: 'pet:prepared-rust-logo' } },
            summary: 'Add to my pets',
            preview: {
                validation: {
                    ok: true, packageFormat: 'codex-compatible-atlas-v1',
                    manifest: { id: 'rust-logo', displayName: 'Rust Logo', description: 'Rust gear', spritesheetPath: 'spritesheet.webp' },
                    spritesheetPath: '/home/happier/pet-runs/preview/spritesheet.webp', mediaType: 'image/webp',
                    width: 1536, height: 1872, digest: `sha256:${'a'.repeat(64)}`, sizeBytes: 518400,
                },
                previewHandle: { kind: 'daemonSourceKey', sourceKey: 'pet:prepared-rust-logo' },
            },
        });
    }

    it('titles and summarises a Home group request in the tray exactly as its approval page does', async () => {
        // Design owner ruling: the tray card reads the page's title, its summary line, then the first fact.
        const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { resolveApprovalRequestTitle } = await import('@/components/approvals/approvalRequestTitle');
        const { readApprovalPreviewSummary } = await import('@/components/approvals/actionApprovalPresentation');
        const actionId = 'home.hub.layout.update';
        const actionArgs = getActionSpec(actionId).inputSchema.parse({ intent: { kind: 'group_create', groupId: 'group-1',
            instanceIds: ['widget-1'], title: 'W28 label group' } });
        const base = localUiApprovalRequest();
        const approval = ApprovalRequestSchema.parse({ ...base, actionId, actionArgs, summary: 'Customize Home',
            preview: { summary: 'Customize Home.' },
            executionOriginV1: { ...base.executionOriginV1, actionId } });
        const pageTitle = resolveApprovalRequestTitle({ storedTitle: 'Customize Home', actionId, actionArgs,
            status: 'open', preview: approval.preview }).title;
        const pageSummary = readApprovalPreviewSummary(approval.preview, approval, undefined, [t('common.unavailable')]);
        expect(pageTitle).not.toBe(getActionSpec(actionId).title);
        const screen = await renderCard(approval, { chrome: 'inline' });
        expect(screen.getTextContent()).toContain(pageTitle);
        expect(screen.getTextContent()).toContain(pageSummary);
    });

    it('shows the prepared Machine pet in the Session approval before allowing Add', async () => {
        const screen = await renderCard(preparedMachinePetApproval(), { chrome: 'inline' });
        expect(screen.getTextContent()).toContain('Rust Logo');
        expect(screen.getTextContent()).toContain('settingsPets.store.checkedAll');
        expect(screen.getTextContent()).toContain('settingsPets.store.add');
        expect(screen.findByTestId('approval-prompt-card-facts')).toBeNull();
    });

    it('keeps a Machine pet refusal in the composer attention owner without a second transcript card', () => {
        const approval = ApprovalRequestSchema.parse({
            ...preparedMachinePetApproval(),
            status: 'failed',
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 3, ok: false, errorCode: 'feature_disabled', error: 'feature_disabled' },
        });
        expect(COMPOSER_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval))).toBe(true);
        expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval))).toBe(false);
    });

    it('shows the immutable proposed passage and reason before posting a document suggestion', async () => {
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const screen = await renderCard({ ...approvalRequest(), actionId: 'doc.edit.propose', actionArgs: {
            target: { ref: { kind: 'doc', artifactId: 'doc-private', serverId: homeId }, revision,
                range: { start: 0, end: 8 }, quote: 'Old text' },
            baseRevision: revision, before: 'Old text', after: 'Revised passage', reason: 'Clarify the opening hours',
            discussionRef: { serverId: homeId, discussionId: 'thread-private' }, localId: 'suggestion-private',
        } });
        expect(screen.findByTestId('approval-prompt-doc-edit-proposal.diff')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Clarify the opening hours');
        expect(screen.getTextContent()).toContain('Revised passage');
        expect(screen.getTextContent()).not.toContain('thread-private');
        expect(screen.getTextContent()).not.toContain('suggestion-private');
        expect(screen.findByTestId('approval-prompt-reject')).not.toBeNull();
    });

    it('denies decisions when the source withholds actions even if interaction props permit approval', async () => {
        const approval = localUiApprovalRequest();
        await seedApproval(approval);
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1" canApprove
        />, createTestSessionTranscriptSource({ interaction: { canSendMessages: true, canApprovePermissions: true } }));
        expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
        expect(screen.findByTestId('approval-prompt-reject')).toBeNull();
        expect(screen.getTextContent()).toContain('session.sharing.permissionApprovalsDisabledTitle');
        expect(readApproval().status).toBe('open');
        expect(home.requestsFor('/v1/artifacts/approval-1').filter(request => request.input !== null)).toEqual([]);
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    describe('the permission a Run start asks for', () => {
        /** The real executor parses the Agent's call and stores the request; only storage is a boundary. */
        async function storedRunStart(actionId: 'subagents.delegate.start' | 'subagents.plan.start', permissionMode?: string): Promise<ApprovalRequestV2> {
            const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
            let stored: ApprovalRequestV2 | null = null;
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'approval-1' }; },
                // What the calling Machine reads about its own Session before any start it asks for.
                resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                  baseline: { machineId: 'machine-exact', directory: '/repo', configuration: { permissionMode: 'yolo',
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } },
                  ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'yolo' }),
            }));
            expect(await executor.execute(actionId, { backendTargetKeys: ['agent:claude'], instructions: 'Summarise the release notes',
                ...(permissionMode === undefined ? {} : { permissionMode }) }, {
                serverId: homeId, runtimeAccountId: 'account-1', surface: 'agent', authority: 'account_automation',
                actionRequestId: 'run-start-permission', defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-exact',
                callerPermissionMode: 'yolo', actionCaller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
            })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            return stored!;
        }

        it.each([
            ['subagents.delegate.start', 'read_only', 'agentInput.permissionMode.readOnly', 'agentInput.permissionMode.readOnlyDescription'],
            ['subagents.delegate.start', 'auto', 'agentInput.permissionMode.safeYolo', 'agentInput.permissionMode.safeYoloDescription'],
            ['subagents.delegate.start', 'safe-yolo', 'agentInput.permissionMode.safeYolo', 'agentInput.permissionMode.safeYoloDescription'],
            ['subagents.delegate.start', 'no_tools', 'llmTaskRunner.permission.no_tools', null],
            // Left out: the start itself records the one it always runs with.
            ['subagents.plan.start', undefined, 'agentInput.permissionMode.readOnly', 'agentInput.permissionMode.readOnlyDescription'],
        ] as const)('%s with %s: the card says the permission and its limit before Details', async (actionId, asked, label, note) => {
            const approval = await storedRunStart(actionId, asked);
            const screen = await renderCard(approval, { chrome: 'inline' });
            const shut = screen.getTextContent();
            expect(shut).toContain(t(label));
            if (note) expect(shut.indexOf(t(note))).toBeGreaterThan(-1);
            else expect(shut).not.toContain(t('agentInput.permissionMode.readOnlyDescription'));
            expect(shut.indexOf(t(note ?? label))).toBeLessThan(shut.indexOf(t('approvals.details')));
            expect(shut).not.toContain('Summarise the release notes');
            expect(screen.findByTestId('approval-prompt-approve')).not.toBeNull();
            await screen.unmount();
        });
    });

    describe('the settled receipt of where an approved call\'s result went', () => {
        /** The real executor creates, decides, executes and stores the delivery receipt; only storage and Session IO are boundaries. */
        async function producerSettledApproval(status: 'held' | 'rejected' | 'outcomeUnknown' | 'accepted', refusedByHome = false): Promise<ApprovalRequestV2> {
            const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
            const { materializeActionRequestAttributionV1 } = await import('@happier-dev/protocol/actions/actionRequestAttributionV1');
            const { isApprovalExecutionOriginCurrentForAccountContext } = await import('@/sync/ops/actions/defaultActionExecutor');
            let stored: ApprovalRequestV2 | null = null;
            const executor = createActionExecutor({
                approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'approval-1' }; },
                approvalsGet: async () => stored,
                approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
                isApprovalExecutionOriginCurrent: async ({ origin, reportStale }) => isApprovalExecutionOriginCurrentForAccountContext({
                    origin, accountServerId: homeId, accountId: 'account-1', reportStale }),
                sessionStateFieldSet: async () => ({ ok: true }),
                // The Home answers this before it forwards a call to a computer that just went offline.
                ...(refusedByHome ? { approvalRequestOutcomePublication: async () => { throw createRpcCallError({ error: 'Forbidden',
                    errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false, failureCause: { phase: 'rpc.admission.machine',
                        errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 } }); } } : {}),
                sessionSendMessage: async ({ localId }) => status === 'held'
                    ? { status, localId: localId!, code: 'session_input_target_unavailable', failureCause: {
                        phase: 'session.input.admission', errorClass: 'Error', errorCode: 'held_by_person', httpStatus: null } }
                    : status === 'rejected' ? { status, code: 'session_input_target_unavailable', effectAttempted: false }
                        : status === 'outcomeUnknown' ? { status, localId: localId!, code: 'session_input_settlement_outcome_unknown' }
                            : { status, localId: localId! },
            });
            // A running Session knows its Home's identity, and the deciding app compares it before sending anything.
            const context = { serverId: homeId, serverIdentityId: 'srv_stable-home-a', runtimeAccountId: 'account-1' };
            expect(await executor.execute('session.title.set', { title: 'Review the API' }, {
                ...context, surface: 'agent', authority: 'account_automation', actionRequestId: `card-delivery-${status}`,
                defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-exact',
                actionCaller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                actionRequestAttributionV1: materializeActionRequestAttributionV1({ requestRef: 'person-input',
                    requester: { serverId: 'srv_stable-home-a', accountId: 'account-1' },
                    persona: { serverId: 'srv_stable-home-a', sessionId: 'session-1' }, origin: null }),
                actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
                    'session.title.set': { approvalRequiredSurfaces: ['agent'] } } }),
            })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            expect(await executor.execute('approval.request.decide', { artifactId: 'approval-1', decision: 'approve' }, {
                ...context, surface: 'ui', authority: 'present_user',
            })).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status } } });
            // The asking call's position in its Session's transcript, as an Agent's tool call records it.
            return ApprovalRequestV2Schema.parse({ ...stored!, origin: { kind: 'transcript_tool_call', sessionId: 'session-1', toolCallId: 'call-1' } });
        }

        it.each([
            ['held', 'session.askRecord.waitsForResume', 'errors.sessionHeldByPerson'],
            ['rejected', 'session.askRecord.notSent', null],
            ['outcomeUnknown', 'approvals.answerUnsure', 'approvals.answerUnsureHint'],
        ] as const)('keeps a %s result\'s receipt on the card at its call, saying where it went', async (status, detail, reason) => {
            const approval = await producerSettledApproval(status);
            expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval))).toBe(true);
            const screen = await renderCard(approval, { chrome: 'inline' });
            const receipt = screen.findByTestId('approval-prompt-delivery');
            expect(receipt?.props.accessibilityLabel).toBe(t(detail));
            if (reason) expect(screen.getTextContent()).toContain(t(reason));
            else expect(screen.findByTestId('approval-prompt-delivery-reason')).not.toBeNull();
            expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
            await screen.unmount();
        });

        it.each(['rejected', 'outcomeUnknown'] as const)('sends only the answer again after %s: two quick presses are one, then the line says Sent', async status => {
            const approval = await producerSettledApproval(status);
            const answers: unknown[] = [];
            let settle!: () => void;
            const arrived = new Promise<void>(resolve => { settle = resolve; });
            daemonRpc.mockImplementation(async request => {
                answers.push(request);
                await arrived;
                return { ok: true, result: { ok: true, status: 'executed', execution: approval.execution,
                    delivery: { status: 'accepted', localId: 'approval-result:approval-1' } } };
            });
            const screen = await renderCard(approval, { chrome: 'inline' });
            const button = screen.findByTestId('approval-prompt-send-again')!;
            expect(button.props.accessibilityLabel).toBe(t('session.pendingMessages.actions.sendAgain'));
            await act(async () => { button.props.onPress(); button.props.onPress(); });
            settle();
            await vi.waitFor(() => expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel)
                .toBe(t('session.askRecord.sent')));
            expect(answers).toHaveLength(1);
            expect(answers).toEqual([expect.objectContaining({ method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED })]);
            expect(screen.findByTestId('approval-prompt-send-again')).toBeNull();
            expect(readApproval()).toMatchObject({ status: 'executed', execution: approval.execution });
            await screen.unmount();
        });

        it.each([
            ['machine_offline', 'session.machineOfflineNoticeTitle'],
            ['agent_signed_out', 'approvals.deliveryAgentSignedOut'],
        ] as const)('says it is still not sent, why (%s), and can be pressed again', async (errorCode, reason) => {
            const approval = await producerSettledApproval('rejected');
            daemonRpc.mockResolvedValue({ ok: true, result: { ok: true, status: 'executed', execution: approval.execution,
                delivery: { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false, failureCause: {
                    phase: 'approval.result.delivery', errorClass: 'Error', errorCode, httpStatus: null } } } });
            const screen = await renderCard(approval, { chrome: 'inline' });
            await screen.pressByTestIdAsync('approval-prompt-send-again');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(reason)));
            expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([expect.objectContaining({ method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED })]);
            expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel).toBe(t('session.askRecord.notSent'));
            expect(screen.findByTestId('approval-prompt-send-again')?.props.disabled).not.toBe(true);
            await screen.unmount();
        });

        it.each(['held', 'accepted'] as const)('offers no second send for a %s answer', async status => {
            const screen = await renderCard(await producerSettledApproval(status), { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-send-again')).toBeNull();
            await screen.unmount();
        });

        it('offers no second send to a viewer who may not decide here', async () => {
            const approval = await producerSettledApproval('rejected');
            await seedApproval(approval);
            const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard artifact={approvalArtifact(homeId)}
                approval={approval} sessionId="session-1" canApprove={false} canApprovePermissions={false} chrome="inline" />, createApprovalTestSource());
            expect(screen.findByTestId('approval-prompt-delivery')).not.toBeNull();
            expect(screen.findByTestId('approval-prompt-send-again')).toBeNull();
            await screen.unmount();
        });

        /** What the App that answered leaves in the record when it is closed right after the press. */
        async function leftBehind(state: 'executed' | 'rejected' | 'approved' | 'executing', options: Readonly<{ inApp?: boolean; withoutCall?: boolean; unsure?: boolean }> = {}) {
            const { delivery: _delivery, execution, ...settled } = await producerSettledApproval('accepted');
            const { origin, ...request } = settled;
            return ApprovalRequestV2Schema.parse({ ...request, ...(options.withoutCall ? {} : { origin }), status: state,
                ...(state === 'executed' ? { execution } : {}),
                ...(options.unsure ? { delivery: { status: 'outcomeUnknown', localId: 'approval-result:approval-1', code: 'session_input_settlement_outcome_unknown' } } : {}),
                ...(state === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: 2 } } : {}),
                ...(state === 'approved' || state === 'executing' ? { actionId: 'session.stop', actionArgs: { sessionId: 'session-1' },
                    executionOriginV1: { ...request.executionOriginV1, actionId: 'session.stop' } } : {}),
                ...(options.inApp ? { actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Set my name',
                    executionOriginV1: { ...request.executionOriginV1, actionId: 'account.name.set', target: undefined } } : {}) });
        }

        it.each([['executed', false, false], ['executed', true, false], ['rejected', false, false], ['rejected', true, false],
            // Closed while it was sending: the record keeps the doubt.
            ['executed', true, true], ['rejected', false, true], ['rejected', true, true]] as const)(
            'delivers the saved %s result (outside a tool call: %s, doubt recorded: %s)', async (state, withoutCall, unsure) => {
                const approval = await leftBehind(state, { withoutCall, unsure });
                const list = withoutCall ? COMPOSER_SETTLED_APPROVAL_PRESENTATIONS : TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS;
                expect(list.some(presents => presents(approval))).toBe(true);
                // The App that is still answering it says nothing yet.
                expect(COMPOSER_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval, true))).toBe(false);
                daemonRpc.mockResolvedValue({ ok: true, result: { ok: true, status: state, ...(approval.execution ? { execution: approval.execution } : {}),
                    delivery: { status: 'accepted', localId: 'approval-result:approval-1' } } });
                const screen = await renderCard(approval, { chrome: 'inline' });
                // What became of the request itself is said once, before the doubt about its answer.
                const text = screen.getTextContent();
                const outcome = formatApprovalStatusLabel(state);
                expect(text.split(outcome)).toHaveLength(2);
                // Only a Decline whose App closed before recording anything is sent by itself.
                if (state === 'executed' || unsure) {
                    expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel).toBe(t('approvals.answerUnsure'));
                    expect(text.indexOf(outcome)).toBeLessThan(text.indexOf(t('approvals.answerUnsureHint')));
                    await screen.pressByTestIdAsync('approval-prompt-send-again');
                }
                await vi.waitFor(() => expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel).toBe(t('session.askRecord.sent')));
                expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([expect.objectContaining({ method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED })]);
                expect(readApproval()).toMatchObject({ status: state, decision: { kind: state === 'rejected' ? 'reject' : 'approve' } });
                await screen.unmount();
            });

        it('asks nothing about a withdrawn request or one no Session waits for', async () => {
            const rejected = await leftBehind('rejected', { withoutCall: true });
            const canceled = ApprovalRequestV2Schema.parse({ ...rejected, status: 'canceled', decision: undefined });
            const direct = ApprovalRequestV2Schema.parse({ ...rejected, approval: { flow: 'blocking', result: 'required' } });
            for (const approval of [canceled, direct]) {
                expect(COMPOSER_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval))).toBe(false);
            }
        });

        it.each([[false, false], [true, false], [true, true]] as const)(
            'continues a saved approval once (in the App: %s, outside a tool call: %s)', async (inApp, withoutCall) => {
                const approval = await leftBehind('approved', { inApp, withoutCall });
                const list = withoutCall ? COMPOSER_SETTLED_APPROVAL_PRESENTATIONS : TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS;
                expect(list.some(presents => presents(approval))).toBe(true);
                // The computer claims, runs and records it before it answers.
                const done = ApprovalRequestV2Schema.parse({ ...approval, status: 'executed', updatedAtMs: 3, actionArgs: null,
                    execution: { executedAtMs: 3, ok: true, result: {} } });
                home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => {
                    const row = home.artifacts(homeId).read('approval-1')!;
                    return { respondAfter: Promise.resolve(home.artifacts(homeId).handle('/v1/artifacts/approval-1', { method: 'POST', body: JSON.stringify({
                        expectedHeaderVersion: row.headerVersion, expectedBodyVersion: row.bodyVersion,
                        header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(done)),
                        body: encodePlainArtifactStoredContent({ body: JSON.stringify(done) }) }) })).then(() => {}),
                    body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                        requestId: ExternalActionRequestEnvelopeV1Schema.parse(body).requestId,
                        execution: { ok: true, result: { status: 'executed', execution: done.execution } } }) };
                } });
                home.answer(homeId, '/v1/account/profile', { body: { name: 'Captain', firstName: 'Captain', lastName: null, timestamp: 10 } });
                const screen = await renderCard(approval, { chrome: 'inline' });
                expect(screen.getTextContent()).toContain(t('approvals.approvedNotStarted'));
                expect(screen.findByTestId('approval-prompt-reject') !== null).toBe(inApp);
                const continueApproval = screen.findByTestId(inApp ? 'approval-prompt-approve' : 'approval-prompt-retry')!;
                await act(async () => { continueApproval.props.onPress(); continueApproval.props.onPress(); });
                if (inApp) {
                    await vi.waitFor(() => expect(readApproval().status).toBe('executed'));
                    expect(home.requestsFor('/v1/account/profile').filter(request => request.input !== null)).toHaveLength(1);
                } else await vi.waitFor(() => expect(home.requestsFor('/v1/actions/approval.request.decide').map(({ input }) => input))
                    .toEqual([expect.objectContaining({ input: expect.objectContaining({ artifactId: 'approval-1', decision: 'approve' }) })]));
                await screen.unmount();
            });

        it('never says a second opinion it can post again has not started', async () => {
            const { executionOriginV1 } = await leftBehind('approved', { inApp: true });
            const opinion = createApprovedSecondOpinionFixture();
            const approval = ApprovalRequestV2Schema.parse({ ...opinion, executionOriginV1: { ...opinion.executionOriginV1,
                accountId: executionOriginV1.accountId, serverId: executionOriginV1.serverId, serverIdentityId: executionOriginV1.serverIdentityId } });
            const screen = await renderCard(approval, { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-approve')).not.toBeNull();
            expect(screen.getTextContent()).not.toContain(t('approvals.approvedNotStarted'));
            expect(screen.getTextContent()).toContain(t('errors.scmOutcomeUnknown'));
            await screen.unmount();
        });

        it.each([
            ['offline', {}, false],
            ['asleep', { managedInputRuntime: { state: 'asleep', nativeReady: false, wakeState: 'asleep' } }, false],
            ['deleted', { revokedAt: 2 }, true],
            ['replaced', { revokedAt: 2, replacedByMachineId: 'machine-next', replacedAt: 2 }, false],
            ['another Home', { revokedAt: 2 }, false],
            ['without a computer', { revokedAt: 2 }, false],
        ] as const)('shows which approved requests can still run when the placed computer is %s', async (state, change, deleted) => {
            const approval = await leftBehind('approved', { inApp: state === 'without a computer' });
            storage.getState().applyMachines([createMachineFixture({ id: 'machine-exact', active: false, ...change })],
                true, { sourceServerId: state === 'another Home' ? 'another-home' : homeId });
            const screen = await renderCard(approval, { chrome: 'inline' });
            const control = state === 'without a computer' ? 'approval-prompt-approve' : 'approval-prompt-retry';
            expect(screen.findByTestId(control) === null).toBe(deleted);
            expect(screen.getTextContent().includes(t('approvals.executorComputerDeleted'))).toBe(deleted);
            await screen.unmount();
        });

        it('lets the person decline when the Run’s own computer was deleted', async () => {
            const waiting = await leftBehind('approved');
            const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
            const approval = ApprovalRequestV2Schema.parse({ ...waiting, status: 'open', decision: undefined, actionId,
                actionArgs: { runId: '4a63b731-971a-48ba-8e42-4c33bb120a66', source: { kind: 'saved',
                    definitionId: '7d07d743-e38f-4e8d-9b41-38ea846f02f1', revision: { headerVersion: 1, bodyVersion: 1 } } },
                executionOriginV1: { ...waiting.executionOriginV1, actionId, machineId: 'run-computer',
                    target: { kind: 'machine', machineId: 'run-computer' } } });
            storage.getState().applyMachines([
                createMachineFixture({ id: 'machine-exact' }),
                createMachineFixture({ id: 'run-computer', revokedAt: 2 }),
            ], true, { sourceServerId: homeId });
            const screen = await renderCard(approval, { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
            expect(screen.findByTestId('approval-prompt-reject')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('approvals.executorComputerDeleted'));
            await screen.unmount();
        });

        it('shows when the placed computer is starting and follows the Home updates', async () => {
            const approval = await leftBehind('approved');
            const publish = (starting: boolean) => storage.getState().applyMachines([
                createMachineFixture({ id: 'machine-exact', active: false, metadata: { ...createMachineFixture().metadata!, displayName: 'Cloud runner' },
                    managedInputRuntime: starting ? { state: 'starting', nativeReady: false, wakeState: 'starting' }
                        : { state: 'asleep', nativeReady: false, wakeState: 'asleep' } }),
            ], true, { sourceServerId: homeId });
            publish(false);
            const screen = await renderCard(approval, { chrome: 'inline' });
            const starting = t('managedWake.starting', { machine: 'Cloud runner' });
            expect(screen.getTextContent()).not.toContain(starting);
            await act(async () => { publish(true); });
            expect(screen.getTextContent()).toContain(starting);
            expect(screen.findByTestId('approval-prompt-retry')).toBeNull();
            await act(async () => { publish(false); });
            expect(screen.getTextContent()).not.toContain(starting);
            expect(screen.findByTestId('approval-prompt-retry')).not.toBeNull();
            await screen.unmount();
        });

        it('shows a real wake during the first yes before the Home records it', async () => {
            const waiting = await leftBehind('approved');
            const approval = ApprovalRequestV2Schema.parse({ ...waiting, status: 'open', decision: undefined });
            const answer = createDeferred<void>();
            home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => ({
                respondAfter: answer.promise,
                body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                    requestId: ExternalActionRequestEnvelopeV1Schema.parse(body).requestId,
                    execution: { ok: true, result: { status: 'approved' } } }),
            }) });
            const publish = (state: 'starting' | 'asleep') => storage.getState().applyMachines([
                createMachineFixture({ id: 'machine-exact', active: false,
                    metadata: { ...createMachineFixture().metadata!, displayName: 'Cloud runner' },
                    managedInputRuntime: { state, nativeReady: false, wakeState: state } }),
            ], true, { sourceServerId: homeId });
            publish('starting');
            const screen = await renderCard(approval, { chrome: 'inline' });
            const starting = t('managedWake.starting', { machine: 'Cloud runner' });
            expect(screen.getTextContent()).not.toContain(starting);
            await act(async () => { publish('asleep'); });
            const pressed = screen.pressByTestIdAsync('approval-prompt-approve');
            try {
                await vi.waitFor(() => expect(home.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
                expect(screen.getTextContent()).not.toContain(starting);
                await act(async () => { publish('starting'); });
                expect(readApproval().status).toBe('open');
                expect(screen.getTextContent()).toContain(starting);
            } finally {
                answer.resolve();
                await pressed;
                await screen.unmount();
            }
        });

        it('starts an approved public link without asking its network question again', async () => {
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.show).mockClear();
            const approval = await leftBehind('approved');
            const actionId = 'session.public_link.create';
            const screen = await renderCard({ ...approval, actionId, actionArgs: { sessionId: 'session-1', isConsentRequired: true },
                executionOriginV1: { ...approval.executionOriginV1, actionId } }, { chrome: 'inline' });
            await screen.pressByTestIdAsync('approval-prompt-approve');
            await vi.waitFor(() => expect(readApproval().status).not.toBe('approved'));
            expect(Modal.show).not.toHaveBeenCalled();
            await screen.unmount();
        });

        it('says where an Action the App started runs, without a failure or a button', async () => {
            const approval = await leftBehind('executing', { inApp: true });
            expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval))).toBe(true);
            expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval, true))).toBe(false);
            // A computer that runs it reports back itself.
            const onComputer = await leftBehind('executing');
            expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(onComputer))).toBe(false);
            const screen = await renderCard(approval, { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-running')?.props.children).toBe(t('approvals.runsInApprovingApp'));
            expect(screen.findByTestId('approval-prompt-retry')).toBeNull();
            expect(screen.findByTestId('approval-prompt-delivery')).toBeNull();
            await screen.unmount();
        });

        it('says Not sent, not unsure, when the Home refused an offline computer', async () => {
            const screen = await renderCard(await producerSettledApproval('rejected', true), { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel).toBe(t('session.askRecord.notSent'));
            expect(screen.findByTestId('approval-prompt-send-again')).not.toBeNull();
            await screen.unmount();
        });

        /** The app's own row for the computer that asked; the Home's inventory is the only thing a test supplies. */
        function listAskingComputer(computer: 'removed' | 'replaced' | 'offline' | 'unknown') {
            const machine = createMachineFixture({ id: computer === 'unknown' ? 'another-machine' : 'machine-exact', active: false,
                activeAt: 1, presenceProtocolVersion: 1, ...(computer === 'removed' ? { revokedAt: 2 } : {}),
                ...(computer === 'replaced' ? { replacedByMachineId: 'machine-next', replacedAt: 2 } : {}) });
            storage.getState().applyMachines([machine], true, { sourceServerId: homeId });
        }

        it.each([
            ['removed', 'rejected', 'machine.removedMachine'], ['replaced', 'rejected', 'machine.replacedMachine'],
            ['removed', 'outcomeUnknown', 'machine.removedMachine'],
            ['offline', 'rejected', null], ['unknown', 'rejected', null],
        ] as const)('offers Send again only while the asking computer could still get it: %s after %s', async (computer, status, gone) => {
            listAskingComputer(computer);
            const screen = await renderCard(await producerSettledApproval(status), { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel)
                .toBe(t(status === 'rejected' ? 'session.askRecord.notSent' : 'approvals.answerUnsure'));
            expect(screen.findByTestId('approval-prompt-send-again') === null).toBe(gone !== null);
            const reason = screen.findByTestId('approval-prompt-delivery-reason')?.props.children;
            if (gone) expect(reason).toBe(t(gone));
            else expect([t('machine.removedMachine'), t('machine.replacedMachine')]).not.toContain(reason);
            await screen.unmount();
        });

        it('keeps Send again for a signed request, whose answer follows its Session to another computer', async () => {
            listAskingComputer('removed');
            // It names the same asking computer as the rows above, so only the signature tells the two apart.
            const origin = buildSettledSignedSessionApprovalOrigin({ serverId: homeId, serverIdentityId: 'srv_stable-home-a',
                accountId: 'account-1', sessionId: 'session-1', machineId: 'machine-exact', installationId: 'installation-exact', reason: 'Investigating' });
            expect(origin.requesterSessionMachineId).toBe('machine-exact');
            const screen = await renderCard(ApprovalRequestV2Schema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
                createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent', approval: { flow: 'deferred', result: 'required' },
                executionOriginV1: origin, actionId: 'session.status.set_reason', actionArgs: null, summary: 'Set status',
                decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
                execution: { executedAtMs: 3, ok: true, result: { ok: true, sessionId: 'session-1', reason: 'Investigating', version: 2 } },
                delivery: { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false } }), { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-send-again')).not.toBeNull();
            await screen.unmount();
        });

        it('stays quiet once the result reached its Session', async () => {
            const approval = await producerSettledApproval('accepted');
            expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval))).toBe(false);
            const screen = await renderCard(approval, { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-delivery')).toBeNull();
            expect(screen.findByTestId('approval-prompt-delivery-reason')).toBeNull();
            await screen.unmount();
        });
    });

    describe('an Agent visual at Ask', () => {
        const visualArgs = {
            sessionId: 'session-1', itemId: 'visual-1', expectedItemRevision: null, destination: 'transcript' as const,
            item: { v: 1 as const, title: 'Release checklist', frame: 'frameless' as const,
                height: { mode: 'auto' as const, fallback: 'regular' as const },
                source: { kind: 'declarative' as const, document: createSessionSurfaceNoteDocumentV1('- ship it') } },
        };
        function visualApproval(overrides: Record<string, unknown> = {}): ApprovalRequest {
            return ApprovalRequestV2Schema.parse({
                v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
                origin: { kind: 'transcript_tool_call', sessionId: 'session-1', messageId: 'message-1', toolCallId: 'tool-1',
                    toolName: 'session_board_item_upsert', toolInput: visualArgs },
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                    caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                    serverId: homeId, sessionId: 'session-1', machineId: 'machine-1',
                    actionId: 'session.board.item.upsert', requestId: 'request-1' },
                actionId: 'session.board.item.upsert', actionArgs: visualArgs, summary: 'Show Release checklist?',
                ...overrides,
            });
        }

        it('becomes the visual itself once approved: the live occurrence at the request, not a card around it', async () => {
            const approved = visualApproval({ status: 'executed', updatedAtMs: 3, decision: { kind: 'approve', decidedAtMs: 2 },
                execution: { executedAtMs: 3, effectAttempted: true, ok: true, result: {
                    v: 1, serverId: homeId, sessionId: 'session-1', itemDestination: 'transcript', destination: null,
                    result: { operation: 'upsert_item', itemId: 'visual-1', outcome: 'created', itemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' },
                } } });
            const screen = await renderCard(approved, { chrome: 'inline' });
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            expect(ids).toContain('transcript-board-item-visual-1');
            expect(ids).not.toContain('approval-prompt-card');
        });

        it('says on which computer what the Agent reads ends up', async () => {
            const computer = createMachineFixture({ id: 'machine-friend', metadata: createMachineMetadataFixture({ displayName: 'Studio laptop' }) });
            storage.setState({ sessions: {} });
            storage.getState().applySessions([createSessionFixture({ id: 'session-1', serverId: homeId,
                metadata: { name: 'Asking session', host: 'studio.local', path: '/work/repo', machineId: undefined } })]);
            storage.getState().applyMachines([computer], true, { sourceServerId: homeId });
            const actionArgs = { sessionId: 'session-2' };
            const request = (status: 'open' | 'rejected') => ApprovalRequestV2Schema.parse({
                v: 2, status, createdAtMs: 1, updatedAtMs: 1, ...(status === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: 1 } } : {}),
                createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
                approval: { flow: 'deferred', result: 'required' }, deciderRequirement: 'person',
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: homeId, serverIdentityId: 'srv_stable-home-a', accountId: 'account-1',
                    caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 }, requesterSessionMachineId: computer.id,
                    sessionId: 'session-2', target: { kind: 'session', sessionId: 'session-2' },
                    actionId: 'session.transcript.get', requestId: 'read-1' },
                actionId: 'session.transcript.get', actionArgs, summary: 'Read session', preview: { requesterAppSessionAccess: true },
            });
            const text = (screen: Awaited<ReturnType<typeof renderCard>>) => JSON.stringify(screen.tree.toJSON());
            expect(text(await renderCard(request('open')))).toContain(
                t('approvals.readResultDestination', { sessionName: 'Asking session', machineName: 'Studio laptop' }));
            expect(text(await renderCard(request('rejected')))).not.toContain('Studio laptop');
        });

        it('keeps the request at its call while it waits, with its decision', async () => {
            const screen = await renderCard(visualApproval(), { chrome: 'inline' });
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            expect(ids).toContain('approval-prompt-card');
            expect(ids).toContain('approval-prompt-approve');
            expect(ids).not.toContain('transcript-board-item-visual-1');
        });
    });

    it('offers the Session owner Ask again by default for a non-Browser approval', async () => {
        storage.setState({ sessions: { 'session-1': createSessionFixture({
            id: 'session-1', serverId: homeId, access: createSessionAccessFixture('owner'),
        }) } });
        const screen = await renderCard(approvalRequest(), { chrome: 'inline' });
        try {
            expect(screen.findByTestId('approvals.session-consent:ask')?.props.accessibilityState?.checked).toBe(true);
            expect(screen.findByTestId('approvals.session-consent:always')?.props.accessibilityState?.checked).toBe(false);
        } finally {
            await screen.unmount();
        }
    });

    describe('an Agent asking for the Browser', () => {
        const openPage = (over: Partial<ApprovalRequestV1 & Pick<ApprovalRequestV2, 'actionId'>> = {}) => ({
            ...approvalRequest(),
            createdBy: { surface: 'session_agent', agentId: 'claude', sessionId: 'session-1' },
            actionId: 'browser.view.open',
            actionArgs: { kind: 'openView', commandId: 'c1', browserSessionId: 'session-1', viewId: 'v1', platform: 'web',
                target: { kind: 'externalUrl', targetId: 't1', url: 'http://127.0.0.1:3000/' } },
            ...over,
        } satisfies ApprovalRequestV1);
        const inSessionOf = (role: 'owner' | 'editor') => storage.setState({ sessions: { 'session-1': createSessionFixture({
            id: 'session-1', serverId: homeId, access: { role } } as never) } });

        it('offers one exact Machine sandbox Allow after an accepted open fails, only in an eligible transcript', async () => {
            inSessionOf('owner');
            const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
            const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
            const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
            const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
            const machineId = 'machine-exact';
            const accountId = 'account-1';
            const sessionId = 'session-1';
            const operationId = 'open-recovery';
            const open = openPage();
            const approval = ApprovalRequestV2Schema.parse({
                ...open, v: 2, status: 'executed',
                executionOriginV1: {
                    v: 1, authority: 'account_automation', surface: 'agent',
                    caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                    serverId: homeId, machineId, accountId, sessionId, actionId: open.actionId, requestId: 'open-recovery',
                },
                decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
                execution: { executedAtMs: 3, ok: true, result: { v: 1, status: 'in_progress', phase: 'browser_runtime_provisioning',
                    commandId: 'c1', browserSessionId: sessionId, viewId: 'v1', operationId } },
            });
            home.answer(homeId, '/v1/features', { body: createRootLayoutFeaturesResponse({
                features: { browser: { enabled: true, automation: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: 'srv_stable-home-a' } },
            }) });
            const sandboxPath = '/v1/actions/browser.sandbox.install';
            home.answer(homeId, sandboxPath, { select: body => {
                const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
                return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'browser.sandbox.install',
                    requestId: request.requestId, execution: { ok: false, errorCode: 'action_forbidden', error: 'Forbidden' } }) };
            } });
            const serverId = resolveServerProfileScopeIdForIdentifier(homeId);
            const operation = { version: 1, operationId, revision: 1, actionId: open.actionId, state: 'running',
                title: 'Open Browser', createdAt: 1, startedAt: 2, cancellation: 'unsupported', scope: { accountId, machineId, sessionId } };
            const allowId = 'approval-prompt-allow-sandbox';
            onTestFinished(() => { actionOperationStore.reset(); });
            actionOperationStore.mergeSnapshots({ serverId, snapshots: [ActionOperationSnapshotV1Schema.parse(operation)] });
            const owner = await renderCard(approval, { chrome: 'inline' });
            const interaction = deriveReadOnlyTranscriptInteraction(deriveTranscriptInteractionFromSession({
                active: true, access: createSessionAccessFixture('owner', { approveRuntimePermissions: true }),
            }), true);
            const readOnly = await renderWithSessionTranscriptSource(<ApprovalPromptCard
                artifact={approvalArtifact(homeId)} approval={approval} sessionId={sessionId} chrome="inline"
                canApprovePermissions={interaction.canApprovePermissions} disabledReason={interaction.permissionDisabledReason}
            />, { ...createApprovalTestSource(), useInteraction: () => interaction });
            try {
                expect(owner.findByTestId('approval-prompt-browser-open')).not.toBeNull();
                expect(owner.findAllByTestId(allowId)).toHaveLength(0);
                await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [ActionOperationSnapshotV1Schema.parse({
                    ...operation, state: 'succeeded', revision: 2, settledAt: 4,
                    result: { v: 1, commandId: 'c1', status: 'failed', adapterKind: 'chromiumSidecar',
                        error: { code: 'sandbox_unavailable', message: 'Managed Chromium sandbox is unavailable.' } },
                })] }));
                expect(readOnly.findByTestId('approval-prompt-browser-open')).not.toBeNull();
                expect(readOnly.findAllByTestId(allowId)).toHaveLength(0);
                expect(collectRenderedTestIds(owner.tree.toJSON()).filter(id => id === allowId)).toHaveLength(1);
                await owner.pressByTestIdAsync(allowId);
                await vi.waitFor(() => expect(home.requestsFor(sandboxPath)).toHaveLength(1));
                expect(home.requestsFor(sandboxPath)[0]).toMatchObject({
                    serverId: homeId, input: { target: { kind: 'machine', machineId }, input: { machineId } },
                });
            } finally {
                await owner.unmount();
                await readOnly.unmount();
            }
        });

        it('offers one yes for this Session where the person answers', async () => {
            inSessionOf('owner');
            const screen = await renderCard(openPage(), { chrome: 'inline' });
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('approvals.session-consent');
        });

        it('offers it for one of the person\'s own tabs too', async () => {
            inSessionOf('owner');
            const screen = await renderCard(openPage({ actionId: 'browser.bridge.attachTab',
                actionArgs: { tabId: 7, browserSessionId: 'session-1' } }), { chrome: 'inline' });
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('approvals.session-consent');
        });

        it('offers it to nobody but the Session owner', async () => {
            inSessionOf('editor');
            const screen = await renderCard(openPage(), { chrome: 'inline' });
            expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('approvals.session-consent');
        });

        it.each([
            ['nothing when the approval is refused', 'refused', 0],
            ['nothing when the approved Action failed', 'failed', 0],
            ['the choice when it is accepted', 'accepted', 1],
            ['the choice when the card leaves before the answer arrives', 'card leaves', 1],
        ] as const)('saves %s', async (_name, scenario, rows) => {
            inSessionOf('owner');
            const base = daemonApprovalRequest();
            const page = openPage();
            const request = withApiAdmission({ ...base, createdBy: page.createdBy, actionId: page.actionId, actionArgs: page.actionArgs,
                executionOriginV1: { ...base.executionOriginV1, actionId: page.actionId } });
            const answer = createDeferred<void>();
            // What the Home keeps, not only what was sent to it.
            const consentRows = () => home.artifacts(homeId).list()
                .filter(row => row.kindHint === SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1)
                .map(row => home.artifacts(homeId).readPlainBody(row.id) ?? '');
            home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => ({
                respondAfter: answer.promise,
                body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                    requestId: ExternalActionRequestEnvelopeV1Schema.parse(body).requestId,
                    execution: scenario === 'refused' ? { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false }
                        : { ok: true, result: scenario === 'failed' ? { status: 'failed', execution: { executedAtMs: 3, effectAttempted: true,
                            ok: false, errorCode: 'browser_unavailable', error: 'browser_unavailable' } } : { status: 'approved' } } }) }) });
            const screen = await renderCard(request, { chrome: 'inline' });
            await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:always')?.props.disabled).toBeFalsy());
            const pressed = screen.pressByTestIdAsync('approval-prompt-approve');
            await vi.waitFor(() => expect(home.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
            // Nothing may run without asking before this approval is accepted.
            expect(consentRows()).toEqual([]);
            if (scenario === 'card leaves') await screen.unmount();
            answer.resolve();
            await pressed;
            await vi.waitFor(() => expect(consentRows()).toHaveLength(rows));
            if (rows) expect(consentRows()[0]).toMatch(/browser.*allowed/);
            else await vi.waitFor(() => expect(screen.findByTestId('approval-prompt-approve')).toBeFalsy());
            expect(consentRows()).toHaveLength(rows);
        });
    });

    it.each(['signed_in', 'anonymous'] as const)('offers visual Network settings only for anonymous publication (%s)', async (audience) => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        const artifactId = 'approval-visual';
        const html = { ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } };
        const seeded = await home.artifacts(homeId).handle('/v1/artifacts', {
            method: 'POST', body: JSON.stringify({ id: artifactId,
                header: encodePlainArtifactStoredContent({ kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(html) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }),
        });
        expect(seeded?.ok).toBe(true);
        const ui = localUiApprovalRequest();
        const actionId = 'artifact.public_link.create';
        const screen = await renderCard({ ...ui, actionId,
            actionArgs: { artifactId, audience, ...(audience === 'anonymous' ? { networkOff: false } : {}) },
            summary: 'Create a document link', executionOriginV1: { ...ui.executionOriginV1, actionId } }, { chrome: 'inline' });
        const toggle = () => screen.findByTestId('session-public-link-network-off');
        try {
            if (audience === 'signed_in') {
                expect(toggle()).toBeNull();
                await screen.pressByTestIdAsync('approval-prompt-approve');
                await vi.waitFor(() => expect(readApproval().status).not.toBe('open'));
                const decided = readApproval();
                expect(decided.actionArgs).toEqual({ artifactId, audience });
                expect(decided.decision).toMatchObject({ kind: 'approve' });
                expect(decided.decision).not.toHaveProperty('narrowedInput');
            } else {
                expect(toggle()?.props.value).toBe(false);
                expect(screen.getTextContent()).not.toContain('approvals.publicLinkFields.networkOff');
                await act(async () => toggle()?.props.onValueChange(true));
                expect(toggle()?.props.value).toBe(true);
                expect(readApproval().status).toBe('open');
            }
            expect(Modal.show).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    describe('a first Computer click at Ask (lab computer CS)', () => {
        function computerClickApproval(captureMedia: boolean): ApprovalRequestV1 {
            return {
                ...approvalRequest(),
                actionId: 'computer.input',
                actionArgs: { machineId: 'machine-exact', captureId: 'capture-1', operation: { kind: 'click', x: 412, y: 318 } },
                summary: 'Click Sign in',
                preview: { computerApprovalDisplay: {
                    machineDisplayName: 'MacBook Pro', requiresTargetSelection: false, appName: 'Safari',
                    target: { kind: 'window', title: 'Sign in to Lumen' },
                    ...(captureMedia ? { captureMedia: { mediaId: 'media-1', mediaKind: 'image', width: 1280, height: 800, sizeBytes: 48_213,
                        file: { sessionId: 'session-1', storage: 'session', path: '.happier/media/sign-in.png',
                            sha256: 'a'.repeat(64), mimeType: 'image/png' } } } : {}),
                } },
            };
        }

        it('shows the shared window as the owner last captured it, in the chat card itself', async () => {
            const screen = await renderCard(computerClickApproval(true), { chrome: 'inline' });
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            expect(ids).toContain('approval-prompt-computer-action');
            expect(ids.some((id) => id.startsWith('approval-prompt-computer-action-capture'))).toBe(true);
        });

        it('reads a daemon-stored capture from the Machine the Home lists under its stable identity', async () => {
            const approval = computerClickApproval(true);
            const display = (approval.preview as { computerApprovalDisplay: { captureMedia: { file: { storage: string } } } }).computerApprovalDisplay;
            display.captureMedia.file.storage = 'daemon';
            // Machine inventories may be keyed by the Home's portable identity rather than this device's profile id.
            const machine = createMachineFixture({ id: 'machine-exact' });
            storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { 'srv_stable-home-a': [machine] } });
            const screen = await renderCard(approval, { chrome: 'inline' });
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            expect(ids.some((id) => id.startsWith('approval-prompt-computer-action-capture'))).toBe(true);
        });

        it('asks for a window with the card as its only facts, like the approval page', async () => {
            const screen = await renderCard({ ...computerClickApproval(false), actionId: 'computer.target.select',
                actionArgs: { machineId: 'machine-exact', requestedTarget: 'Lumen', access: 'see' },
                preview: { computerApprovalDisplay: { machineDisplayName: 'MacBook Pro', requiresTargetSelection: true } } }, { chrome: 'inline' });
            expect(screen.findByTestId('approval-prompt-computer-action-choose')).not.toBeNull();
            expect(screen.findByTestId('approvals.fields-table')).toBeNull();
        });

        it.each([
            { actionId: 'computer.target.select', summary: 'Share a window' },
            { actionId: 'computer.capture', summary: 'Capture a window' },
        ] as const)('approves $actionId with the one Share in the picker, and leaves it open without it', async ({ actionId, summary }) => {
            const { Modal } = await import('@/modal');
            const opener = await loadVitestModuleForNodeRequire(new URL('../../../computer/openComputerTargetPickerForSession.ts', import.meta.url),
                () => import('../../../computer/openComputerTargetPickerForSession'));
            const pickerOf = () => vi.mocked(Modal.show<typeof ComputerTargetPickerModal>).mock.calls[0]?.[0].props;
            onTestFinished(() => opener.dispose());
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { SessionViewerSourceAccountScopeProvider } = await import('@/components/sessions/viewer/SessionViewerSourceAccountScope');
            storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
            const previous = getAppliedActiveServerSnapshot();
            const available = isAppliedActiveServerRuntimeAvailable();
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            onTestFinished(() => publishAppliedActiveServerSnapshot(previous, available));
            vi.mocked(Modal.show).mockClear();
            const target = { kind: 'window', displayId: ':77', pid: 123, windowId: 456 } as const;
            // The decision checks the window with its computer before it is recorded.
            daemonRpc.mockResolvedValue({ protocolVersion: 1, result: { targets: [{ target, title: 'Sign in to Lumen' }],
                grants: { capture: 'granted', input: 'granted' } } });
            const actionArgs = actionId === 'computer.target.select'
                ? { machineId: 'machine-exact', requestedTarget: 'Lumen', access: 'see' }
                : { machineId: 'machine-exact' };
            const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                    caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                    accountId: 'account-1', serverId: homeId, serverIdentityId: 'srv_stable-home-a', sessionId: 'session-1', machineId: 'machine-exact',
                    actionId, requestId: 'request-1' },
                actionId, actionArgs, summary,
                preview: { computerApprovalDisplay: { machineDisplayName: 'MacBook Pro', requiresTargetSelection: true } } });
            await seedApproval(request);
            const screen = await renderWithSessionTranscriptSource(<SessionViewerSourceAccountScopeProvider
                accountLifetime={captureActiveServerAccountScopeLifetime()}>
                <ApprovalPromptCard artifact={approvalArtifact(homeId)} approval={request} sessionId="session-1" canApprove chrome="inline" />
            </SessionViewerSourceAccountScopeProvider>, createApprovalTestSource());
            await screen.pressByTestIdAsync('approval-prompt-approve');
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(1));
            expect(readApproval().status).toBe('open');
            const picker = pickerOf();
            if (!picker) throw new Error('Expected the window picker of a request');
            if (actionId === 'computer.target.select') {
                expect(picker.maxAccess).toBe('see');
                const { onChosen } = picker;
                if (!onChosen) throw new Error('Expected a choice to narrow the sharing request');
                await act(async () => { onChosen({ target, title: 'Sign in to Lumen' }, 'see'); });
                await expectDecision('approve');
                expect(readApproval()).toMatchObject({ decision: { narrowedInput: { ...actionArgs, target } } });
            } else {
                await act(async () => { picker.onSelected({ consentGranted: true, approvalDisplay: {
                    machineDisplayName: 'MacBook Pro', access: 'see', requiresTargetSelection: false,
                    target: { kind: 'window', title: 'Sign in to Lumen' },
                } }); });
                await expectDecision('approve');
            }
            expect(Modal.show).toHaveBeenCalledTimes(1);
        });

        it('leaves the picture out when the owner has no capture yet', async () => {
            const screen = await renderCard(computerClickApproval(false), { chrome: 'inline' });
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            expect(ids).toContain('approval-prompt-computer-action');
            expect(ids.some((id) => id.startsWith('approval-prompt-computer-action-capture'))).toBe(false);
        });
    });

    it.each([['can name', 200], ['cannot read', 500]] as const)(
        'lets an agent’s device sign-out be approved in the Session card only when the person’s own list %s the device', async (_case, status) => {
        const signInId = 'spare-phone-sign-in';
        home.answer(homeId, 'POST /v1/account/sign-ins/list', status === 200
            ? { body: { signIns: [{ id: signInId, kind: 'account', method: 'qr', label: 'Spare phone', createdAt: 1, lastSeenAt: 2,
                machineId: null, current: false }], legacySignIns: 'none' } }
            : { status: 500, body: { error: 'internal' } });
        // An agent's request as `approval.request.create` stores it for an agent Session caller.
        const request = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, requestedSurface: 'agent',
            createdBy: { surface: 'agent', sessionId: 'session-1' },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                accountId: 'account-1', serverId: homeId, sessionId: 'session-1',
                actionId: 'account.signIns.revoke', requestId: 'sign-out-request' },
            actionId: 'account.signIns.revoke', actionArgs: { signInId }, summary: 'Sign out device',
        });
        const screen = await renderCard(request);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(status === 200 ? 'Spare phone'
            : 'settingsAccount.deviceSignIns.requestNotNamed'));
        expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).toBe(status !== 200);
        // Its fields, title and review read the person's list once.
        expect(home.requestsFor('/v1/account/sign-ins/list')).toHaveLength(1);
    });

    it('shows all of what a waiting request asks: its title and description are never cut', async () => {
        const summary = 'Replace the release notes in the shared Field guide site folder on Studio runner';
        const screen = await renderCard({ ...approvalRequest(), summary, preview: { summary } }, { chrome: 'inline' });
        const head = screen.findAll((node) => node.props?.testID === 'approval-prompt-card' && Object.hasOwn(node.props, 'title'))[0];
        expect([head?.props.title, head?.props.subtitle].filter(Boolean).length).toBeGreaterThan(0);
        for (const text of [head?.props.title, head?.props.subtitle].filter(Boolean)) {
            const drawn = screen.findAll((node) => String(node.type) === 'Text' && node.props.children === text);
            expect(drawn.map((node) => node.props.numberOfLines ?? null)).toEqual([null]);
        }
    });

    it('renders the action approval summary in inline chrome', async () => {
        const screen = await renderCard(approvalRequest(), { chrome: 'inline' });
        expect(screen.findByTestId('approval-prompt-card')).toBeTruthy();
        expect(screen.getTextContent()).toContain('List sessions before continuing');
        expect(screen.getTextContent()).toContain('Agent wants to inspect active sessions');
    });

    it('keeps the named check, its author, and Review steps together in the Session approval tray', async () => {
        const author = UserProfileSchema.parse({ id: 'author-1', name: 'Mara', firstName: 'Mara', lastName: null,
            username: 'mara', avatar: null, bio: null, status: 'friend', publicKey: null });
        storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
        storage.getState().applyFriends([author]);
        const request = daemonApprovalRequest();
        const trigger = { automationId: 'automation-release', triggerId: 'trigger-release' };
        const approval = ApprovalRequestV2Schema.parse({ ...request, automaticChecks: {
            phase: 'consent', humanApprovalRequired: false, subjects: [], selectionStatus: 'ready', notices: [],
            selected: [{ ...trigger, phase: 'before', actionIds: [request.actionId], mode: 'wait', onFailure: 'ask',
                triggerRevision: 1, workflowId: 'builtin:open-a-pull-request', workflowRevision: 1, ownerAccountId: author.id }],
            consents: [{ ...trigger, decision: 'pending' }], runs: [], results: [],
        } });
        await seedApproval(approval);
        const previous = getAppliedActiveServerSnapshot();
        const available = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        try {
            const screen = await renderWithSessionTranscriptSource(
                <ApprovalPromptRoomContext.Provider value={{ boundFor: () => 90, report: () => undefined }}>
                    <ApprovalPromptCard artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1" canApprove chrome="inline" />
                </ApprovalPromptRoomContext.Provider>, createApprovalTestSource());

            const facts = screen.findByTestId('approval-prompt-card-facts');
            expect(facts).not.toBeNull();
            expect(facts?.findAll(node => node.props.testID === 'approval-prompt-automatic-checks:consent')).toHaveLength(0);
            expect(facts?.findAll(node => node.props.testID === 'approval-prompt-consent-approve')).toHaveLength(0);
            expect(screen.findByTestId('approval-prompt-consent-approve')).not.toBeNull();
            expect(screen.getTextContent()).toContain('workflows.builtins.openAPullRequest.title');
            expect(screen.getTextContent()).toContain('Set up by Mara');
            expect(screen.findByTestId('approval-prompt-automatic-checks:review')).not.toBeNull();
            await screen.unmount();
        } finally {
            publishAppliedActiveServerSnapshot(previous, available);
        }
    });

    it('withholds requester-bound decisions from the Bot Session owner', async () => {
        const artifact = buildDiscussionRequesterApprovalArtifact({
            id: 'approval-1', serverId: homeId, serverIdentityId: 'srv_stable-home-a',
            botSessionId: 'session-1', executionAccountId: 'account-1', requesterAccountId: 'account-2',
            summary: 'Update document',
        });
        if (typeof artifact.body !== 'string') throw new Error('Expected requester approval body');
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        await seedApproval(approval);

        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, createApprovalTestSource());

        expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
        expect(screen.findByTestId('approval-prompt-reject')).toBeNull();
        expect(screen.findByTestId('approval-prompt-requester-waiting')).toBeTruthy();
        expect(screen.getTextContent()).toContain('detailPages.approval.requester.thread.waiting');
        expect(readApproval().status).toBe('open');
        expect(home.requestsFor('/v1/artifacts/approval-1').filter(request => request.input !== null)).toEqual([]);
    });

    it.each([
        ['offers a guest the decision on what they asked, without the right to answer the owner\'s permissions', true],
        ['offers no decision to a guest who may only view the Session now', false],
    ])('%s', async (_name, maySend) => {
        const artifact = buildDiscussionRequesterApprovalArtifact({
            id: 'approval-1', serverId: homeId, serverIdentityId: 'srv_stable-home-a',
            botSessionId: 'session-1', executionAccountId: 'session-owner', requesterAccountId: 'account-1',
            summary: 'Update document',
        });
        if (typeof artifact.body !== 'string') throw new Error('Expected requester approval body');
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        await seedApproval(approval);

        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1"
            canApprovePermissions={false} disabledReason={maySend ? 'notGranted' : 'readOnly'} chrome="inline"
        />, createApprovalTestSource(maySend));

        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('approval-prompt-requester-waiting')).toBeNull();
            expect(Boolean(screen.findByTestId('approval-prompt-approve'))).toBe(maySend);
            expect(Boolean(screen.findByTestId('approval-prompt-reject'))).toBe(maySend);
        });
    });

    it('offers requester-bound decisions after the requester restores the Home under another local profile id', async () => {
        const artifact = buildDiscussionRequesterApprovalArtifact({
            id: 'approval-1', serverId: 'creator-local-home-profile', serverIdentityId: 'srv_stable-home-a',
            botSessionId: 'session-1', executionAccountId: 'bot-owner', requesterAccountId: 'account-1',
            summary: 'Update document',
        });
        if (typeof artifact.body !== 'string') throw new Error('Expected requester approval body');
        const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifact.body));
        await seedApproval(approval);

        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, createApprovalTestSource());

        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('approval-prompt-approve')).toBeTruthy();
            expect(screen.findByTestId('approval-prompt-reject')).toBeTruthy();
            expect(screen.findByTestId('approval-prompt-requester-waiting')).toBeNull();
        });
    });

    it.each(['open', 'failed', 'detached UI'] as const)('renders a contributed Action approval for %s', async (scenario) => {
        storage.setState({ sessions: { 'session-1': createSessionFixture({
            id: 'session-1', serverId: homeId, access: createSessionAccessFixture('owner'),
        }) } });
        const status = scenario === 'failed' ? 'failed' : 'open';
        const approval = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status, createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            qualifiedActionId: 'dev.leads-fixture/actions/update-stage', input: { leadId: 'verdant', stage: 'qualified' },
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), approvalInputCustody: 'live_only',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                serverId: homeId, sessionId: 'session-1', actionId: 'action.invoke', requestId: 'request-1' },
            summary: 'Update this lead’s stage?', detail: 'The lead moves in your pipeline.',
            ...(scenario === 'detached UI' ? {
                requestedSurface: 'ui',
                replayPlacement: { serverId: homeId, machineId: 'machine-1' },
                executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                    machineId: 'machine-1', serverId: homeId, actionId: 'action.invoke', requestId: 'request-1' },
            } : {}),
            ...(status === 'failed' ? {
                decision: { kind: 'approve', decidedAtMs: 2 },
                execution: { executedAtMs: 3, ok: false, errorCode: 'approval_execution_failed' },
                delivery: { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false },
                secretInputPaths: [],
            } : {}),
        });
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={{ id: 'target-approval', header: { title: approval.summary, kind: 'target_action_approval.v1',
                approvalStatus: status, sessionId: 'session-1', serverId: homeId } }}
            approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, { ...createApprovalTestSource(), serverId: homeId });
        expect(screen.findByTestId('approval-prompt-card')).toBeTruthy();
        // The card says what the press does, in the author's words, never the Action's id; a failure says that it failed.
        for (const asked of ['Update this lead’s stage?', 'The lead moves in your pipeline.']) {
            if (status === 'open') expect(screen.getTextContent()).toContain(asked);
        }
        if (status === 'failed') {
            expect(screen.getTextContent()).toContain('approvals.failureNamed');
            expect(screen.findByTestId('approval-prompt-delivery')?.props.accessibilityLabel).toBe(t('session.askRecord.notSent'));
            expect(screen.findByTestId('approval-prompt-send-again')).not.toBeNull();
            // Why it failed reads first, then whether the Agent heard of it; what was asked waits behind Details.
            const order = ['approval-prompt-execution-failure', 'approval-prompt-delivery', 'approvals.folded-details-line'];
            const seen = screen.findAll(node => typeof node.type === 'string' && order.includes(node.props.testID)).map(node => node.props.testID);
            expect([...new Set(seen)]).toEqual(order);
            for (const fact of ['verdant', 'qualified']) expect(screen.getTextContent()).not.toContain(fact);
            await expandDisclosureAsync(screen.findAllByTestId('approvals.details-disclosure'));
            for (const fact of ['verdant', 'qualified']) expect(screen.getTextContent()).toContain(fact);
        }
        expect(screen.getTextContent()).not.toContain('dev.leads-fixture/actions/update-stage');
        if (scenario === 'open') {
            expect(screen.findByTestId('approvals.session-consent:ask')?.props.accessibilityState?.checked).toBe(true);
        } else {
            expect(screen.findByTestId('approvals.session-consent')).toBeNull();
        }
        if (scenario === 'detached UI') {
            expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
            expect(screen.getTextContent()).toContain('approvals.cannotRun');
        } else if (status === 'open') {
            expect(screen.findByTestId('approval-prompt-approve')).toBeTruthy();
            expect(screen.findByTestId('approval-prompt-reject')).toBeTruthy();
        } else {
            expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
            expect(screen.findByTestId('approval-prompt-execution-failure')).toBeTruthy();
            expect(screen.getTextContent()).not.toContain('approval_execution_failed');
        }
    });

    it('saves On this Design when the Session owner approves a contributed Action', async () => {
        const status = 'open';
        const approval = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status, createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            qualifiedActionId: 'happier.design/actions/work/update',
            input: { ref: { serverId: 'srv_stable-home-a', artifactId: 'design-artifact' },
                title: 'Revised pricing', expectedRevision: { headerVersion: 1, bodyVersion: 1 } },
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), approvalInputCustody: 'live_only',
            replayPlacement: { serverId: homeId, machineId: 'machine-exact' },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                serverId: homeId, serverIdentityId: 'srv_stable-home-a', accountId: 'account-1', machineId: 'machine-exact',
                sessionId: 'session-1', actionId: 'action.invoke', requestId: 'request-1' },
            summary: 'Save the Design?', artifactApprovalScope: { kind: 'artifact', artifactId: 'design-artifact' },
        });
        const header = buildTargetActionApprovalArtifactHeaderV1(approval);
        const seeded = await home.artifacts(homeId).handle('/v1/artifacts', {
            method: 'POST', body: JSON.stringify({
                id: 'approval-1', header: encodePlainArtifactStoredContent(header),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            }),
        });
        expect(seeded?.ok).toBe(true);
        home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => ({
            body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                requestId: ExternalActionRequestEnvelopeV1Schema.parse(body).requestId,
                execution: { ok: true, result: { status: 'executed', execution: { executedAtMs: 2, ok: true } } } }),
        }) });
        storage.setState({ sessions: { 'session-1': createSessionFixture({
            id: 'session-1', serverId: homeId, access: createSessionAccessFixture('owner'),
        }) } });
        const previous = getAppliedActiveServerSnapshot();
        const available = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        onTestFinished(() => publishAppliedActiveServerSnapshot(previous, available));
        storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
        storage.getState().addArtifact({
            id: 'design-artifact', title: 'Pricing Design', header: { title: 'Pricing Design' },
            isDecrypted: true, ownerAccountId: 'account-1', access: 'owner', sourceServerId: homeId,
            storageMode: 'plain', bodyVersion: 1, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={{ id: 'approval-1', header: { ...header, serverId: homeId } }}
            approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, { ...createApprovalTestSource(), serverId: homeId });
        const option = 'approvals.session-consent:scoped';
        await vi.waitFor(() => {
            expect(screen.findByTestId('approvals.session-consent:ask')?.props.accessibilityState?.checked,
                screen.getTextContent()).toBe(true);
            expect(screen.getTextContent()).toContain('On Pricing Design');
            expect(screen.findByTestId(option)).toBeTruthy();
            expect(screen.findByTestId(option)?.props.disabled).toBeFalsy();
        });
        await screen.pressByTestIdAsync(option);
        expect(screen.findByTestId(option)?.props.accessibilityState?.checked).toBe(true);
        expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await vi.waitFor(() => expect(home.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
        await vi.waitFor(() => {
            const row = home.artifacts(homeId).list().find(row => row.kindHint === SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1);
            expect(JSON.parse(row ? home.artifacts(homeId).readPlainBody(row.id) ?? 'null' : 'null'))
                .toMatchObject({ rows: [{ actionId: approval.qualifiedActionId, audience: 'agent',
                    scope: { kind: 'artifact', artifactId: 'design-artifact' }, mode: 'allowed' }] });
        });
    });

    it('puts the waiting letter once in the conversation, with its own head, and sends only the edited words', async () => {
        const text = 'We deliver to Austria for 9.90.';
        const approval = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            qualifiedActionId: SEND_CHANNEL_ANSWER_ACTION_REF, input: { text },
            approvalPreparation: { preview: { from: { accountName: '@littlekiln', ownerName: 'Nora' }, to: { conversationName: 'Lena' }, question: null, channel: null, text }, retained: null },
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), approvalInputCustody: 'live_only',
            replayPlacement: { serverId: homeId, machineId: 'machine-exact' },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
                serverId: homeId, serverIdentityId: 'srv_stable-home-a', accountId: 'account-1', machineId: 'machine-exact',
                sessionId: 'session-1', actionId: 'action.invoke', requestId: 'request-1' },
            summary: 'Send conversation answer',
        });
        const header = buildTargetActionApprovalArtifactHeaderV1(approval);
        expect((await home.artifacts(homeId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            id: 'approval-1', header: encodePlainArtifactStoredContent(header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }) }))?.ok).toBe(true);
        const decided: unknown[] = [];
        home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
            decided.push(request.input);
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide', requestId: request.requestId,
                execution: { ok: true, result: { status: 'executed', execution: { executedAtMs: 2, ok: true } } } }) };
        } });
        storage.setState({
            settings: { ...initialState.settings, permissionPromptSurface: 'composer' },
            sessions: { 'session-1': createSessionFixture({
                id: 'session-1', serverId: homeId, access: createSessionAccessFixture('owner'),
            }) },
        });
        const { MessageView } = await import('@/components/sessions/transcript/MessageView');
        const tool = makeToolCall({
            name: 'mcp__happier__action_execute',
            state: 'completed',
            input: { actionId: SEND_CHANNEL_ANSWER_ACTION_REF, input: { text } },
            result: { content: [{ type: 'text', text: JSON.stringify({
                kind: 'approval_request_created', artifactId: 'approval-1', actionId: ACTION_INVOKE_ACTION_ID_V1,
            }) }] },
        });
        const screen = await renderWithSessionTranscriptSource(<MessageView
            message={{ kind: 'tool-call', id: 'answer-call', localId: null, createdAt: 1, tool, children: [] }}
            sessionId="session-1" serverId={homeId} metadata={null}
        />, { ...createApprovalTestSource(), serverId: homeId });
        await vi.waitFor(() => expect(screen.findByTestId('channel-answer.change')).not.toBeNull());
        expect(screen.getTextContent().split(text)).toHaveLength(2);
        expect(screen.findByTestId('channel-answer.to')).not.toBeNull();
        // The person sees the account it goes out from before they send it.
        expect(screen.getTextContent()).toContain('From @littlekiln \u00B7\u00A0Nora');
        // Whether answers go out without asking is asked once, by the Bot, never beside a single answer.
        expect(screen.findByTestId('approvals.session-consent')).toBeNull();
        await screen.pressByTestIdAsync('channel-answer.change');
        act(() => screen.changeTextByTestId('channel-answer.text', ' '));
        expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).toBe(true);
        act(() => screen.changeTextByTestId('channel-answer.text', 'We deliver to Austria for free.'));
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await vi.waitFor(() => expect(decided).toEqual([
            expect.objectContaining({ decision: 'approve', narrowedInput: { text: 'We deliver to Austria for free.' } }),
        ]));
    });

    it.each([
        { name: 'engine refusal', execution: { errorCode: 'database_engine_error', error: 'violates check constraint "orders_status_check"',
            details: { databaseChange: 'not_applied' } },
            says: ['violates check constraint "orders_status_check"', 'plugins.database.console.transactionNotCommitted'], never: [] },
        // MySQL SQL may have committed part of its statements: the reason alone, with no assurance about the transaction.
        { name: 'refusal without proof', execution: { errorCode: 'database_engine_error', error: 'Unknown column' },
            says: ['Unknown column'], never: ['plugins.database.console.transactionNotCommitted'] },
        { name: 'refusal by the Workbench', execution: { errorCode: 'database_edit_row_count', error: 'The edit did not affect exactly one row' },
            says: ['The edit did not affect exactly one row'], never: ['plugins.database.console.transactionNotCommitted', 'approvals.failureNoReason'] },
        { name: 'refusal by any plugin, in its own words', execution: { errorCode: 'design_invalid_edit', error: 'This design has no frame "home".' },
            says: ['This design has no frame "home".'], never: ['approvals.failureNoReason'] },
        { name: 'row conflict', execution: { errorCode: 'database_edit_conflict', error: 'row_changed' },
            says: ['approvals.databaseConflictFailure'], never: ['row_changed', 'approvals.conflictFailure'] },
    ])('says on the approved card why a database change did not land: $name', async ({ execution, says, never }) => {
        const approval = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status: 'failed', createdAtMs: 1, updatedAtMs: 3,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            qualifiedActionId: 'happier.database/actions/edits/apply', input: null,
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), approvalInputCustody: 'live_only',
            summary: 'Apply these database changes?', decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 3, ok: false, ...execution },
        });
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={{ id: 'database-approval', header: { title: approval.summary, kind: 'target_action_approval.v1',
                approvalStatus: 'failed', sessionId: 'session-1', serverId: homeId } }}
            approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, createApprovalTestSource());
        const reason = screen.findByTestId('approval-prompt-execution-failure');
        expect(reason).toBeTruthy();
        const said = screen.getTextContent();
        for (const text of says) expect(said).toContain(text);
        for (const text of never) expect(said).not.toContain(text);
        expect(screen.findByTestId('approval-prompt-dismiss')).toBeTruthy();
        expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
    });

    it.each([
        { dangerLevel: 'safe', question: false, readable: true },
        // The daemon ignores a safe Action's own question.
        { dangerLevel: 'safe', question: true, readable: true },
        { dangerLevel: 'writesRemote', question: true, readable: true },
        { dangerLevel: 'safe', question: false, readable: false },
    ])('names a contributed Action, says what it does and shows every value (%o)', async ({ dangerLevel, question, readable }) => {
        const declared = question && dangerLevel !== 'safe';
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const { PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const action = PluginProjectedActionV2Schema.parse({ id: 'tasks/create', pluginId: 'acme.tasks', occurrenceId: 'acme-tasks-1',
            title: 'Create a task', description: 'Creates a task in the selected place.', dangerLevel, scopes: ['global'],
            surfaces: ['agent'], execution: { target: 'daemon' }, placementBindings: [],
            inputHints: { fields: [{ path: 'title', title: 'Title', widget: 'text' }, { path: 'audience', title: 'Saved for', widget: 'json' }] },
            ...(question ? { confirmation: { title: 'Create this task?' } } : {}) });
        // An older daemon wrote this fixed sentence when it asked no declared question.
        const summary = declared ? 'Create this task?' : 'Action approval required';
        const approval = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent' }, requestedSurface: 'agent', secretInputPaths: [],
            qualifiedActionId: 'acme.tasks/actions/tasks/create', input: { v: 1, title: 'task', env: 'production', purpose: 'data.connection', audience: {} },
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary });
        const screen = await renderWithSessionTranscriptSource(<AppShellPluginUiProjectionValueProvider value={{
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, actionsById: readable ? { 'acme.tasks/tasks/create': action } : {} }, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId: null,
            platform: 'web', accountLifetime: null, reloadConnectedAccountProjection() {},
            clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {},
        }}><ApprovalPromptCard artifact={{ id: 'target-approval', header: { title: summary, kind: 'target_action_approval.v1',
            approvalStatus: 'open', sessionId: 'session-1', serverId: homeId } }} approval={approval} sessionId="session-1" canApprove chrome="inline" />
        </AppShellPluginUiProjectionValueProvider>, createApprovalTestSource());
        const text = screen.getTextContent();
        expect(text).toContain(!readable ? 'Action approval required' : declared ? 'Create this task?' : 'Create a task');
        expect(text.includes('approvals.fromPluginText')).toBe(readable && !declared);
        // The value stands on the card although the description holds the same word.
        expect(text).toContain('Title');
        expect(text).toContain('task');
        for (const id of ['approvals.details-disclosure', 'approvals.technical-details']) await expandDisclosureAsync(screen.findAllByTestId(id));
        // A secret saved for nobody else says so instead of showing an empty list.
        expect(screen.getTextContent().includes('friends.peopleTeamOnlyYou')).toBe(readable);
        // A value without a label stays in view, and the exact Action can always be told.
        expect(screen.getTextContent()).toContain('production');
        expect(screen.getTextContent()).toContain('acme.tasks/actions/tasks/create');
    });

    it.each(['translated', 'numbered', 'missing', 'off', 'different', 'different body', 'different fields', 'stray confirm placeholder'] as const)('reads the agent Office question in the rendered card (%s)', async (mode) => {
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const { setPreferredLanguageFromSettings, getPreferredLanguage, preloadTranslationsForSettings } = await vi.importActual<typeof import('@/text')>('@/text');
        const { officeActions } = await import('../../../../../../../packages/plugins/document-previews/src/office/actions');
        const { DOCUMENT_PREVIEWS_PLUGIN_ID: pluginId, OFFICE_ACTION_IDS } = await import('../../../../../../../packages/plugins/document-previews/src/office/officeActionIds');
        const { default: german } = await import('../../../../../../../packages/plugins/document-previews/src/i18n/de.json');
        const { resolvePluginLocalizedStringV2Text } = await import('@happier-dev/protocol/plugins/contributions/public-types');
        const localId = OFFICE_ACTION_IDS.edit;
        const declared = officeActions[localId];
        const counted = { key: 'test.office.editCount', fallback: 'Change {number} cells?' };
        const confirmation = {
            ...declared.confirmation,
            ...(mode === 'stray confirm placeholder' ? {
                confirmLabel: { key: 'test.office.approve', fallback: 'Apply file change' },
            } : {}),
            body: { key: 'test.office.editBody', fallback: 'Writes the selected cells.' },
            ...(mode === 'different fields' ? { inputFields: [
                ...(declared.confirmation.inputFields ?? []),
                { path: 'mode', title: 'Operation', lead: true, valueLabels: { append: { key: 'test.office.mode', fallback: 'Overwrite this file' } } },
            ] } : {}),
            ...(mode === 'numbered' ? { numberedTitle: { path: 'count', text: counted } } : {}),
        };
        const summary = mode === 'different' ? 'Review the revised proposal' : mode === 'numbered'
            ? resolvePluginLocalizedStringV2Text({ ...counted, params: { number: 2 } }) : resolvePluginLocalizedStringV2Text(confirmation.title);
        const detail = mode === 'different' || mode === 'different body'
            ? 'Revised proposal details' : `${confirmation.body.fallback}\nPrepared detail`;
        const approval = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent' }, requestedSurface: 'agent', secretInputPaths: [],
            qualifiedActionId: `${pluginId}/actions/${localId}`, input: { address: { source: { path: 'report.xlsx' } },
                ...(mode === 'numbered' ? { count: 2 } : {}), ...(mode === 'different fields' ? { mode: 'append' } : {}) },
            inputFields: mode === 'different fields' ? [
                { path: 'address.source.path', lead: true, title: { key: 'plugins.documentPreviews.office.approvalFile', fallback: 'DELETE this file' } },
                { path: 'mode', title: 'Operation', lead: true, valueLabels: { append: { key: 'test.office.mode', fallback: 'Append to this file' } } },
            ] : confirmation.inputFields, sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary, detail,
        });
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION,
            installedPackagesById: mode === 'off' ? {} : { [pluginId]: { actionPresentationsById: { [localId]: {
                ...declared, confirmation, ...(mode === 'stray confirm placeholder' ? { dangerLevel: 'destructive' as const } : {}),
            } } } },
            translationsByPluginId: mode === 'off' ? {} : { [pluginId]: {
                id: 'translations', pluginId, contributionKind: 'translations' as const, locales: ['de'],
                bundles: { de: mode === 'missing' ? {} : { ...german, 'test.office.editBody': 'Schreibt die ausgewählten Zellen.',
                    'test.office.editCount': '{number} Zellen ändern?', 'test.office.mode': 'Datei überschreiben',
                    'test.office.approve': 'Datei ändern {x}' } },
            } },
        };
        const previous = getPreferredLanguage();
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        try {
            const projectionValue = {
                pluginUiProjection: projection as typeof EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
                phase: 'current' as const, interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: null,
                reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables() {},
            };
            const WithProjection = ({ children }: React.PropsWithChildren) =>
                <AppShellPluginUiProjectionValueProvider value={projectionValue}>{children}</AppShellPluginUiProjectionValueProvider>;
            if (mode === 'stray confirm placeholder') {
                const { renderHook } = await import('@/dev/testkit');
                const { useTargetActionApprovalPresentation } = await import('@/components/approvals/useTargetActionApprovalPresentation');
                const review = await renderHook(() => useTargetActionApprovalPresentation(approval, null), { wrapper: WithProjection });
                expect(review.getCurrent().decision?.confirmLabel).toBe('Apply file change');
                return;
            }
            const screen = await renderWithSessionTranscriptSource(<WithProjection><ApprovalPromptCard artifact={{ id: 'office-approval', header: { title: summary, kind: 'target_action_approval.v1',
                approvalStatus: 'open', sessionId: 'session-1', serverId: homeId } }} approval={approval} sessionId="session-1" canApprove chrome="inline" />
            </WithProjection>, createApprovalTestSource());
            const displayed = screen.getTextContent();
            const translated = mode !== 'missing' && mode !== 'off';
            expect(displayed).toContain(mode === 'numbered' ? '2 Zellen ändern?' : translated && mode !== 'different'
                ? german['plugins.documentPreviews.office.confirmEdit'] : summary);
            const translatedDetail = mode === 'translated' || mode === 'numbered' || mode === 'different fields';
            expect(displayed).toContain(translatedDetail ? 'Schreibt die ausgewählten Zellen.\nPrepared detail' : detail);
            if (mode === 'different fields') {
                expect(displayed).toContain('DELETE this file');
                expect(displayed).toContain('Append to this file');
                expect(displayed).not.toContain('Datei überschreiben');
            } else {
                expect(displayed).toContain(translated ? german['plugins.documentPreviews.office.approvalFile'] : 'File');
            }
            expect(displayed).toContain('report.xlsx');
        } finally { setPreferredLanguageFromSettings(previous); }
    });

    it('names an Action that declares neither a question nor a description', async () => {
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const approval = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent' }, requestedSurface: 'agent', secretInputPaths: [],
            qualifiedActionId: 'acme.reports/actions/publish', input: {},
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Run this Action?',
        });
        const pluginUiProjection = { ...EMPTY_PLUGIN_UI_PROJECTION, installedPackagesById: { 'acme.reports': { actionPresentationsById: {
            publish: { title: 'Publish the monthly report', description: null, dangerLevel: 'safe' as const },
        } } } } as unknown as typeof EMPTY_PLUGIN_UI_PROJECTION;
        const screen = await renderWithSessionTranscriptSource(<AppShellPluginUiProjectionValueProvider value={{
            pluginUiProjection, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId: null, platform: 'web', accountLifetime: null,
            reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {},
        }}><ApprovalPromptCard artifact={{ id: 'report-approval', header: { title: approval.summary, kind: 'target_action_approval.v1',
            approvalStatus: 'open', sessionId: 'session-1', serverId: homeId } }} approval={approval} sessionId="session-1" canApprove chrome="inline" />
        </AppShellPluginUiProjectionValueProvider>, createApprovalTestSource());
        expect(screen.getTextContent()).toContain('Publish the monthly report');
    });

    it('says which database, table and kind of change an Agent asks for before Details is opened', async () => {
        const { databaseActionMetadata } = await import('@happier-dev/protocol/actions/databaseActionMetadata');
        const { DATABASE_EDITS_APPLY_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
        const { confirmation, secretInputPaths } = databaseActionMetadata[DATABASE_EDITS_APPLY_ACTION_ID_V1];
        const cell = { type: 'text', value: 'fixture-private-value' };
        const approval = TargetActionApprovalRequestV1Schema.parse(JSON.parse(JSON.stringify({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: 'happier.database/actions/edits/apply',
            approvalInputCustody: 'live_only', secretInputPaths, inputFields: confirmation?.inputFields,
            input: { operation: 'edits.apply', relation: { schema: 'public', name: 'orders' },
                target: { kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                    workspace: { serverId: homeId, workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' },
                    source: { kind: 'env_file', path: '.env', variable: 'DATABASE_URL' } },
                changes: [{ kind: 'update', key: [{ column: 'id', value: cell }], original: [{ column: 'status', value: cell }],
                    values: [{ column: 'status', value: { kind: 'value', cell } }] }] },
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Apply these database changes?',
        })));
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={{ id: 'target-approval', header: { title: approval.summary, kind: 'target_action_approval.v1',
                approvalStatus: 'open', sessionId: 'session-1', serverId: homeId } }}
            approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, createApprovalTestSource());
        const text = screen.getTextContent();
        for (const fact of ['DATABASE_URL', '.env', 'orders', 'Change a row']) expect(text).toContain(fact);
        expect(text).not.toContain('Row keys');
        expect(text).not.toContain('fixture-private-value');
    });

    it('says which database an Agent asks more access to, and the level in words', async () => {
        const { databaseActionMetadata } = await import('@happier-dev/protocol/actions/databaseActionMetadata');
        const { DATABASE_ACCESS_SET_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
        const { confirmation } = databaseActionMetadata[DATABASE_ACCESS_SET_ACTION_ID_V1];
        const approval = TargetActionApprovalRequestV1Schema.parse(JSON.parse(JSON.stringify({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: 'happier.database/actions/access/set',
            secretInputPaths: [], inputFields: confirmation?.inputFields,
            input: { agentAccess: 'readWriteNoApproval',
                target: { kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                    workspace: { serverId: homeId, workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' },
                    source: { kind: 'env_file', path: '.env', variable: 'DATABASE_URL' } } },
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Change access to this database?',
        })));
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={{ id: 'target-approval', header: { title: approval.summary, kind: 'target_action_approval.v1',
                approvalStatus: 'open', sessionId: 'session-1', serverId: homeId } }}
            approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, createApprovalTestSource());
        const text = screen.getTextContent();
        for (const fact of ['DATABASE_URL', '.env', 'Read and write (no approval)']) expect(text).toContain(fact);
        expect(text).not.toContain('readWriteNoApproval');
    });

    it('says why a Workflow asks on a plugin Action request too', async () => {
        const approval = TargetActionApprovalRequestV1Schema.parse(JSON.parse(JSON.stringify({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'system' }, requestedSurface: 'agent',
            qualifiedActionId: 'dev.leads-fixture/actions/update-stage', input: { leadId: 'verdant' },
            sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
            executionOriginV1: { ...workflowApprovalRequest({ approvalProfileSource: 'trigger' }).executionOriginV1, target: undefined, actionId: 'action.invoke' },
            summary: 'Update this lead’s stage?',
        })));
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={{ id: 'target-approval', header: { title: approval.summary, kind: 'target_action_approval.v1',
                approvalStatus: 'open', sessionId: 'session-1', serverId: homeId } }}
            approval={approval} sessionId="session-1" canApprove chrome="inline"
        />, createApprovalTestSource());
        await vi.waitFor(() => expect(screen.findHostByTestId('approval-prompt-reason')).not.toBeNull(), { timeout: 5_000 });
        expect(screen.getTextContent()).toContain('workflows.triggers.guided.profile.stranger.asking');
    });

    function declinedSignIn(status: 'rejected' | 'canceled'): ApprovalRequest {
        return ApprovalRequestSchema.parse({
            v: 1, status, createdAtMs: 1, updatedAtMs: 2,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            actionId: 'mcp.servers.signIn.start',
            actionArgs: { serverId: 'server-1', client: { clientId: 'design-reference-public' } },
            summary: 'Sign in to MCP server.', preview: { summary: 'Sign in to MCP server.' },
            ...(status === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: 2 } } : {}),
        });
    }

    it.each(['rejected', 'canceled'] as const)('reads a %s request as what was asked and that it was declined, with no decision to make', async (status) => {
        const approval = declinedSignIn(status);
        expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval.origin ? approval : { ...approval, origin: { kind: 'transcript_tool_call', sessionId: 'session-1', toolCallId: 'call-1', toolName: 'x' } } as ApprovalRequest))).toBe(true);
        const screen = await renderCard(approval, { chrome: 'inline' });
        expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
        expect(screen.findByTestId('approval-prompt-reject')).toBeNull();
        expect(screen.findByTestId('approval-prompt-declined')).toBeTruthy();
        const text = screen.getTextContent();
        // Its real disposition, and the request's own review fields.
        expect(text).toContain(`approvals.status.${status}`);
        expect(text).toContain('design-reference-public');
        // The title (the page's own rule) says the action once; a summary that only repeats it is not a second line.
        const { resolveApprovalRequestTitle } = await import('@/components/approvals/approvalRequestTitle');
        const title = resolveApprovalRequestTitle({ storedTitle: approval.summary, actionId: approval.actionId,
            actionArgs: approval.actionArgs, status, preview: approval.preview }).title;
        expect(text.split(title).length - 1).toBe(1);
    });

    it('keeps a declined call\'s raw output reachable behind Technical details, never beside the review', async () => {
        const output = '{"status":"failed","code":"approval_rejected"}';
        const screen = await renderCard(declinedSignIn('rejected'), { chrome: 'inline', toolOutput: output });
        expect(screen.getTextContent()).not.toContain('approval_rejected');
        await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
        expect(screen.getTextContent()).toContain('approval_rejected');
        // An open request has no declined output to keep.
        const open = await renderCard({ ...declinedSignIn('rejected'), status: 'open', decision: undefined } as ApprovalRequest, { chrome: 'inline', toolOutput: output });
        expect(open.getTextContent()).not.toContain('approval_rejected');
    });

    function failedWriteFile(): ApprovalRequest {
        return ApprovalRequestSchema.parse({
            v: 1,
            status: 'executed',
            createdAtMs: 1,
            updatedAtMs: 2,
            createdBy: { surface: 'agent', sessionId: 'session-1' },
            requestedSurface: 'agent',
            actionId: 'daemon.filesystem.writeFile',
            actionArgs: { rootPath: '/home/happier/mqa2-c14-clone', path: '.', content: 'C24_FAIL' },
            summary: 'Write . in mqa2-c14-clone.',
            preview: { summary: 'Write . in mqa2-c14-clone.' },
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: {
                executedAtMs: 3,
                ok: true,
                result: { success: false, error: "EISDIR: illegal operation on a directory, open '/home/happier/mqa2-c14-clone'" },
            },
        });
    }

    it('reads a persisted filesystem effect refusal as a plain outcome with the raw error behind Details', async () => {
        const approval = failedWriteFile();
        expect(TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS.some(presents => presents(approval))).toBe(false);
        const screen = await renderCard(approval, { chrome: 'inline' });
        expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('approvals.failureFileWrite');
        // A failure is one compact row: the request's own summary is not repeated under it.
        expect(text).not.toContain('Write . in mqa2-c14-clone.');
        // The executor's own words and its code wait in Details, collapsed.
        expect(text).not.toContain('EISDIR');
        expect(text).not.toContain('filesystem_operation_failed');
        // Nothing is left to approve, so no fact of the request leads the card.
        expect(screen.findByTestId('approvals.first-fact')).toBeNull();
        const expand = async (testID: string) => expandDisclosureAsync(screen.findAllByTestId(testID), testID);
        await expand('approvals.details-disclosure');
        await expand('approvals.technical-details');
        expect(screen.getTextContent()).toContain('EISDIR: illegal operation on a directory');
        expect(screen.getTextContent()).toContain('filesystem_operation_failed');
    });

    function executedConfidentialFill(result: unknown, submit?: Readonly<{ label: string; consequence: string }>): ApprovalRequest {
        const submitControl = submit ? { controlId: 'control-submit', locator: '#submit', ...submit } : undefined;
        return ApprovalRequestSchema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'ui',
            actionId: 'browser.automation.secret.fill', summary: 'Sign in to App Store Connect',
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                serverId: homeId, serverIdentityId: 'srv_stable-home-a', sessionId: 'session-1', machineId: 'machine-exact',
                target: { kind: 'session', sessionId: 'session-1' }, actionId: 'browser.automation.secret.fill', requestId: 'fill-1' },
            actionArgs: { serverId: homeId, sessionId: 'session-1', machineId: 'machine-exact', purpose: 'Sign in',
                browserSessionId: 'browser-1', viewId: 'view-1', tabId: 'tab-1', frameId: 'frame-1',
                documentId: 'document-1', navigationGeneration: 1, origin: 'https://appstoreconnect.apple.com',
                field: { fieldId: 'password', focusId: 'focus-1', locator: '#password' }, ...(submitControl ? { submit: submitControl } : {}) },
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 3, ok: true, result },
        });
    }

    it('reads a settled confidential fill as what was entered and what is still held for the person (lab b-secret F)', async () => {
        const held = await renderCard(executedConfidentialFill({ status: 'filled', code: 'filled' },
            { label: 'Continue', consequence: 'submits' }), { chrome: 'inline' });
        expect(held.findByTestId('approval-prompt-approve')).toBeNull();
        const outcome = held.findByTestId('approval-prompt-confidential-outcome');
        expect(outcome).toBeTruthy();
        const text = held.getTextContent();
        expect(text).toContain('approvals.confidential.filled');
        expect(text).toContain('approvals.confidential.submitHeld');
    });

    it('reads a refused confidential fill as nothing entered, with no held submit', async () => {
        const refused = await renderCard(executedConfidentialFill({ status: 'refused', code: 'target_changed' }), { chrome: 'inline' });
        const refusedText = refused.getTextContent();
        expect(refusedText).toContain('approvals.confidential.targetChanged');
        expect(refusedText).toContain('approvals.confidential.nothingEntered');
        expect(refusedText).not.toContain('approvals.confidential.submitHeld');
    });

    it('says why a Service start failed and offers the same output disclosure as the Service row', async () => {
        const { DaemonLocalServiceLauncherStartResponseV1Schema } = await import('@happier-dev/protocol/local/services/launcher/v1');
        const result = DaemonLocalServiceLauncherStartResponseV1Schema.parse({
            protocolVersion: 1, machineId: 'machine', targetId: 'declared:lumen', status: 'failed',
            reasonCode: 'plugin_managed_service_establishment_failed',
            establishmentFailure: { cause: 'process_exited', exitCode: 1, lastStderrLine: 'Unable to bind listener' },
            snapshot: { v: 1, machineId: 'machine', updatedAt: 10, targets: [{
                id: 'declared:lumen', source: 'managed_service', machineId: 'machine', title: 'Lumen web',
                confidence: 'high', state: 'available', serviceState: 'failed', actions: ['manage'],
                sourceClass: { kind: 'managed_service', managedServiceId: 'lumen' },
                diagnostics: [{ code: 'native_service_output', severity: 'info', message: 'Unable to bind listener' }],
            }] },
        });
        // A stored receipt has passed the settlement owner, which drops the approved input.
        const { execution: _execution, ...request } = failedWriteFile();
        const settled = settleApprovalRequestReplayInputs(ApprovalRequestV2Schema.parse({ ...request, v: 2, status: 'executing',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
                serverId: homeId, serverIdentityId: 'srv_stable-home-a', sessionId: 'session-1',
                actionId: 'localServices.launcher.start', requestId: 'start-1' },
            actionId: 'localServices.launcher.start', summary: 'Start Lumen web',
            actionArgs: { machineId: 'machine', targetId: 'declared:lumen',
                declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'Lumen web' } } } }));
        const approval = ApprovalRequestSchema.parse({ ...settled, status: 'executed',
            execution: { executedAtMs: 3, ok: true, result } });
        const screen = await renderCard(approval, { chrome: 'inline' });
        expect(screen.getTextContent()).toContain('localServices.actions.failure.namedStartFailed');
        expect(screen.findByTestId('approval-prompt-service-start-output-toggle')).toBeTruthy();
        // The output stays closed until asked for.
        expect(screen.getTextContent()).not.toContain('Unable to bind listener');
    });

    it('names the failed action for a failure with no typed copy', async () => {
        const approval = ApprovalRequestSchema.parse({ ...failedWriteFile(), status: 'failed', actionId: 'session.list', actionArgs: {},
            execution: { executedAtMs: 3, ok: false, errorCode: 'boom_happened', error: 'boom_happened' } });
        const screen = await renderCard(approval, { chrome: 'inline' });
        // A failure with no typed copy still names what failed, never the bare "approved action failed".
        expect(screen.getTextContent()).toContain('approvals.failureNamed');
        expect(screen.getTextContent()).not.toContain('approvals.failureGeneric');
    });

    it('says the failed action once: a summary that only repeats its title is not a second line', async () => {
        const { resolveApprovalActionTitle } = await import('./approvalFailureOutcome');
        const base = ApprovalRequestSchema.parse({ ...failedWriteFile(), status: 'failed', actionId: 'session.list', actionArgs: {},
            execution: { executedAtMs: 3, ok: false, errorCode: 'boom_happened', error: 'boom_happened' } });
        const title = resolveApprovalActionTitle(base);
        const screen = await renderCard({ ...base, summary: `${title}.`, preview: { summary: `${title}.` } } as ApprovalRequest, { chrome: 'inline' });
        // The headline already names the action; no subtitle repeats it, with or without its full stop.
        expect(screen.getTextContent()).not.toContain(title);
    });

    it('heads a stale failure as not run, not as the action it never attempted', async () => {
        const approval = ApprovalRequestSchema.parse({ ...failedWriteFile(), status: 'failed',
            execution: { executedAtMs: 3, ok: false, errorCode: 'approval_stale', error: 'approval_stale' } });
        const screen = await renderCard(approval, { chrome: 'inline' });
        const text = screen.getTextContent();
        // Like its sibling "Couldn't finish: <Action>", the not-run headline names the Action it did not run.
        const { resolveApprovalActionTitle } = await import('./approvalFailureOutcome');
        expect(text).toContain(`approvals.failureNotRun:${resolveApprovalActionTitle(approval)}`);
        expect(text).not.toContain('approvals.failureFileWrite');
        expect(text).toContain('approvals.staleFailure');
    });

    it('reads a settled failure as its outcome, then why and what to do in full, no repeated description, Dismiss at its head', async () => {
        const approval = ApprovalRequestSchema.parse({ ...failedWriteFile(), status: 'failed',
            execution: { executedAtMs: 3, ok: false, errorCode: 'approval_stale', error: 'approval_stale' } });
        const screen = await renderCard(approval, { chrome: 'inline' });
        // The outcome heads the card on its own line; the reason is never cut into that truncating line (DESIGN-ACCEPT-152 #5).
        const headline = screen.findAll((node) => node.props?.numberOfLines === 1 && typeof node.props.children === 'string'
            && node.props.children.includes('approvals.failureNotRun'));
        expect(headline.at(0)?.props.children).not.toContain('approvals.staleFailure');
        const reason = screen.findByTestId('approval-prompt-execution-failure');
        expect(reason).toBeTruthy();
        expect(reason?.findAll((node) => typeof node.props?.numberOfLines === 'number')).toHaveLength(0);
        // The live request already says what the Action does; the failure does not repeat it, and says its reason once.
        expect(screen.getTextContent()).not.toContain('Write . in mqa2-c14-clone.');
        expect(screen.getTextContent().match(/approvals\.staleFailure/g)).toHaveLength(1);
        expect(screen.findByTestId('approval-prompt-dismiss')).toBeTruthy();
    });

    it('lists a later settled failure as its head line alone; Open keeps its full cause and recovery one press away', async () => {
        const approval = ApprovalRequestSchema.parse({ ...failedWriteFile(), status: 'failed',
            execution: { executedAtMs: 3, ok: false, errorCode: 'approval_stale', error: 'approval_stale' } });
        const screen = await renderCard(approval, { chrome: 'inline', settledPresentation: 'line',
            location: { kind: 'top', messageId: 'tool:tool-1', seq: 10 } });
        try {
            // What failed, Open and Dismiss: the cause stays in the transcript card Open goes to.
            expect(screen.getTextContent()).toContain('approvals.failureNotRun');
            expect(screen.findByTestId('approval-prompt-execution-failure')).toBeNull();
            expect(screen.getTextContent()).not.toContain('approvals.staleFailure');
            expect(screen.findByTestId('approval-prompt-dismiss')).toBeTruthy();
            await screen.pressByTestIdAsync('approval-prompt-view-tool');
            expect(routerPushSpy).toHaveBeenCalledWith(`/session/session-1?serverId=${encodeURIComponent(homeId)}&jumpSeq=10`);
        } finally { await screen.unmount(); }
        // With nowhere to open, a line would hide the cause: the failure reads in full.
        const unplaced = await renderCard(approval, { chrome: 'inline', settledPresentation: 'line' });
        expect(unplaced.findByTestId('approval-prompt-execution-failure')).toBeTruthy();
    });

    it('heads a non-stale pre-effect failure as not run', async () => {
        const base = localUiApprovalRequest();
        const approval = ApprovalRequestSchema.parse({
            ...base,
            status: 'failed',
            updatedAtMs: 3,
            actionId: 'daemon.filesystem.writeFile',
            actionArgs: { rootPath: '/workspace', path: 'notes.txt', content: 'hello' },
            summary: 'Write notes.txt',
            executionOriginV1: { ...base.executionOriginV1, actionId: 'daemon.filesystem.writeFile' },
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: {
                executedAtMs: 3,
                effectAttempted: false,
                ok: false,
                errorCode: 'approval_context_unavailable',
                error: 'approval_context_unavailable',
            },
        });
        const screen = await renderCard(approval, { chrome: 'inline' });
        const text = screen.getTextContent();
        expect(text).toContain('approvals.failureNotRun');
        expect(text).not.toContain('approvals.failureFileWrite');
    });

    it('dismisses a settled failure on this device only, and keeps open approvals undismissable', async () => {
        storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
        const screen = await renderCard(failedWriteFile(), { chrome: 'inline' });
        await screen.pressByTestIdAsync('approval-prompt-dismiss');
        const { failedApprovalDismissalsState, failedApprovalDismissalScopeKey } = await import('@/sync/domains/state/failedApprovalUiState');
        expect(failedApprovalDismissalsState.read(failedApprovalDismissalScopeKey(storage.getState().profileScope!))?.['approval-1'])
            .toEqual(expect.any(Number));
        expect(readApproval().status).toBe('executed');
        const open = await renderCard(approvalRequest(), { chrome: 'inline' });
        expect(open.findByTestId('approval-prompt-dismiss')).toBeNull();
    });

    it.each(['owner', 'view', 'notGranted', 'readOnly', 'public'] as const)('preserves artifact decision authority on an inactive %s transcript', async access => {
        const approval = localUiApprovalRequest();
        await seedApproval(approval);
        const interaction = deriveReadOnlyTranscriptInteraction(access === 'public' ? deriveTranscriptInteraction({ kind: 'public' }) : deriveTranscriptInteractionFromSession({
            active: false, access: createSessionAccessFixture(access === 'view' ? 'view' : access === 'notGranted' ? 'edit' : 'owner',
                { approveRuntimePermissions: access === 'owner' || access === 'readOnly' }),
        }), access === 'readOnly');
        const source = { ...createApprovalTestSource(), useInteraction: () => interaction };
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
            artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1"
            canApprovePermissions={interaction.canApprovePermissions} disabledReason={interaction.permissionDisabledReason}
        />, source);
        expect(screen.findByTestId('approval-prompt-card')).toBeTruthy();
        const approve = screen.findByTestId('approval-prompt-approve');
        if (access === 'owner') {
            expect(approve).toBeTruthy();
            await screen.pressByTestIdAsync('approval-prompt-approve');
            await expectDecision('approve');
        } else {
            expect(approve).toBeNull();
            expect(readApproval().status).toBe('open');
        }
    });

    it('reads an agent\'s Discussion draft in a Session as the answer it would post, with Post and Decline', async () => {
        const { createWorkflowPublicationApprovalArtifact } = await import('@/dev/testkit/fixtures/workflowPublicationApprovalFixture');
        const approval = ApprovalRequestSchema.parse(JSON.parse(createWorkflowPublicationApprovalArtifact({
            id: 'approval-1', runId: 'run-1', scope: { serverId: homeId, accountId: 'account-1' },
        }).body));
        const screen = await renderCard(approval, { chrome: 'inline' });
        // The same presentation the Discussion's own waiting card draws: the answer, who sees it, then the decision.
        expect(screen.findByTestId('approval-prompt-discussion-draft')).toBeTruthy();
        const text = screen.getTextContent();
        expect(text).toContain('session.collaboration.discussion.draftReview.onlyYou');
        expect(text).toContain('session.collaboration.discussion.draftReview.post');
        expect(text).toContain('session.collaboration.discussion.draftReview.decline');
        // The Action's operands wait behind Details instead of leading the card, and never repeat the answer.
        expect(text).not.toContain('Durable message identity');
        const { readDiscussionDraftApproval } = await import('@/components/approvals/discussionDraftApproval');
        const answer = readDiscussionDraftApproval(approval)?.answer ?? '';
        expect(answer.length).toBeGreaterThan(0);
        expect(text.split(answer)).toHaveLength(2);
    });

    it('shows whom an Agent\'s Discussion draft would mention', async () => {
        const { createWorkflowPublicationApprovalArtifact } = await import('@/dev/testkit/fixtures/workflowPublicationApprovalFixture');
        const reviewer = createSessionFixture();
        storage.getState().applySessions([createSessionFixture({
            id: 'reviewer', serverId: homeId, metadata: { ...reviewer.metadata!, name: 'Release reviewer' },
        })]);
        const request = JSON.parse(createWorkflowPublicationApprovalArtifact({
            id: 'approval-1', runId: 'run-1', scope: { serverId: homeId, accountId: 'account-1' },
        }).body);
        const approval = ApprovalRequestSchema.parse({ ...request, actionArgs: { ...request.actionArgs,
            content: { ...request.actionArgs.content, parts: [
                { t: 'mention', participant: { kind: 'session', sessionId: 'reviewer' } },
                { t: 'text', text: ' please check this.' },
            ] } } });
        const screen = await renderCard(approval, { chrome: 'inline' });
        const text = screen.getTextContent();
        expect(text).toContain('@Release reviewer');
        expect(text).toContain('please check this.');
    });

    it('folds a long Discussion draft behind Show more', async () => {
        const { createWorkflowPublicationApprovalArtifact } = await import('@/dev/testkit/fixtures/workflowPublicationApprovalFixture');
        const request = JSON.parse(createWorkflowPublicationApprovalArtifact({
            id: 'approval-1', runId: 'run-1', scope: { serverId: homeId, accountId: 'account-1' },
        }).body);
        const approval = ApprovalRequestSchema.parse({ ...request, actionArgs: { ...request.actionArgs,
            content: { ...request.actionArgs.content, parts: [{ t: 'text', text: '**Verdict: yes.**\n\nThe rest.' }] } } });
        const screen = await renderCard(approval, { chrome: 'inline' });
        expect(screen.getTextContent()).toContain('Verdict: yes.');
        expect(screen.findByTestId('approval-prompt-discussion-draft.fold')).toBeNull();
        const body = screen.findByTestId('approval-prompt-discussion-draft.body')!;
        await act(async () => {
            for (const node of body.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function').slice(0, 1)) {
                node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 900 } } });
            }
        });
        expect(screen.findByTestId('approval-prompt-discussion-draft.fold')).toBeTruthy();
    });

    it('reads a summary that only repeats the Action title once', async () => {
        const repeated = await renderCard({ ...approvalRequest(), actionId: 'browser.view.open', actionArgs: {}, summary: 'Open browser view', preview: undefined });
        expect(repeated.getTextContent().match(/browser\.view\.open|Open browser view/g)).toHaveLength(1);
        // A summary that adds only a full stop or another case is the same words.
        const stopped = await renderCard({ ...approvalRequest(), actionId: 'browser.view.open', actionArgs: {}, summary: 'Open browser view.', preview: undefined });
        expect(stopped.getTextContent().match(/browser\.view\.open|Open browser view/g)).toHaveLength(1);
    });

    it('names a declared Session reference on the same Home used by the approval decision', async () => {
        const fixture = createSessionFixture();
        if (!fixture.metadata) throw new Error('Missing Session metadata fixture');
        // Another Session than the one asking: the card sits in the asking Session, which it never names again.
        storage.getState().applySessions([createSessionFixture({
            id: 'session-2', serverId: homeId,
            metadata: { ...fixture.metadata, name: 'Release captain' },
        })]);
        const screen = await renderCard({ ...approvalRequest(), actionId: 'session.turn.cancel',
            actionArgs: { sessionId: 'session-2' } });
        expect(screen.getTextContent()).toContain('Release captain');
        expect(screen.getTextContent()).not.toContain('session-2');
    });

    it('shows an Agent instructions edit as its proposed document diff, not raw Action fields', async () => {
        const screen = await renderCard({ ...approvalRequest(), actionId: 'prompt_doc.update', summary: 'Update its instructions',
            actionArgs: { artifactId: 'instructions-doc', title: 'Release captain', markdown: 'Check prerelease versions first.' } });
        expect(screen.findByTestId('approval-prompt-prompt-doc-diff')).toBeTruthy();
        expect(screen.getTextContent()).toContain('sessionInstructions.nextBoundary');
    });

    describe('an Agent instructions edit that has settled', () => {
        const proposed = { actionId: 'prompt_doc.update', summary: 'Update its instructions',
            actionArgs: { artifactId: 'instructions-doc', title: 'Release captain', markdown: 'Check prerelease versions first.',
                expectedRevision: { headerVersion: 1, bodyVersion: 1 } } };
        const settledText = async (patch: Record<string, unknown>) => {
            const screen = await renderCard(ApprovalRequestSchema.parse({ ...approvalRequest(), ...proposed, ...patch }), { chrome: 'inline' });
            return screen.getTextContent();
        };

        it('says the previous instructions were kept when it was denied or canceled, with no promise to apply', async () => {
            for (const status of ['rejected', 'canceled'] as const) {
                const text = await settledText(status === 'rejected' ? { status, decision: { kind: 'reject', decidedAtMs: 2 } } : { status });
                expect(text).toContain('sessionInstructions.saveDenied');
                expect(text).not.toContain('sessionInstructions.nextBoundary');
            }
        });

        it('says a denied edit\'s outcome once: the kept instructions, not a second generic Rejected line', async () => {
            const screen = await renderCard(ApprovalRequestSchema.parse({ ...approvalRequest(), ...proposed,
                status: 'rejected', decision: { kind: 'reject', decidedAtMs: 2 } }), { chrome: 'inline' });
            expect(screen.getTextContent()).toContain('sessionInstructions.saveDenied');
            expect(screen.findAllByTestId('approval-prompt-declined')).toHaveLength(0);
        });

        it('says it updated, and when it applies, once the write executed', async () => {
            const text = await settledText({ status: 'executed', decision: { kind: 'approve', decidedAtMs: 2 },
                execution: { executedAtMs: 3, ok: true } });
            expect(text).toContain('sessionInstructions.updated');
            expect(text).toContain('sessionInstructions.nextBoundary');
            expect(text).not.toContain('sessionInstructions.saveConflict');
        });

        it('reports a revision mismatch as the conflict it is, and still-pending as waiting', async () => {
            expect(await settledText({ status: 'failed', decision: { kind: 'approve', decidedAtMs: 2 },
                execution: { executedAtMs: 3, ok: false, errorCode: 'version_mismatch', error: 'version_mismatch' } }))
                .toContain('sessionInstructions.saveConflict');
            const pending = await settledText({});
            expect(pending).toContain('sessionInstructions.nextBoundary');
            expect(pending).not.toContain('sessionInstructions.updated');
            expect(pending).not.toContain('sessionInstructions.saveDenied');
        });
    });

    it('keeps the failure code behind Technical details when a specialized body replaces the Details card', async () => {
        const failed = ApprovalRequestSchema.parse({ ...approvalRequest(), status: 'failed', actionId: 'prompt_doc.update', summary: 'Update its instructions',
            actionArgs: { artifactId: 'instructions-doc', title: 'Release captain', markdown: 'Check prerelease versions first.' },
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 3, ok: false, errorCode: 'prompt_doc_unavailable', error: 'prompt_doc_unavailable' } });
        const screen = await renderCard(failed, { chrome: 'inline' });
        // The specialized body is shown in place of the generic fields card.
        expect(screen.findByTestId('approval-prompt-prompt-doc-diff')).toBeTruthy();
        expect(screen.getTextContent()).not.toContain('prompt_doc_unavailable');
        await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
        expect(screen.getTextContent()).toContain('prompt_doc_unavailable');
    });

    it('withholds approve for a released V1 request, says why on the card, and keeps rejection', async () => {
        const screen = await renderCard(approvalRequest());
        // A grey Approve with no visible reason reads as broken: the card names the earlier format in place.
        expect(screen.findByTestId('approval-prompt-cannot-run')).toBeTruthy();
        expect(screen.getTextContent()).toContain('approvals.cannotRunLegacy');
        expect(screen.findByTestId('approval-prompt-approve')?.props).toMatchObject({
            disabled: true, accessibilityHint: 'approvals.cannotRunLegacy',
        });
        expect(screen.findByTestId('approval-prompt-reject')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('approval-prompt-approve');
        expect(readApproval().status).toBe('open');
        await screen.pressByTestIdAsync('approval-prompt-reject');
        await expectDecision('reject');
        expect(readApproval().status).toBe('rejected');
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    it('renders canonical invitation context without revealing its bearer', async () => {
        const bearer = 'a'.repeat(43);
        const screen = await renderCard(await invitationApprovalRequest());
        expect(screen.getTextContent()).toContain('Acme Platform');
        expect(screen.getTextContent()).toContain('a•••@example.com');
        expect(screen.getTextContent()).not.toContain(bearer);
        expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).toBe(false);
    });

    it('withholds approval when required invitation context is unavailable while preserving rejection', async () => {
        const screen = await renderCard(await invitationApprovalRequest(false));
        expect(screen.findByTestId('approvals.unrepresentable-details')).not.toBeNull();
        expect(screen.getTextContent()).toContain('approvals.unsafeDetailsTitle');
        expect(screen.getTextContent()).not.toContain('a'.repeat(43));
        expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).toBe(true);
        expect(screen.findByTestId('approval-prompt-reject')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('approval-prompt-approve');
        expect(readApproval().status).toBe('open');
        await screen.pressByTestIdAsync('approval-prompt-reject');
        await expectDecision('reject');
        expect(readApproval().status).toBe('rejected');
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    it('opens the originating transcript tool when a location is available', async () => {
        const screen = await renderCard(approvalRequest(), {
            location: { kind: 'top', messageId: 'tool:tool-1', seq: 10 },
        });
        await screen.pressByTestIdAsync('approval-prompt-view-tool');
        expect(routerPushSpy).toHaveBeenCalledWith(`/session/session-1?serverId=${encodeURIComponent(homeId)}&jumpSeq=10`);
    });

    it('places the primary approve action last, after the reject action', async () => {
        const screen = await renderCard(approvalRequest());
        const order = collectRenderedTestIds(screen.tree.toJSON());
        expect(order.indexOf('approval-prompt-approve')).toBeGreaterThanOrEqual(0);
        expect(order.indexOf('approval-prompt-reject')).toBeGreaterThanOrEqual(0);
        expect(order.indexOf('approval-prompt-approve')).toBeGreaterThan(order.indexOf('approval-prompt-reject'));
    });

    it('approves through the real Action front door and Artifact decision owner', async () => {
        const screen = await renderCard(localUiApprovalRequest());
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await expectDecision('approve');
        expect(runtimePermissionDecisionSpy).not.toHaveBeenCalled();
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    it('rejects on the real Session Home when the artifact header does not name a route', async () => {
        const screen = await renderCard(approvalRequest(), { header: false });
        await screen.pressByTestIdAsync('approval-prompt-reject');
        await expectDecision('reject');
        expect(readApproval().status).toBe('rejected');
        expect(runtimePermissionDecisionSpy).not.toHaveBeenCalled();
    });

    it.each([
        { asker: 'the viewer', accountId: 'account-1', createdBy: { surface: 'cli' as const, sessionId: 'session-1' },
            label: 'approvals.cancelRequest', status: 'canceled' },
        { asker: 'another person', accountId: 'account-2', createdBy: { surface: 'cli' as const, sessionId: 'session-1' },
            label: 'common.decline', status: 'rejected' },
        { asker: 'an agent signed in as the viewer', accountId: 'account-1',
            createdBy: { surface: 'agent' as const, sessionId: 'session-1', agentId: 'codex' }, label: 'common.decline', status: 'rejected' },
    ])('answers a request from $asker as the Inbox does', async ({ accountId, createdBy, label, status }) => {
        const request = localUiApprovalRequest();
        const surface = createdBy.surface;
        const approval = ApprovalRequestV2Schema.parse({ ...request, createdBy, requestedSurface: surface,
            executionOriginV1: { ...request.executionOriginV1, surface, accountId } });
        storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
        const previous = getAppliedActiveServerSnapshot();
        const available = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        try {
            const screen = await renderCard(approval);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(label), { timeout: 5_000 });
            await screen.pressByTestIdAsync('approval-prompt-reject');
            await vi.waitFor(() => expect(readApproval().status).toBe(status), { timeout: 5_000 });
            await screen.unmount();
        } finally {
            publishAppliedActiveServerSnapshot(previous, available);
        }
    });

    it.each([
        { asker: 'the viewer', accountId: 'account-1', answers: true },
        { asker: 'another person', accountId: 'account-2', answers: false },
    ])('lets someone who may only view the Session answer a request from $asker: $answers', async ({ accountId, answers }) => {
        const request = localUiApprovalRequest();
        const approval = ApprovalRequestV2Schema.parse({ ...request, createdBy: { surface: 'cli', sessionId: 'session-1' },
            executionOriginV1: { ...request.executionOriginV1, accountId } });
        storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
        const previous = getAppliedActiveServerSnapshot();
        const available = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        try {
            await seedApproval(approval);
            const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
                artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1"
                canApprovePermissions={false} disabledReason="readOnly" chrome="inline"
            />, createTestSessionTranscriptSource({ sessionId: 'session-1', navigate: routerPushSpy,
                interaction: { canSendMessages: false, canApprovePermissions: false },
                actions: { respondToPermission: runtimePermissionDecisionSpy, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} } }));
            await waitForHomeGovernance(() => {
                expect(Boolean(screen.findByTestId('approval-prompt-approve'))).toBe(answers);
                expect(screen.getTextContent().includes('session.sharing.permissionApprovalsDisabledReadOnly')).toBe(!answers);
            });
            if (answers) {
                await screen.pressByTestIdAsync('approval-prompt-reject');
                await vi.waitFor(() => expect(readApproval().status).toBe('canceled'), { timeout: 5_000 });
            }
            await screen.unmount();
        } finally {
            publishAppliedActiveServerSnapshot(previous, available);
        }
    });

    it('routes a V2 durable approval through this device profile for the same stable Home', async () => {
        home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine-exact' });
            expect(envelope.input).toEqual({ artifactId: 'approval-1', decision: 'approve',
                serverIdentityId: 'srv_stable-home-a', originServerId: 'local-A' });
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                requestId: envelope.requestId, execution: { ok: true, result: { status: 'executed' } } }) };
        } });
        const screen = await renderCard(daemonApprovalRequest());
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await vi.waitFor(() => expect(home.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
        expect(home.requestsFor('/v1/actions/approval.request.decide')[0]?.serverId).toBe(homeId);
        expect(daemonRpc).not.toHaveBeenCalled();
        expect(readApproval()).toMatchObject({ status: 'approved', decision: { kind: 'approve' } });
        expect(home.artifacts(headerHomeId).list()).toEqual([]);
    });

    it('does not locally replay a V2 approval when the exact daemon reports approval_stale', async () => {
        home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine-exact' });
            expect(envelope.input).toEqual({ artifactId: 'approval-1', decision: 'approve',
                serverIdentityId: 'srv_stable-home-a', originServerId: 'local-A' });
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                requestId: envelope.requestId, execution: { ok: false, errorCode: 'approval_stale', error: 'approval_stale',
                    effectAttempted: false, details: { reason: 'home_changed' } } }) };
        } });
        const screen = await renderCard(daemonApprovalRequest());
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await vi.waitFor(() => expect(home.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
        expect(home.requestsFor('/v1/actions/approval.request.decide')[0]?.serverId).toBe(homeId);
        expect(daemonRpc).not.toHaveBeenCalled();
        expect(home.requests.filter(request => request.path.includes('/sessions/'))).toEqual([]);
        // The refusal is recorded, so the card settles on it (owner ruling C3) and nothing is sent again.
        await vi.waitFor(() => expect(screen.findByTestId('approval-prompt-approve')).toBeFalsy());
        expect(home.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
    });

    it('asks again when the check that ran after Approve failed, and is answered by that second press', async () => {
        home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => ({
            body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                requestId: ExternalActionRequestEnvelopeV1Schema.parse(body).requestId,
                execution: { ok: true, result: { status: 'open' } } }) }) });
        const request = daemonApprovalRequest();
        const run = { automationId: 'automation-1', triggerId: 'trigger-1', runId: 'run-1' };
        const failedCheck = ApprovalRequestV2Schema.parse({ ...request, automaticChecks: {
            phase: 'override', humanApprovalRequired: true, humanDecision: { kind: 'approve', decidedAtMs: 2 },
            subjects: [], selectionStatus: 'ready', notices: [], consents: [], runs: [run],
            selected: [{ automationId: run.automationId, triggerId: run.triggerId, phase: 'before', actionIds: [request.actionId],
                mode: 'wait', onFailure: 'ask', triggerRevision: 1, workflowId: 'workflow-1', workflowRevision: 1, ownerAccountId: 'account-1' }],
            results: [{ ...run, outcome: 'failed', reason: 'command_failed' }],
        } });
        await seedApproval(request);
        let show: (approval: ApprovalRequest) => void = () => undefined;
        function LiveCard() {
            const [approval, setApproval] = React.useState<ApprovalRequest>(request);
            show = setApproval;
            return <ApprovalPromptCard artifact={approvalArtifact(homeId)} approval={approval} sessionId="session-1" canApprove />;
        }
        const screen = await renderWithSessionTranscriptSource(<LiveCard />, createApprovalTestSource());
        const decisions = () => home.requestsFor('/v1/actions/approval.request.decide').length;
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await vi.waitFor(() => expect(decisions()).toBe(1));
        await vi.waitFor(() => expect(screen.findByTestId('approval-prompt-approve')).toBeNull());

        await React.act(async () => { show(failedCheck); });
        expect(screen.findByTestId('approval-prompt-reject')).not.toBeNull();
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await vi.waitFor(() => expect(decisions()).toBe(2));
        await vi.waitFor(() => expect(screen.findByTestId('approval-prompt-approve')).toBeNull());
    });

    it('settles a recorded stale decision on the card itself, with no modal repeating it', async () => {
        // Owner ruling C3: the decision was saved and its effect refused as stale, so the card reads
        // "Request not run" from the settled record; a dialog saying the same thing is a second message.
        home.answer(homeId, '/v1/actions/approval.request.decide', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                requestId: envelope.requestId, execution: { ok: true, result: { status: 'failed',
                    execution: { executedAtMs: 3, ok: false, errorCode: 'approval_stale', error: 'approval_stale' } } } }) };
        } });
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderCard(daemonApprovalRequest());
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await vi.waitFor(() => expect(home.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1));
        await vi.waitFor(() => expect(screen.findByTestId('approval-prompt-approve')).toBeFalsy());
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('says on the card that a request whose stored input no longer fits its Action cannot run, and keeps Deny', async () => {
        // Owner ruling C3: the canonical executor resolver already knows this request can never run
        // (`invalid_input`), so the card says so in place; Approve is withheld and no modal appears.
        const request = daemonApprovalRequest();
        const unrunnable = withApiAdmission({ ...request, actionArgs: { sessionId: 'session-1', retiredOption: true } });
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderCard(unrunnable);
        expect(screen.findByTestId('approval-prompt-cannot-run')).toBeTruthy();
        expect(screen.findByTestId('approval-prompt-approve')?.props).toMatchObject({
            disabled: true, accessibilityHint: 'approvals.cannotRun',
        });
        await screen.pressByTestIdAsync('approval-prompt-approve');
        expect(Modal.alert).not.toHaveBeenCalled();
        expect(readApproval().status).toBe('open');
        await screen.pressByTestIdAsync('approval-prompt-reject');
        await expectDecision('reject');
        expect(readApproval().status).toBe('rejected');
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('fails closed on an API approval whose daemon placement is missing, and says so on the card', async () => {
        // Owner ruling C3: no Machine is recorded to run it, so the card says so in place and keeps Deny; no modal.
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderCard(unplacedApiApprovalRequest());
        expect(screen.findByTestId('approval-prompt-cannot-run')).toBeTruthy();
        expect(screen.getTextContent()).toContain('approvals.cannotRunNoMachine');
        expect(screen.findByTestId('approval-prompt-approve')?.props).toMatchObject({
            disabled: true, accessibilityHint: 'approvals.cannotRunNoMachine',
        });
        await screen.pressByTestIdAsync('approval-prompt-approve');
        expect(daemonRpc).not.toHaveBeenCalled();
        expect(Modal.alert).not.toHaveBeenCalled();
        expect(readApproval().status).toBe('open');
        expect(screen.findByTestId('approval-prompt-reject')?.props.disabled).toBe(false);
    });

    it('fails closed when the immutable Home identity is unavailable even with a saved different Home', async () => {
        const approval = daemonApprovalRequest();
        approval.executionOriginV1.serverIdentityId = 'srv_missing-home';
        const screen = await renderCard(withApiAdmission(approval), { serverId: headerHomeId });
        await screen.pressByTestIdAsync('approval-prompt-approve');
        expect(daemonRpc).not.toHaveBeenCalled();
        expect(readApproval(headerHomeId).status).toBe('open');
        expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).toBe(true);
        expect(screen.findByTestId('approval-prompt-reject')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('actionConfirmations.homeUnavailable');
    });


    it.each(['built-in', 'plugin'] as const)('withdraws an unreachable %s request only for its requester', async (family) => {
        for (const isRequester of [false, true]) {
            const id = isRequester ? 'own-withdrawal' : 'other-withdrawal';
            const builtIn = localUiApprovalRequest(headerHomeId);
            const origin = { ...builtIn.executionOriginV1, serverIdentityId: 'srv_missing-home',
                accountId: isRequester ? 'account-1' : 'account-2' };
            const approval = family === 'built-in' ? ApprovalRequestV2Schema.parse({ ...builtIn, executionOriginV1: origin })
                : TargetActionApprovalRequestV1Schema.parse({
                    v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
                    createdBy: { surface: 'system', sessionId: 'session-1' }, requestedSurface: 'ui',
                    qualifiedActionId: 'dev.leads-fixture/actions/update-stage', input: { stage: 'qualified' },
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-generation', installSource: 'npm' },
                    policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
                    replayPlacement: { serverId: headerHomeId, machineId: 'machine-1' },
                    executionOriginV1: { ...origin, machineId: 'machine-1', actionId: 'action.invoke' }, summary: 'Update the lead stage?',
                });
            const header = 'kind' in approval ? buildTargetActionApprovalArtifactHeaderV1(approval) : buildApprovalRequestArtifactHeaderV1(approval);
            const seeded = await home.artifacts(headerHomeId).handle('/v1/artifacts', {
                method: 'POST', body: JSON.stringify({ id, header: encodePlainArtifactStoredContent(header),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }),
            });
            expect(seeded?.ok).toBe(true);
            const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard
                artifact={{ id, header: { ...header, serverId: headerHomeId } }}
                approval={approval} sessionId="session-1" canApprove chrome="inline"
            />, { ...createApprovalTestSource(), serverId: headerHomeId });
            expect(screen.getTextContent()).toContain('actionConfirmations.homeUnavailable');
            expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).toBe(true);
            expect(screen.getTextContent()).toContain(isRequester ? 'approvals.cancelRequest' : 'common.decline');
            expect(screen.findByTestId('approval-prompt-reject')?.props.disabled).toBe(!isRequester);
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.alert).mockClear();
            await screen.pressByTestIdAsync('approval-prompt-reject');
            expect(Modal.alert).not.toHaveBeenCalled();
            const read = () => JSON.parse(home.artifacts(headerHomeId).readPlainBody(id) ?? 'null');
            if (isRequester) await vi.waitFor(() => expect(read()).toMatchObject({ status: 'canceled' }));
            else expect(read()).toMatchObject({ status: 'open' });
            const updates = home.requestsFor(`/v1/artifacts/${id}`).filter(request => request.input !== null);
            expect(updates.map(request => request.serverId)).toEqual(isRequester ? [headerHomeId] : []);
        }
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    it('retains exact-route decisions for a V2 approval stamped by the UI/Home owner', async () => {
        const screen = await renderCard(localUiApprovalRequest(headerHomeId), { serverId: headerHomeId });
        await screen.pressByTestIdAsync('approval-prompt-approve');
        await expectDecision('approve', headerHomeId);
        expect(home.artifacts(homeId).list()).toEqual([]);
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    it('keeps V1 on its explicitly scoped route without attempting cross-device replay', async () => {
        const screen = await renderCard(approvalRequest(), { serverId: v1HomeId });
        await screen.pressByTestIdAsync('approval-prompt-reject');
        await expectDecision('reject', v1HomeId);
        expect(readApproval(v1HomeId).status).toBe('rejected');
        expect(home.artifacts(homeId).list()).toEqual([]);
        expect(daemonRpc).not.toHaveBeenCalled();
    });
});
