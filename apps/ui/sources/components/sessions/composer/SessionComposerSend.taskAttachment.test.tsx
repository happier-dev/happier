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
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';

import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { IModal } from '@/modal';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { readSessionDraftValue, writeSessionDraftValue } from '@/dev/testkit/sessionDraftRepositoryTestkit';
import { MINIMUM_CLI_PENDING_QUEUE_V2_VERSION } from '@/utils/system/versionUtils';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';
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
type Scenario = 'scoped' | 'full' | 'refused' | 'refusedFull' | 'own' | 'retry';
type Boundary = Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>;
type PendingRequest = { localId: string; requestedAction: { v: 1; kind: string }; content: { t: string; v: { meta: unknown } } };
let scenario: Scenario;
let boundaries: Boundary[] = [];
let taskReads: (string | null)[] = [];
let pendingRequests: PendingRequest[] = [];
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
        const { text, structuredInput } = SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.parse(input);
        return { ok: true, text, structuredInput, stagedMediaHandles: [] };
    },
    request: async (url, init) => {
        const address = new URL(String(url));
        const path = address.pathname;
        if (path === taskPath) {
            taskReads.push(new Headers(init?.headers).get('authorization'));
            return scenario === 'refused' || scenario === 'refusedFull'
                ? Response.json({ error: 'task_storage_unavailable' }, { status: 503 })
                : Response.json(task);
        }
        if (path === pendingPath && init?.method === 'POST') {
            const request = JSON.parse(String(init.body)) as PendingRequest;
            pendingRequests.push(request);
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
    remoteSends = [];
    prepareCalls = [];
    actionRequests = [];
    projectionReads = 0;
    boundaryErrors = [];
    showAlert.mockClear();
});

describe('Task attachments sent from the open Session composer', () => {
    it.each(['scoped', 'full', 'refused', 'refusedFull', 'own', 'retry'] as const)('sends an attached Task (%s)', async target => {
        scenario = target;
        const scope = runtime.accountScope;
        if (!scope) throw new Error('Expected the mounted Account');
        const scoped = target === 'scoped' || target === 'refused';
        const machine = {
            serverUrl: 'https://session-pane.test', serverIdentityId: runtime.serverIdentityId, accountId, machineId, sessionId,
            tokenEpoch: 0, accessClass: 'full' as const, requesterInvocation: 'optional' as const,
            machine: {
                active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
            ...(target === 'own' ? {} : { custodian: { accountId: 'lender', displayName: 'Lender' }, sharedMachineRole: 'use' as const }),
            ...(scoped ? { sessionStart: 'scoped' as const } : {}),
        };
        boundaries = [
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
        await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({
            id: machineId, accountId,
            machine: { ...boundaries[0]!.machineProjection, access: boundaries[0]!.machine.access },
        })]);
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: runtime.serverId, active: true, activeAt: Date.now(),
            agentState: { controlledByUser: true }, pendingVersion: 2, pendingCount: 0,
            metadata: { machineId, host: 'test-home', flavor: 'codex', path: '/repo', homeDir: '/repo',
                version: MINIMUM_CLI_PENDING_QUEUE_V2_VERSION },
        })]);
        expect((await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: runtime.serverId, forceRefresh: true, hydrateMessages: false,
        })).kind).toBe('available');
        storage.getState().applySettingsLocal({ sessionMessageSendMode: scoped ? 'server_pending' : 'agent_queue' });
        writeExistingSessionDraft({ scope, sessionId, patch: { text } });
        if (target === 'retry') {
            projectSettledNewSessionFirstTurn({ authorScope: scope, sessionId, localId: firstTurnLocalId, text }, null, {
                text, structuredInput: { composerAttachments: [attachment] },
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
        const observed = () => JSON.stringify({ requests: actionRequests, projectionReads, boundaryErrors, alerts: showAlert.mock.calls, draft: draft()?.composer.text.value });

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
        if (scoped) {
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
    });
});
