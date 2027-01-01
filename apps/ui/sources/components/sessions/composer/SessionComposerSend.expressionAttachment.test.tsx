import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { deliverServerSocketUpdate } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { MINIMUM_CLI_PENDING_QUEUE_V2_VERSION } from '@/utils/system/versionUtils';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SessionSendUserTextInputSchema } from '@happier-dev/protocol/actions/specs/session/messages';
import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { PluginManifestV2Schema } from '@happier-dev/protocol';
import { PluginProjectionV2Schema, type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { PLUGIN_MANIFEST as APP_CONTEXT_MANIFEST } from '../../../../../../packages/plugins/app-context/src/manifest';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { ExpressionAttachmentHandler } from '@/components/expressions/ExpressionComposerControl';
import type { AgentInputExtraActionChip } from '../agentInput/agentInputContracts';
import { SESSION_RECIPIENT_CHIP_KEY } from '../agentInput/definitions/createRecipientActionChip';
import { SessionTalkPicker } from '../agentInput/routing/SessionTalkPicker';
import { DESIGN_PLUGIN_ID } from '../../../../../../packages/plugins/design/src/actions/designActionIds';
import { DESIGN_MIX_ATTACHMENT_ID } from '../../../../../../packages/plugins/design/src/actions/designAttachmentIds';
import { designExploreBadge, DesignExploreAttachmentValueSchema } from '../../../../../../packages/plugins/design/src/artifacts/designExplore';
import { getSessionComposerDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { writeSessionDraftValue } from '@/dev/testkit/sessionDraftRepositoryTestkit';
import { resolveMessageComposerExpressions } from '../transcript/composerAttachments/messageComposerAttachments';
import { buildExpressionAttachment } from '@/components/expressions/expressionChoice';
import { MENTION_KIND_V1, buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { __DEV__?: boolean }).__DEV__ = false;
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    View: 'View', Text: 'Text', Pressable: 'Pressable', ActivityIndicator: 'ActivityIndicator',
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const modalMock = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('@/modal', async () => {
    const mock = (await import('@/dev/testkit/mocks/modal')).createModalModuleMock();
    mock.spies.alert.mockImplementation((...args: unknown[]) => modalMock.alert(...args));
    return mock.module;
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' }).module);
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons', Octicons: 'Octicons' }));
vi.mock('react-native-safe-area-context', () => ({
    initialWindowMetrics: { frame: { x: 0, y: 0, width: 0, height: 0 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } },
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    SafeAreaInsetsContext: undefined,
}));
vi.mock('expo-router/build/react-navigation/native/index', () => ({ ...createReactNavigationNativeMock(), useFocusEffect: () => {}, useIsFocused: () => true }));
vi.mock('@/components/sessions/transcript/AgentContentView', () => ({
    AgentContentView: (props: { input?: React.ReactNode; content?: React.ReactNode; placeholder?: React.ReactNode }) =>
        React.createElement('AgentContentView', props, props.content, props.placeholder, props.input),
}));
vi.mock('@/components/sessions/shell/view/SessionPaneHeader', () => ({ SessionPaneHeader: () => null }));
vi.mock('@/components/sessions/transcript/ChatList', () => ({ ChatList: () => null }));
vi.mock('@/components/ui/empty/EmptyMessages', () => ({ EmptyMessages: () => null }));
vi.mock('@/components/ui/forms/Deferred', () => ({ Deferred: ({ children }: React.PropsWithChildren) => children }));
vi.mock('@/components/sessions/actions/SessionHeaderActionMenu', () => ({ SessionHeaderActionMenu: () => null }));
vi.mock('@/components/sessions/attachments/AttachmentFilePicker', () => ({ AttachmentFilePicker: () => null }));
vi.mock('@/components/ui/code/editor/CodeEditor', () => ({ CodeEditor: () => null }));
vi.mock('@/components/sessions/agentInput', () => ({
    AgentInput: (props: Record<string, unknown>) => React.createElement('AgentInput', props),
}));

const { installSessionPaneRuntimeTestHarness } = await import('../panes/sessionPaneRuntimeTestHarness');
const installation = installationKeyPairFixture(new Uint8Array(32).fill(7));
const machine = { ...createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' }),
    installationId: 'expression-test-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
    operationProtocolCapabilitiesRevision: 1,
};
const promptDocId = '401ce9f5-771b-486e-b4fc-362bae06427c';
const promptArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
const promptCatalog = createPromptLibraryCatalogBoundary({ records: [{
    key: 'invocations', value: { v: 1, entries: [{
        id: 'custom-review', token: '/my-review', title: 'My review', target: { kind: 'doc', artifactId: promptDocId },
        behavior: 'insert_and_send', allowArgs: true, availableIn: 'session_only',
    }] },
}] });
const submitted: Array<ReturnType<typeof SessionSendUserTextInputSchema.parse>> = [];
const sourceInvocationWrites: string[] = [];
let refuseSend = false;
let projection: PluginProjectionV2 | undefined;
let pendingReply: ReturnType<typeof createDeferred<void>> | undefined;
const sockets = new Set<Socket>();
const actionPaths = new Set<string>();
const promptPaths = new Set<string>();
const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    onHttpRequest: url => {
        const path = new URL(String(url)).pathname;
        if (path.startsWith('/v1/actions/')) actionPaths.add(path);
        if (path.includes('/artifacts') || path.includes('/prompt-library') || path.includes('/sessions/s1/')) promptPaths.add(path);
    },
    configureSocket: (socket) => { sockets.add(socket); },
    rpc: async method => {
        if (projection && method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection };
        }
        throw new RpcError('Daemon method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
    },
    request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        const promptResponse = await promptCatalog.handle(path, init) ?? await promptArtifacts.handle(path, init);
        if (promptResponse) return promptResponse;
        if (path === '/v1/machines') return Response.json([machine]);
        if (path === '/v1/machines/m1') return Response.json({ machine });
        if (path === '/v1/machines/read-batch') return Response.json({
            results: [{ machineId: machine.id, status: 'found', machine }],
        });
        if (path === '/v1/machines/managed/actions/list') return Response.json({ machines: [] });
        if (path === '/v2/sessions/s1/messages' && init?.method === 'POST') {
            const { localId } = JSON.parse(String(init.body));
            sourceInvocationWrites.push(localId);
            return Response.json({ didWrite: true, message: { id: localId, seq: 3, localId, createdAt: 3 } });
        }
        if (path.startsWith('/v2/sessions/s1/messages/by-local-id/')) return new Response(null, { status: 404 });
        if (!path.startsWith('/v1/actions/action.spec.get') && !path.startsWith('/v1/actions/session.message.send')) return null;
        const actionId = path.startsWith('/v1/actions/action.spec.get') ? 'action.spec.get' : 'session.message.send';
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        if (path.endsWith('/execution-authorization')) {
            return Response.json({ v: 1, token: 'expression-test', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId),
                binding: { accountId: 'account-a', authentication: { kind: 'account', tokenEpoch: 0 },
                    serverIdentityId: 'srv_session_pane', machineId: machine.id, installationId: machine.installationId,
                    custodianAccountId: 'account-a', accountEncryptionMode: 'plain', actionId,
                    requestId: envelope.requestId, target: envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
        }
        let result: unknown;
        if (path.endsWith('/action.spec.get')) {
            result = { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), { surface: 'ui', includeOutputSchema: false }) };
        } else {
            if (envelope.v !== 1) throw new Error('Expected the plain Session message request');
            const message = SessionSendUserTextInputSchema.parse(envelope.input);
            submitted.push(message);
            await pendingReply?.promise;
            if (refuseSend) return Response.json({ v: 1, actionId, requestId: envelope.requestId,
                execution: { ok: false, errorCode: 'forbidden', error: 'forbidden' } });
            result = { status: 'accepted', localId: message.localId };
        }
        return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } });
    },
});
const { storage } = await import('@/sync/domains/state/storage');
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { SessionView } = await import('../shell/SessionView');

