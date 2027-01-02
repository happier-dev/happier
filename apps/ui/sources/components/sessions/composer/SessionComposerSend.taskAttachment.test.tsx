import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PluginManifestV2Schema } from '@happier-dev/protocol';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { SessionPendingMessageComposerAdmissionPrepareRequestV1Schema } from '@happier-dev/protocol/sessions/userMessageRpc';
import { isSessionOpenRequestV1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { openMachineSessionSecretGrantV1, SessionLentAccountsResponseV1Schema, SessionSecretGrantRequestV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { CLAUDE_CONNECTED_ACCOUNT_SERVICE, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';

import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEnabledMachinePluginIntentReadFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createHydratedPlainMachineFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { IModal } from '@/modal';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { readSessionDraftValue, writeSessionDraftValue } from '@/dev/testkit/sessionDraftRepositoryTestkit';
import { MINIMUM_CLI_PENDING_QUEUE_V2_VERSION } from '@/utils/system/versionUtils';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { PLUGIN_MANIFEST as CLAUDE_MANIFEST } from '../../../../../../packages/plugins/claude/src/manifest';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '../../../../../../packages/plugins/codex/src/manifest';
import { installAgentInputCommonModuleMocks } from '../agentInput/agentInputTestHelpers';

const showAlert = vi.fn<IModal['alert']>();
installAgentInputCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert: showAlert } }).module,
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () => ({
    ...(await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
    useFocusEffect: () => {}, useIsFocused: () => true,
}));
vi.mock('react-native-safe-area-context', async () => (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock());
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'div' }));
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', async () => {
    const { emptyBundledPluginUiAssetsModule } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const { projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const declarations = await Promise.all([
        { displayName: 'Codex', packageName: '@happier-dev/plugins-codex', ...await import('../../../../../../packages/plugins/codex/src/manifest') },
        { displayName: 'Claude', packageName: '@happier-dev/plugins-claude', ...await import('../../../../../../packages/plugins/claude/src/manifest') },
    ].map(async ({ displayName, packageName, PLUGIN_MANIFEST }) => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
        const declaration = { pluginId: manifest.id, pluginVersion: manifest.version, displayName, packageName,
            normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest), artifactGraphs: [],
            collectionContracts: [], declaredExecution: { daemonActions: false, contributionPoints: false } };
        return { ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration };
    }));
    return { ...emptyBundledPluginUiAssetsModule, BUNDLED_PLUGIN_UI_APP_DECLARATIONS: declarations };
});