function seedReviewPrompt() {
    promptArtifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id: promptDocId, title: 'My review', headerVersion: 1, bodyVersion: 1, isDecrypted: true,
        rawHeader: { v: 1, kind: 'prompt_doc.v2', title: 'My review' },
        body: JSON.stringify({ v: 1, markdown: 'Review $ARGUMENTS for regressions.', createdAtMs: 1, updatedAtMs: 1 }),
        seq: 1, createdAt: 1, updatedAt: 1,
    }, 'account-a'));
}

async function prepareMainComposer(sessionId = 's1') {
    const scope = runtime.accountScope;
    if (!scope) throw new Error('Expected the restored Account');
    storage.getState().applySessions([sessionId, 's2'].map(id => createSessionFixture({
        id, serverId: runtime.serverId, active: true,
        pendingVersion: 2, pendingCount: 0, agentState: { controlledByUser: true },
        metadata: {
            machineId: 'm1', host: 'test-home', flavor: 'codex', path: '/tmp', homeDir: '/tmp',
            version: MINIMUM_CLI_PENDING_QUEUE_V2_VERSION,
        },
    })));
    storage.getState().applyMachines([createMachineFixture({
        id: 'm1', activeAt: Date.now(),
        access: createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' }).access,
    })], true, { sourceServerId: runtime.serverId });
    await publishMachineInventoryForTest(scope, [storage.getState().machines.m1!]);
    expect((await sync.ensureSessionVisibleForMessageRoute(sessionId, {
        serverId: runtime.serverId, forceRefresh: true, hydrateMessages: false,
    })).kind).toBe('available');
    storage.getState().applySettingsLocal({ sessionMessageSendMode: 'agent_queue' });
    const openSession = () => renderScreen(
        <SessionView id={sessionId} routeServerId={runtime.serverId} surfaceFocusedOverride surfaceVisibleOverride />,
        { wrapper: runtime.Wrapper },
    );
    return { scope, openSession };
}