const { installSessionPaneRuntimeTestHarness } = await import('../panes/sessionPaneRuntimeTestHarness');
const { storage } = await import('@/sync/domains/state/storage');
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { SessionView } = await import('../shell/SessionView');
const { projectSettledNewSessionFirstTurn } = await import('../new/navigation/presentCreatedNewSession');
const { writeExistingSessionDraft, getSessionComposerDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');

const accountId = 'account-a';
const machineId = 'task-machine';
const sessionId = 's1';
const taskPath = '/v1/tasks/account-a/attached';
const pendingPath = '/v2/sessions/s1/pending';
const token = createAccountTokenForTests(accountId, { currentAccount: true });
const text = 'Here is the attached Task';
const firstTurnLocalId = 'original-first-turn';
const attachment = {
    v: 1 as const, instanceId: 'task-attachment', attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, key: 'attached-task',
    value: {
        v: 1,
        entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('attached') },
        sourceInstance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: '00000000-0000-4000-8000-000000000001' },
    },
    presentation: { label: 'Selected Task', typeLabel: 'Task' },
};
const attachmentId = buildQualifiedPluginContributionKey(TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1);
const projection = PluginProjectionV2Schema.parse({
    v: 2, generation: 1, familiesById: { composerAttachments: {
        family: 'composerAttachments', entriesById: {
            [attachmentId]: {
                id: attachmentId, pluginId: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.pluginId,
                identity: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, occurrenceId: 'task-attachment',
                definition: PluginManifestV2Schema.parse(TRIAGE_MANIFEST).contributes.composerAttachments
                    ?.find(entry => entry.id === TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.localId),
            },
        },
    } },
});
const task = TaskResourceV1Schema.parse({
    ownerAccountId: accountId, taskId: 'attached', access: 'owner',
    encryptionMode: 'plain', encryptedDataKey: null, version: 1,
    content: { t: 'plain', v: {
        id: 'attached', title: 'The exact Task title', notes: 'The exact Task notes',
        done: false, createdAt: 1, updatedAt: 1,
    } },
});
const grantPath = '/v1/sessions/s1/machine-secret-grants';
const installationId = 'task-machine-installation';
const installationKeys = installationKeyPairFixture(new Uint8Array(32).fill(27));
const installationSeed = new Uint8Array(32).fill(74);
const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
const loanAccountId = 'lent-account';
const freshAccessToken = 'fresh-test-access';
type Renewal = 'expiredLoan' | 'renewalRefused';
type Scenario = Renewal | 'stopped' | 'away' | 'startRefused' | 'scoped' | 'full' | 'refused' | 'refusedFull' | 'own' | 'retry' | 'sharedWriter';
type Boundary = Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>;
type PendingRequest = { localId: string; requestedAction: { v: 1; kind: string }; content: { t: string; v: { meta: unknown } } };
let scenario: Scenario;
let boundaries: Boundary[] = [];
let taskReads: (string | null)[] = [];
let pendingRequests: PendingRequest[] = [];
let pendingAuthors: (string | null)[] = [];
let openRequests: (string | null)[] = [];
let hostReady = true;
let loan: Awaited<ReturnType<typeof lentCredential>> | undefined;
let renewalRequests: unknown[] = [];
let installedLoanExpiresAt = 1;
let deliveryEvents: string[] = [];

async function lentCredential(target: Renewal) {
    const refused = target === 'renewalRefused';
    const manifest = PluginPortableReleaseManifestV1Schema.parse(refused ? CLAUDE_MANIFEST : CODEX_MANIFEST);
    const service = refused ? CLAUDE_CONNECTED_ACCOUNT_SERVICE : OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE;
    const ref = { service, accountId: loanAccountId };
    const modeId = manifest.contributes.connectedAccountDescriptors?.find(entry => entry.id === service.localId)?.authentication.defaultModeId;
    if (!modeId) throw new Error('Expected the bundled authentication mode');
    const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref, authenticationModeId: modeId, revisionSemantics: 'revisioned', credentialRevision,
        configurationRevision: null, metadata: refused ? { kind: 'token', displayName: 'Lent account' } : { kind: 'oauth', scopes: [] },
        content: { t: 'plain', v: { v: 1, values: refused ? { token: 'test-setup-token' }
            : { accessToken: freshAccessToken, refreshToken: 'test-refresh', expiresAtMs: String(Date.now() + 3_600_000) } } } });
    const subject = { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'connectedService', ...ref } };
    const recipient = await createXWingDraft11Recipient(installationSeed);
    const existing = SessionLentAccountsResponseV1Schema.parse({
        lent: {
            homeId: runtime.serverIdentityId, custodianAccountId: 'lender', subjects: [subject],
            installation: {
                accessClass: 'restricted', installationId,
                installationMlDsa65PublicKey: encodeBase64(installationKeys.publicKey, 'base64url'),
                installationXWingPublicKey: encodeBase64(recipient.publicKey, 'base64url'),
            },
        },
    });
    return { credential, subject, existing };
}
let remoteSends: unknown[] = [];
let prepareCalls: unknown[] = [];
let actionRequests: string[] = [];
let projectionReads = 0;
let boundaryErrors: string[] = [];