describe('Main Session composer send', () => {
    it('retries the undelivered first message from the receiving Session and clears its draft after acceptance', async () => {
        const { preserveCreatedSessionDraftAfterUnacceptedFirstTurn } = await import('../new/modules/newSessionDraftLifecycle');
        const { UndeliveredFirstMessageNotice } = await import('../bots/draft/BotDraftNeedsStrip');
        const { scope, openSession } = await prepareMainComposer();
        submitted.length = 0;
        modalMock.alert.mockClear();
        const message = 'Continue the first Bot turn';
        const localId = 'original-bot-first-send';
        const address = { kind: 'session' as const, sessionId: 's1' };
        expect(preserveCreatedSessionDraftAfterUnacceptedFirstTurn({ scope, sessionId: address.sessionId,
            draftText: message, messageLocalId: localId })).toBe(true);
        const screen = await openSession();
        const input = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
        const text = () => typeof input().props.value === 'string' ? input().props.value : input().props.value.getPrompt();
        const send = () => (input().props.onSend as () => void)();
        try {
            expect(text()).toBe(message);
            expect(input().props.cardNotice).toMatchObject({ type: UndeliveredFirstMessageNotice });

            refuseSend = true;
            await act(async () => send());
            await vi.waitFor(() => expect(modalMock.alert).toHaveBeenCalled());
            expect(submitted).toMatchObject([{ sessionId: address.sessionId, message, localId }]);
            expect(text()).toBe(message);
            expect(input().props.cardNotice).toMatchObject({ type: UndeliveredFirstMessageNotice });

            refuseSend = false;
            await act(async () => send());
            await vi.waitFor(() => expect(input().props.cardNotice).toBeUndefined());
            expect(submitted).toMatchObject(Array.from({ length: 2 }, () => ({ sessionId: address.sessionId, message, localId })));
            expect(text()).toBe('');
        } finally {
            refuseSend = false;
            await screen.unmount();
        }
    });

    it('uses the Task first-turn row as the only retry notice while it is visible', async () => {
        const { preserveCreatedSessionDraftAfterUnacceptedFirstTurn } = await import('../new/modules/newSessionDraftLifecycle');
        const { projectSettledNewSessionFirstTurn } = await import('../new/navigation/presentCreatedNewSession');
        const { useSessionPendingMessages } = await import('@/sync/store/hooks');
        const { PendingMessagesTranscriptBlock } = await import('../pending/PendingMessagesTranscriptBlock');
        const sessionId = 'task-live-replay';
        const { scope } = await prepareMainComposer(sessionId);
        const text = 'Carry the Task forward';
        const localId = 'task-live-replay-first-turn';
        expect(preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
            scope, sessionId, draftText: text, messageLocalId: localId, taskFirstTurn: {},
        })).toBe(true);
        projectSettledNewSessionFirstTurn({ authorScope: scope, sessionId, localId, text }, null);
        function PendingTranscript() {
            const { messages, discarded } = useSessionPendingMessages(sessionId, undefined, scope);
            return <PendingMessagesTranscriptBlock sessionId={sessionId} serverId={runtime.serverId}
                pendingMessages={messages} discardedMessages={discarded} />;
        }
        const screen = await renderScreen(<>
            <SessionView id={sessionId} routeServerId={runtime.serverId} surfaceFocusedOverride surfaceVisibleOverride />
            <PendingTranscript />
        </>, {
            wrapper: runtime.Wrapper,
            createNodeMock: () => Object.assign(new EventTarget(), {
                getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 400, height: 100 }),
                measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 400, 100),
                scrollTop: 0, scrollLeft: 0,
            }),
        });
        try {
            expect(screen.findByTestId(`pendingMessages.retrySend:${localId}`)).toBeTruthy();
            expect(screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)?.props.cardNotice).toBeUndefined();
        } finally {
            await screen.unmount();
        }
    });

    it.each(['committed', 'queued', 'edited'] as const)(
        'shows a reloaded Task first turn once and settles it when the exact message arrives (%s)', async (arrival) => {
        const sessionId = `task-first-turn-${arrival}`;
        const { preserveCreatedSessionDraftAfterUnacceptedFirstTurn } = await import('../new/modules/newSessionDraftLifecycle');
        const { flushSessionDraftLocally, reloadSessionDraftFromLocalPersistence, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } =
            await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { useSessionPendingMessages } = await import('@/sync/store/hooks');
        const { PendingMessagesTranscriptBlock } = await import('../pending/PendingMessagesTranscriptBlock');
        const { scope } = await prepareMainComposer(sessionId);
        const text = 'Carry the reloaded Task forward';
        const localId = `task-first-send-${arrival}`;
        const address = { kind: 'session' as const, sessionId };
        expect(preserveCreatedSessionDraftAfterUnacceptedFirstTurn({ scope, sessionId,
            draftText: text, messageLocalId: localId, taskFirstTurn: {} })).toBe(true);
        const edited = arrival === 'edited' ? 'Keep my later edit' : text;
        if (edited !== text) writeExistingSessionDraft({ scope, sessionId, patch: { text: edited } });
        await flushSessionDraftLocally({ scope, address });
        resetSessionDraftRepositoryForTests();
        await reloadSessionDraftFromLocalPersistence({ scope, address });
        function PendingTranscript() {
            const { messages, discarded } = useSessionPendingMessages(sessionId, undefined, scope);
            return <PendingMessagesTranscriptBlock sessionId={sessionId} serverId={runtime.serverId}
                pendingMessages={messages} discardedMessages={discarded} />;
        }
        const screen = await renderScreen(<>
            <SessionView id={sessionId} routeServerId={runtime.serverId} surfaceFocusedOverride surfaceVisibleOverride />
            <PendingTranscript />
        </>, {
            wrapper: runtime.Wrapper,
            createNodeMock: () => Object.assign(new EventTarget(), {
                getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 400, height: 100 }),
                measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 400, 100),
                scrollTop: 0, scrollLeft: 0,
            }),
        });
        const composerText = () => {
            const value = screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)?.props.value;
            return typeof value === 'string' ? value : value?.getPrompt();
        };
        try {
            const bubbleCount = screen.findAllHostsByTestId(`pendingMessages.message:${localId}`)
                .filter(row => row.props.accessibilityLabel === text).length;
            expect(Number(composerText() === edited) + bubbleCount).toBe(1);
            const arrived = (id: string, seq: number) => act(async () => {
                if (arrival === 'queued') {
                    storage.getState().upsertPendingMessage(sessionId, {
                        id, localId: id, text, createdAt: seq, updatedAt: seq,
                        source: 'server_pending', deliveryStatus: 'queued', messageRole: 'user', authorAccountId: scope.accountId,
                        localAuthorScope: scope,
                        rawRecord: { role: 'user', content: { type: 'text', text } },
                    });
                } else {
                    const socket = [...sockets].find(candidate => candidate.connected
                        && typeof candidate.auth === 'object' && candidate.auth.clientPurpose === 'sync');
                    if (!socket) throw new Error('Expected the active Home socket');
                    deliverServerSocketUpdate(socket, { id: `${id}-echo`, seq, createdAt: seq,
                        body: { t: 'new-message', sid: sessionId, delivery: 'full', message: {
                            id, seq, localId: id, sidechainId: null, createdAt: seq, updatedAt: seq,
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
                        } },
                    });
                }
            });
            await arrived('another-task-send', 2);
            expect(composerText()).toBe(edited);
            await arrived(localId, 3);
            await vi.waitFor(() => {
                expect(composerText()).toBe(arrival === 'edited' ? edited : '');
                expect(getSessionComposerDraftSnapshot(scope, address)?.localSupplement.undeliveredFirstMessage).toBeUndefined();
            });
        } finally {
            await screen.unmount();
            storage.setState({ sessionPending: {}, sessionMessages: {} });
            resetSessionDraftRepositoryForTests();
        }
    });

    it('sends only the newest attached page after the composer reopens', async () => {
        const { appendHostComposerAttachment } = await import('../presentation/sessionComposerPresentationTargets');
        const { scope, openSession } = await prepareMainComposer();
        submitted.length = 0;
        const identity = CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1;
        const id = buildQualifiedPluginContributionKey(identity);
        const definition = PluginManifestV2Schema.parse(APP_CONTEXT_MANIFEST).contributes.composerAttachments
            ?.find(entry => entry.id === identity.localId);
        projection = PluginProjectionV2Schema.parse({
            v: 2, generation: 1, familiesById: { composerAttachments: {
                family: 'composerAttachments', entriesById: {
                    [id]: { id, pluginId: identity.pluginId, identity, occurrenceId: 'page-attachment', definition },
                },
            } },
        });
        let screen = await openSession();
        const input = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
        const earlier = {
            v: 1 as const, instanceId: 'earlier-page', key: 'earlier-record',
            attachment: CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1,
            value: { navigation: { area: 'hub', screen: 'first', title: 'First page' }, commands: [] },
            presentation: { label: 'First page', typeLabel: 'Current page' },
        };
        const latest = {
            ...earlier, instanceId: 'latest-page', key: 'latest-record',
            value: { navigation: { area: 'hub', screen: 'second', title: 'Second page' }, commands: [] },
            presentation: { ...earlier.presentation, label: 'Second page' },
        };
        try {
            await act(async () => {
                (input().props.onChangeText as (text: string) => void)('Review this page');
                for (const attachment of [earlier, latest]) {
                    expect(appendHostComposerAttachment({
                        scope, ref: { kind: 'session', sessionId: 's1' }, attachment,
                    }).status).toBe('applied');
                }
            });
            await screen.unmount();
            screen = await openSession();
            await vi.waitFor(() => expect(input().props.hasSendableAttachments).toBe(true));
            await act(async () => (input().props.onSend as () => void)());
            await vi.waitFor(() => expect(submitted).toHaveLength(1));
            expect(submitted[0]).toMatchObject({
                message: 'Review this page',
                structuredInput: { composerAttachments: [latest] },
            });
        } finally {
            projection = undefined;
            await screen.unmount();
        }
    });

    it('sends the expanded text of a custom slash invocation', async () => {
        submitted.length = 0;
        modalMock.alert.mockClear();
        seedReviewPrompt();
        const { openSession } = await prepareMainComposer();
        const screen = await openSession();
        const input = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
        try {
            await act(async () => (input().props.onChangeText as (text: string) => void)('/my-review parser'));
            await act(async () => (input().props.onSend as () => void)());
            await vi.waitFor(() => expect(submitted, JSON.stringify({
                actions: [...actionPaths], requests: [...promptPaths], notices: modalMock.alert.mock.calls,
            })).toHaveLength(1));
            expect(submitted[0]).toMatchObject({ sessionId: 's1', message: 'Review parser for regressions.' });
        } finally {
            await screen.unmount();
        }
    });

    it.each([false, true])('alerts and preserves a draft containing a missing attachment chip (with prose: %s)', async (withProse) => {
        const { scope, openSession } = await prepareMainComposer();
        submitted.length = 0;
        modalMock.alert.mockClear();
        const ref = buildMentionRefV1('attachment', 'missing-upload');
        const tokenText = formatInlineReferenceTokenV1({ label: 'missing.png', ref });
        const before = withProse ? 'See ' : '';
        const after = withProse ? ' please' : '';
        const text = before + tokenText + after;
        let screen = await openSession();
        const input = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
        try {
            await act(async () => {
                (input().props.onChangeText as (text: string) => void)(text);
                writeSessionDraftValue(scope, 's1', 'structuredInput.mentions', [{
                    kind: MENTION_KIND_V1.file, ref, tokenText, label: 'missing.png', start: before.length, end: before.length + tokenText.length,
                }]);
            });
            await screen.unmount();
            screen = await openSession();
            await act(async () => (input().props.onSend as () => void)());
            await vi.waitFor(() => expect(modalMock.alert).toHaveBeenCalled());
            expect(submitted).toHaveLength(0);
            const value = input().props.value;
            expect(typeof value === 'string' ? value : value.getPrompt()).toBe(text);
            expect(modalMock.alert.mock.calls.at(-1)).toEqual([
                'composerReferences.attachmentNotAvailableHere',
                'composerReferences.attachmentNotAvailableHereDetail',
            ]);
            if (withProse) {
                await act(async () => (input().props.onChangeText as (text: string) => void)(before + after));
                await act(async () => (input().props.onSend as () => void)());
                await vi.waitFor(() => expect(submitted).toHaveLength(1));
                expect(submitted[0]).toMatchObject({ message: 'See  please' });
            }
        } finally {
            await screen.unmount();
        }
    });

    it('alerts before a slash invocation when its attachment chip is missing', async () => {
        seedReviewPrompt();
        const { scope, openSession } = await prepareMainComposer();
        submitted.length = 0;
        modalMock.alert.mockClear();
        const ref = buildMentionRefV1('attachment', 'missing-slash-upload');
        const tokenText = formatInlineReferenceTokenV1({ label: 'missing.png', ref });
        const text = `/my-review parser ${tokenText}`;
        const screen = await openSession();
        const input = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
        try {
            await act(async () => {
                (input().props.onChangeText as (value: string) => void)(text);
                writeSessionDraftValue(scope, 's1', 'structuredInput.mentions', [{
                    kind: MENTION_KIND_V1.file, ref, tokenText, label: 'missing.png', start: text.indexOf(tokenText), end: text.length,
                }]);
            });
            await act(async () => (input().props.onSend as () => void)());
            await vi.waitFor(() => expect(modalMock.alert).toHaveBeenCalled());
            expect(submitted).toHaveLength(0);
            const value = input().props.value;
            expect(typeof value === 'string' ? value : value.getPrompt()).toBe(text);
        } finally {
            await screen.unmount();
        }
    });

    it('delivers only the sticker and keeps the draft when the Home echoes before replying and the Session reopens', async () => {
        submitted.length = 0;
        sourceInvocationWrites.length = 0;
        const { scope, openSession } = await prepareMainComposer();
        let screen = await openSession();
        const readInput = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
        const readText = () => {
            const value = readInput().props.value;
            return typeof value === 'string' ? value : value.getPrompt();
        };

        try {
            expect(typeof readInput().props.onExpressionAttachment).toBe('function');
            // The tool offers the packs of the Account this Session belongs to, whichever Home is focused.
            expect(readInput().props.expressionAccountLifetime).toMatchObject({ scope });

            // 1. Draft custom emoji joins the composer document and makes attachments sendable.
            const customEmoji = buildExpressionAttachment({
                kind: 'pack_asset',
                packId: 'pack-1',
                assetId: 'wave',
                version: '1',
                label: 'wave',
            }, 'Custom emoji', 'emoji');
            await act(async () => {
                (readInput().props.onExpressionAttachment as ExpressionAttachmentHandler)(customEmoji, 'draft');
            });
            expect(readInput().props.hasSendableAttachments).toBe(true);

            const explore = DesignExploreAttachmentValueSchema.parse({
                intent: 'explore', mode: 'approaches', previous: { runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ab', round: 1 }, parts: [],
            });
            const badge = {
                v: 1 as const, instanceId: 'draft-explore', key: 'exploration', value: explore,
                attachment: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_MIX_ATTACHMENT_ID },
                presentation: { label: designExploreBadge(explore).label, typeLabel: 'Design selection' },
            };
            const draftAttachments = () => getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 's1' })
                ?.composer.attachments.value;
            await act(async () => {
                writeSessionDraftValue(scope, 's1', 'structuredInput.composerAttachments', [customEmoji, badge]);
            });
            expect(draftAttachments()).toEqual([customEmoji, badge]);

            // 2. Sticker with delivery='send' submits standalone while preserving the live draft.
            await act(async () => {
                (readInput().props.onChangeText as (value: string) => void)('Keep my draft');
            });
            const sticker = buildExpressionAttachment({
                kind: 'pack_asset',
                packId: 'pack-2',
                assetId: 'confetti',
                version: '2',
                label: 'confetti',
            }, 'Sticker');
            pendingReply = createDeferred<void>();
            await act(async () => {
                (readInput().props.onExpressionAttachment as ExpressionAttachmentHandler)(sticker, 'send');
            });
            await vi.waitFor(() => {
                expect(modalMock.alert, [...actionPaths].join(', ')).not.toHaveBeenCalled();
                expect(submitted).toHaveLength(1);
            }, { timeout: 5000 });
            const { localId, message, structuredInput } = submitted[0]!;
            expect(message).toBe('');
            expect(structuredInput?.composerAttachments?.map(attachment => attachment.instanceId)).toEqual([sticker.instanceId]);
            const echo = async (id: string, seq: number, sent: (typeof submitted)[number]) => {
                const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: sent.message },
                    meta: { happierStructuredInputV1: sent.structuredInput } } };
                await act(async () => {
                    const socket = [...sockets].find(candidate => candidate.connected
                        && typeof candidate.auth === 'object' && candidate.auth.clientPurpose === 'sync');
                    if (!socket) throw new Error('Expected the active Home socket');
                    deliverServerSocketUpdate(socket, { id: `${id}-echo`, seq: seq - 1, createdAt: seq,
                        body: { t: 'new-message', sid: 's1', delivery: 'full', message: {
                            id, seq, localId: sent.localId, sidechainId: null,
                            createdAt: seq, updatedAt: seq, content,
                        } },
                    });
                });
            };

            expect(readText()).toBe('Keep my draft');
            await echo('sticker-message', 2, submitted[0]!);
            await vi.waitFor(() => expect(Object.values(storage.getState().sessionMessages.s1?.messagesById ?? {}))
                .toContainEqual(expect.objectContaining({ kind: 'user-text', localId, realID: 'sticker-message' })));
            expect(readText()).toBe('Keep my draft');
            expect(readInput().props.hasSendableAttachments).toBe(true);
            await screen.unmount();
            screen = await openSession();
            expect(readText()).toBe('Keep my draft');
            expect(readInput().props.hasSendableAttachments).toBe(true);

            expect(draftAttachments()).toEqual([customEmoji, badge]);

            pendingReply.resolve();
            pendingReply = undefined;
            refuseSend = true;
            const sendExpression = () => (readInput().props.onExpressionAttachment as ExpressionAttachmentHandler)(sticker, 'send');
            await act(async () => sendExpression());
            await vi.waitFor(() => expect(modalMock.alert).toHaveBeenCalled());
            expect(submitted).toHaveLength(2);
            expect(readText()).toBe('Keep my draft');
            expect(readInput().props.hasSendableAttachments).toBe(true);
            expect(draftAttachments()).toEqual([customEmoji, badge]);
            refuseSend = false;

            // The seeded Design badge is retained even without its contributor installed in this Home.
            // Remove it explicitly before using the ordinary send path with the supported custom emoji.
            await act(async () => {
                writeSessionDraftValue(scope, 's1', 'structuredInput.composerAttachments', [customEmoji]);
            });
            const sendDraft = () => (readInput().props.onSend as () => void)();
            await act(async () => sendDraft());
            await vi.waitFor(() => expect(readText()).toBe(''));
            await vi.waitFor(() => expect(submitted, [...actionPaths].join(', ')).toHaveLength(3));
            expect(submitted[2]).toMatchObject({ message: 'Keep my draft',
                structuredInput: { composerAttachments: [expect.objectContaining({
                    instanceId: customEmoji.instanceId, presentation: expect.objectContaining({ expressionItemType: 'emoji' }),
                })] } });
            expect(readInput().props.hasSendableAttachments).toBe(false);

            const chooseTalk = (kind: 'send' | 'ask' | 'post_update') => {
                const chips = readInput().props.extraActionChips as readonly AgentInputExtraActionChip[];
                const renderTalk = chips.find(chip => chip.key === SESSION_RECIPIENT_CHIP_KEY)?.collapsedContentPopover?.renderContent;
                const picker = typeof renderTalk === 'function'
                    ? renderTalk({ presentation: 'popover', requestClose: () => {}, maxHeight: 450 })
                    : renderTalk;
                if (!React.isValidElement<React.ComponentProps<typeof SessionTalkPicker>>(picker) || picker.type !== SessionTalkPicker) {
                    throw new Error('Expected the mounted composer to offer Talk');
                }
                picker.props.onIntentChange(kind === 'post_update' ? { kind } : { kind, target: 's2' });
            };
            await act(async () => chooseTalk('post_update'));
            expect.soft(readInput().props.onExpressionAttachment).toBeNull();
            await act(async () => chooseTalk('send'));
            await act(async () => sendExpression());
            await vi.waitFor(() => expect(submitted).toHaveLength(4), { timeout: 5000 });
            expect(submitted[3]).toMatchObject({ sessionId: 's2', message: '', reply: 'none',
                structuredInput: { composerAttachments: [expect.objectContaining({ instanceId: sticker.instanceId })] } });
            expect(readText()).toBe('');
            expect(readInput().props.hasSendableAttachments).toBe(false);
            await vi.waitFor(() => expect(sourceInvocationWrites).toHaveLength(1));

            for (const kind of ['send', 'ask'] as const) {
                const message = kind === 'send' ? 'Send this into Talk' : 'Ask a question in Talk';
                await act(async () => {
                    chooseTalk(kind);
                    (readInput().props.onChangeText as (text: string) => void)(message);
                });
                await act(async () => sendDraft());
                await vi.waitFor(() => expect(readText()).toBe(''));
                expect(submitted.at(-1)).toMatchObject({ sessionId: 's2', message,
                    ...(kind === 'ask' ? { reply: 'return', returnToSessionId: 's1' } : { reply: 'none' }) });
                expect(submitted.at(-1)?.structuredInput?.composerAttachments ?? []).toEqual([]);
            }
            expect(submitted).toHaveLength(6);
            expect(sourceInvocationWrites).toHaveLength(3);

            await echo('emoji-message', 3, submitted[2]!);
            await screen.unmount();
            screen = await openSession();
            const posted = await vi.waitFor(() => {
                const message = Object.values(storage.getState().sessionMessages.s1?.messagesById ?? {})
                    .find(row => row.realID === 'emoji-message');
                if (message?.kind !== 'user-text') throw new Error('Expected the reopened custom emoji message');
                return message;
            });
            expect(resolveMessageComposerExpressions(posted.meta)).toContainEqual(expect.objectContaining({
                instanceId: customEmoji.instanceId, expressionItemType: 'emoji',
            }));
        } finally {
            refuseSend = false;
            pendingReply?.resolve();
            pendingReply = undefined;
            await screen.unmount();
        }
    });
    it('offers Unicode but no installed expressions when asking a saved walkthrough', async () => {
        const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const pack = {
            id: 'a28631b6-3bee-459b-9319-de162a7ebc7a', title: 'Review emoji', headerVersion: 1, bodyVersion: 1,
            isDecrypted: true as const, ownerAccountId: 'account-a', access: 'owner' as const, rawHeader: { v: 1, kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Review emoji' },
            body: JSON.stringify({ kind: 'asset', itemType: 'emoji', version: '1',
                items: [{ id: 'review-wave', label: 'wave', mediaType: 'image/png', contentBase64: 'Z2lm' }] }),
            seq: 2, createdAt: 1, updatedAt: 1,
        };
        promptArtifacts.replaceStoredRow(createPlainArtifactHttpFixture(pack, 'account-a'));
        const { scope, openSession } = await prepareMainComposer();
        const screen = await openSession();
        await act(async () => storage.getState().applyArtifacts([pack]));
        const input = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
        const suggestions = () => input().props.autocompleteSuggestions[':'](':wave', new AbortController().signal, () => {});
        try {
            expect(await suggestions()).toEqual(expect.arrayContaining([
                expect.objectContaining({ expressionRef: expect.objectContaining({ assetId: 'review-wave' }) }),
                expect.objectContaining({ text: '👋' }),
            ]));
            await act(async () => {
                writeExistingSessionDraft({ scope, sessionId: 's1', patch: { text: ':wave',
                    routing: { recipient: { mode: 'scm_diff_summary', recipient: null,
                        target: { cwd: '/tmp', resultId: 'saved', expectedRevision: 4, startNew: true } } } },
                    materializationIntent: 'userEdit' });
            });
            expect(input().props.onExpressionAttachment).toBeNull();
            expect(await suggestions()).toContainEqual(expect.objectContaining({ text: '👋' }));
            expect(await suggestions()).not.toContainEqual(expect.objectContaining({ expressionRef: expect.anything() }));
        } finally {
            await screen.unmount();
        }
    });

});