const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token },
    features: () => {
        const features = createRootLayoutFeaturesResponse();
        features.capabilities.session.pendingInput = { protocolVersion: 5 };
        return features;
    },
    rpc: async (method, input, targetId) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            projectionReads++;
            return { protocolVersion: 1, projection };
        }
        if (targetId !== sessionId || method !== SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1) {
            throw new RpcError('Method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
        }
        prepareCalls.push(input);
        if (!hostReady || (scenario === 'expiredLoan' && installedLoanExpiresAt <= Date.now())) throw new RpcError('Method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
        const { text, structuredInput } = SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.parse(input);
        return { ok: true, text, structuredInput, stagedMediaHandles: [] };
    },
    request: async (url, init) => {
        const address = new URL(String(url));
        const path = address.pathname;
        if (loan && path === grantPath + '/lent' && init?.method === 'GET') {
            return Response.json(loan.existing);
        }
        if (loan && path === '/v4/connect/qualified/credential' && init?.method === 'GET') {
            return Response.json(loan.credential);
        }
        if (loan && path === grantPath && init?.method === 'POST') {
            renewalRequests.push(JSON.parse(String(init.body)));
            deliveryEvents.push('grant');
            return Response.json({ ok: true, grants: [] });
        }
        if (path === taskPath) {
            deliveryEvents.push('task');
            taskReads.push(new Headers(init?.headers).get('authorization'));
            return scenario === 'refused' || scenario === 'refusedFull'
                ? Response.json({ error: 'task_storage_unavailable' }, { status: 503 })
                : Response.json(task);
        }
        if (path === pendingPath && init?.method === 'POST') {
            const request = JSON.parse(String(init.body)) as PendingRequest;
            if (isSessionOpenRequestV1(request.content?.v)) {
                deliveryEvents.push('start');
                openRequests.push(new Headers(init?.headers).get('authorization'));
                if (scenario === 'startRefused') {
                    return Response.json({ code: 'held_by_person' }, { status: 409 });
                }
            } else {
                deliveryEvents.push('message');
                pendingRequests.push(request);
                pendingAuthors.push(new Headers(init?.headers).get('authorization'));
            }
            return Response.json({ requestedAction: request.requestedAction, pending: { localId: request.localId } });
        }
        if (path.startsWith('/v1/actions/action.spec.get') || path.startsWith('/v1/actions/session.message.send')) actionRequests.push(path);
        for (const boundary of boundaries) {
            try {
                const response = await boundary.handle(address, init);
                if (response) return response;
            } catch (error) {
                boundaryErrors.push(String(error));
                throw error;
            }
        }
        return null;
    },
});

let mounted: Awaited<ReturnType<typeof renderScreen>> | undefined;
afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
    boundaries = [];
    taskReads = [];
    pendingRequests = [];
    pendingAuthors = [];
    openRequests = [];
    hostReady = true;
    loan = undefined;
    renewalRequests = [];
    installedLoanExpiresAt = 1;
    deliveryEvents = [];
    remoteSends = [];
    prepareCalls = [];
    actionRequests = [];
    projectionReads = 0;
    boundaryErrors = [];
    showAlert.mockClear();
});

describe('Task attachments sent from the open Session composer', () => {
    async function sendAttachedTask(target: Scenario) {
        scenario = target;
        const scope = runtime.accountScope;
        if (!scope) throw new Error('Expected the mounted Account');
        const sharedWriter = target === 'sharedWriter';
        if (target === 'expiredLoan' || target === 'renewalRefused') {
            loan = await lentCredential(target);
        }
        if (loan || sharedWriter) {
            const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } =
                await import('@/sync/domains/plugins/availability/projection');
            await ensureBundledPluginUiDeclarationsLoaded();
            replacePluginAccountAvailabilityProjection({ scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [],
                intentReads: sharedWriter ? [{
                    pluginId: TRIAGE_MANIFEST.id,
                    response: createEnabledMachinePluginIntentReadFixture(PluginPortableReleaseManifestV1Schema.parse(TRIAGE_MANIFEST)),
                }] : [],
            } });
        }
        const stopped = loan !== undefined || target === 'stopped' || target === 'away' || target === 'startRefused';
        hostReady = !stopped;
        const scoped = stopped || target === 'scoped' || target === 'refused';
        const machine = {
            serverUrl: 'https://session-pane.test', serverIdentityId: runtime.serverIdentityId, accountId, machineId, sessionId,
            tokenEpoch: 0, ...(loan ? { installationId } : {}), accessClass: stopped ? 'restricted' as const : 'full' as const, requesterInvocation: 'optional' as const,
            machine: {
                active: target !== 'away', activeAt: Date.now(), presenceProtocolVersion: 1,
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            } satisfies Parameters<typeof createMachineFixture>[0],
            ...(target === 'own' ? {} : { custodian: { accountId: 'lender', displayName: 'Lender' }, sharedMachineRole: 'use' as const }),
            ...(scoped ? { sessionStart: 'scoped' as const } : {}),
        };
        boundaries = sharedWriter ? [] : [
            await createExternalActionAccountHttpBoundary({ ...machine, actionId: 'action.spec.get',
                execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), {
                    surface: 'ui', includeOutputSchema: false,
                }) }) }),
            await createExternalActionAccountHttpBoundary({ ...machine, actionId: 'session.message.send',
                execute: input => {
                    remoteSends.push(input);
                    if (typeof input !== 'object' || input === null || !('localId' in input)) throw new Error('Expected the sent draft identity');
                    return { status: 'accepted', localId: input.localId };
                } }),
        ];
        await publishMachineInventoryForTest(scope, sharedWriter ? [] : [createHydratedPlainMachineFixture({
            id: machineId, accountId,
            machine: { ...boundaries[0]!.machineProjection, access: boundaries[0]!.machine.access },
        })]);
        const session = createSessionFixture({
            id: sessionId, serverId: runtime.serverId, active: !stopped, activeAt: Date.now(),
            agentState: { controlledByUser: true }, pendingVersion: 2, pendingCount: 0,
            ...(sharedWriter ? { access: createSessionAccessFixture('edit') } : {}),
            metadata: { ...(sharedWriter ? {} : { machineId }), host: 'test-home', flavor: 'codex', path: '/repo', homeDir: '/repo',
                version: MINIMUM_CLI_PENDING_QUEUE_V2_VERSION },
        });
        storage.getState().applySessions([session]);
        expect((await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: runtime.serverId, forceRefresh: true, hydrateMessages: false,
        })).kind).toBe('available');
        storage.getState().applySettingsLocal({
            sessionMessageSendMode: scoped ? 'server_pending' : 'agent_queue',
            ...(stopped ? { sessionInactiveResumePolicy: 'when_available' as const } : {}),
        });
        writeExistingSessionDraft({ scope, sessionId, patch: { text } });
        if (target === 'retry') {
            projectSettledNewSessionFirstTurn({ authorScope: scope, sessionId, localId: firstTurnLocalId, text }, null, {
                text, structuredInput: { v: 1, composerAttachments: [attachment] },
            });
        } else {
            writeSessionDraftValue(scope, sessionId, 'structuredInput.composerAttachments', [attachment]);
        }
        const draft = () => getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId });
        expect(draft()?.composer.text.value).toBe(text);

        mounted = await renderScreen(
            <SessionView id={sessionId} routeServerId={runtime.serverId} surfaceFocusedOverride surfaceVisibleOverride />,
            { wrapper: runtime.Wrapper },
        );
        const send = mounted.tree.root.findAll(node => typeof node.type === 'string'
            && node.props.testID === 'session-composer-send' && typeof node.props.onPress === 'function').at(-1);
        if (!send) throw new Error('Expected the mounted composer Send button');
        expect(send.props.disabled).not.toBe(true);
        await act(async () => { send.props.onPress(); });
        const observed = () => JSON.stringify({ requests: actionRequests, projectionReads, boundaryErrors, taskReads: taskReads.length, prepares: prepareCalls.length, alerts: showAlert.mock.calls, draft: draft()?.composer.text.value });

        if (target === 'stopped' || target === 'expiredLoan') {
            await vi.waitFor(() => {
                if (!openRequests.length && !showAlert.mock.calls.length) expect(openRequests).toHaveLength(1);
            });
            expect(openRequests, observed()).toEqual([`Bearer ${token}`]);
            expect(taskReads).toEqual([]);
            expect(prepareCalls).toEqual([]);
            expect(pendingRequests).toEqual([]);
            if (target === 'expiredLoan') {
                expect(deliveryEvents).toEqual(['grant', 'start']);
                expect(renewalRequests).toHaveLength(1);
                const request = SessionSecretGrantRequestV1Schema.parse(renewalRequests[0]);
                expect(request).toMatchObject({ operation: 'set', sessionId, machineId, installationId, grants: [loan?.subject] });
                if (request.operation !== 'set' || !request.grants[0]) throw new Error('Expected the renewed loan');
                const renewed = await openMachineSessionSecretGrantV1({
                    issuer: { homeId: runtime.serverIdentityId, accountId }, grant: request.grants[0], sessionCipher: null,
                    sessionId, machineId, installationId, installationXWingSeed: installationSeed,
                });
                expect(renewed).toMatchObject({
                    kind: 'connectedService', credentialRevision, payload: { values: { accessToken: freshAccessToken } },
                });
                if (renewed?.kind !== 'connectedService') throw new Error('Expected a renewed connected account');
                installedLoanExpiresAt = Number(renewed.payload.values.expiresAtMs);
                expect(installedLoanExpiresAt).toBeGreaterThan(Date.now());
                expect(renewed.payload.values).not.toHaveProperty('refreshToken');
            }
            await act(async () => {
                hostReady = true;
                storage.getState().applySessions([{ ...session, active: true, activeAt: Date.now() }]);
            });
        }
        if (target === 'renewalRefused') {
            await vi.waitFor(() => expect(openRequests.length + showAlert.mock.calls.length).toBeGreaterThan(0));
            expect(deliveryEvents).toEqual([]);
            expect(showAlert.mock.calls.at(-1)?.[1]).toBe('session.startFailure.cause.connected_account_own_machine_required');
            const detailsButton = showAlert.mock.calls.at(-1)?.[2]?.find(button => button.text === 'approvals.technicalDetails');
            expect(detailsButton).toBeDefined();
            await act(async () => { detailsButton?.onPress?.(); });
            expect(showAlert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('connected_account_own_machine_required'));
            expect(prepareCalls).toEqual([]);
            expect(actionRequests).toEqual([]);
            expect(draft()?.composer.text.value).toBe(text);
            expect(readSessionDraftValue(scope, sessionId, 'structuredInput.composerAttachments')).toEqual([attachment]);
            return;
        }
        if (target === 'away' || target === 'startRefused') {
            await vi.waitFor(() => expect(showAlert).toHaveBeenCalled());
            expect(showAlert.mock.calls.at(-1)?.[1]).toBe(target === 'away'
                ? 'errors.machineNotAnswering' : 'errors.sessionHeldByPerson');
            expect(openRequests).toEqual(target === 'away' ? [] : [`Bearer ${token}`]);
            expect(taskReads).toEqual([]);
            expect(prepareCalls).toEqual([]);
            expect(pendingRequests).toEqual([]);
            expect(actionRequests).toEqual([]);
            expect(draft()?.composer.text.value).toBe(text);
            expect(readSessionDraftValue(scope, sessionId, 'structuredInput.composerAttachments')).toEqual([attachment]);
            return;
        }

        if (target === 'refused' || target === 'refusedFull') {
            const detailsButton = await vi.waitFor(() => {
                const button = showAlert.mock.calls.flatMap(([, , buttons]) => buttons ?? [])
                    .find(button => button.text === 'approvals.technicalDetails');
                expect(button, observed()).toBeDefined();
                return button!;
            });
            expect(showAlert.mock.calls.at(-1)?.[1]).toBe('session.runtimeFailure.composerAttachmentUnreadable');
            await act(async () => { detailsButton.onPress?.(); });
            expect(showAlert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('task_storage_unavailable'));
            expect(taskReads).toEqual([`Bearer ${token}`]);
            expect(draft()?.composer.text.value).toBe(text);
            expect(readSessionDraftValue(scope, sessionId, 'structuredInput.composerAttachments')).toEqual([attachment]);
            expect(pendingRequests).toEqual([]);
            if (scoped) expect(actionRequests).toEqual([]);
            expect(remoteSends).toEqual([]);
            expect(prepareCalls).toEqual([]);
            return;
        }
        const projection = /The exact Task title[\s\S]*The exact Task notes/;
        if (sharedWriter) {
            await vi.waitFor(() => expect(pendingRequests, observed()).toHaveLength(1), { timeout: 3500 });
            expect(pendingAuthors).toEqual([`Bearer ${token}`]);
            expect(taskReads).toEqual([`Bearer ${token}`]);
            expect(pendingRequests[0]?.localId).toBeTruthy();
            expect(pendingRequests[0]?.content).toMatchObject({ t: 'plain', v: { role: 'user', content: { type: 'text', text } } });
            expect(readHappierStructuredInputV1FromMeta(pendingRequests[0]?.content.v.meta)
                ?.composerAttachments).toEqual([
                { ...attachment, presentation: { ...attachment.presentation, dispatchContext: expect.stringMatching(projection) } },
            ]);
            expect(openRequests).toEqual([]);
            expect(actionRequests).toEqual([]);
            expect(remoteSends).toEqual([]);
            expect(prepareCalls).toEqual([]);
        } else if (scoped) {
            await vi.waitFor(() => expect(pendingRequests, observed()).toHaveLength(1), { timeout: 3500 });
            expect(taskReads).toEqual([`Bearer ${token}`]);
            expect(prepareCalls).toHaveLength(1);
            expect(prepareCalls[0]).toMatchObject({ text, structuredInput: { composerAttachments: [
                { ...attachment, presentation: { ...attachment.presentation, dispatchContext: expect.stringMatching(projection) } },
            ] } });
            expect(JSON.stringify(prepareCalls)).not.toContain(token);
            expect(pendingRequests[0]?.requestedAction.kind).toBe('enqueue');
            expect(readHappierStructuredInputV1FromMeta(pendingRequests[0]?.content.v.meta)
                ?.composerAttachments?.[0]?.presentation.dispatchContext).toMatch(projection);
            expect(actionRequests).toEqual([]);
            expect(remoteSends).toEqual([]);
        } else {
            await vi.waitFor(() => expect(remoteSends, observed()).toHaveLength(1), { timeout: 3500 });
            expect(taskReads).toEqual(target === 'own' ? [] : [`Bearer ${token}`]);
            expect(remoteSends[0]).toMatchObject({ message: text, structuredInput: { composerAttachments: [{
                ...attachment, presentation: target === 'own' ? attachment.presentation
                    : { ...attachment.presentation, dispatchContext: expect.stringMatching(projection) },
            }] } });
            if (target === 'retry') expect(remoteSends[0]).toMatchObject({ localId: firstTurnLocalId });
            expect(JSON.stringify(remoteSends)).not.toContain(token);
            expect(pendingRequests).toEqual([]);
        }
        await vi.waitFor(() => expect(draft()?.composer.text.value ?? '', observed()).toBe(''), { timeout: 3500 });
        expect(showAlert).not.toHaveBeenCalled();
        if (sharedWriter) expect(pendingRequests).toHaveLength(1);
        if (target === 'expiredLoan') expect(deliveryEvents).toEqual(['grant', 'start', 'task', 'message']);
    }

    it.each(['scoped', 'full', 'refused', 'refusedFull', 'own', 'retry'] as const)('sends an attached Task (%s)', sendAttachedTask);
    it('sends one message and the writer’s Task to a shared Session without a visible Machine', () => sendAttachedTask('sharedWriter'));
    it('starts a stopped Session before reading and sending the attached Task', () => sendAttachedTask('stopped'));
    it('keeps the text and Task when the computer is away', () => sendAttachedTask('away'));
    it('keeps the text and Task when Home refuses the start', () => sendAttachedTask('startRefused'));
    it('renews an expired lent account before starting and sending the attached Task', () => sendAttachedTask('expiredLoan'));
    it('keeps the text and Task when renewal requires the person’s own computer', () => sendAttachedTask('renewalRefused'));
});
