import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { deliverServerSocketUpdate } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { MINIMUM_CLI_PENDING_QUEUE_V2_VERSION } from '@/utils/system/versionUtils';
import nacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SessionSendUserTextInputSchema } from '@happier-dev/protocol/actions/specs/session/messages';
import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { ExpressionAttachmentHandler } from '@/components/expressions/ExpressionComposerControl';
import { buildExpressionAttachment } from '@/components/expressions/expressionChoice';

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
const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
const machine = { ...createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' }),
    installationId: 'expression-test-installation', installationPublicKey: encodeBase64(installation.publicKey),
    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
    operationProtocolCapabilitiesRevision: 1,
};
const submitted: Array<ReturnType<typeof SessionSendUserTextInputSchema.parse>> = [];
let pendingReply: ReturnType<typeof createDeferred<void>> | undefined;
const sockets = new Set<Socket>();
const actionPaths = new Set<string>();
const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    onHttpRequest: url => {
        const path = new URL(String(url)).pathname;
        if (path.startsWith('/v1/actions/')) actionPaths.add(path);
    },
    configureSocket: (socket) => { sockets.add(socket); },
    rpc: async () => { throw new RpcError('Daemon method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE); },
    request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/machines') return Response.json([machine]);
        if (path === '/v1/machines/m1') return Response.json({ machine });
        if (path === '/v1/machines/read-batch') return Response.json({
            results: [{ machineId: machine.id, status: 'found', machine }],
        });
        if (path === '/v1/machines/managed/actions/list') return Response.json({ machines: [] });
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
            const message = SessionSendUserTextInputSchema.parse(envelope.input);
            submitted.push(message);
            await pendingReply?.promise;
            result = { status: 'accepted', localId: message.localId };
        }
        return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } });
    },
});
const { storage } = await import('@/sync/domains/state/storage');
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { SessionView } = await import('../shell/SessionView');

describe('Main Session composer expression send', () => {
    it('delivers only the sticker and keeps the draft when the Home echoes before replying and the Session reopens', async () => {
        submitted.length = 0;
        const scope = runtime.accountScope;
        if (!scope) throw new Error('Expected the restored Account');
        storage.getState().applySessions([createSessionFixture({
            id: 's1', serverId: runtime.serverId, active: true,
            pendingVersion: 2, pendingCount: 0, agentState: { controlledByUser: true },
            metadata: {
                machineId: 'm1', host: 'test-home', flavor: 'codex', path: '/tmp', homeDir: '/tmp',
                version: MINIMUM_CLI_PENDING_QUEUE_V2_VERSION,
            },
        })]);
        storage.getState().applyMachines([createMachineFixture({
            id: 'm1', activeAt: Date.now(),
            access: createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' }).access,
        })], true, { sourceServerId: runtime.serverId });
        await publishMachineInventoryForTest(scope, [storage.getState().machines.m1!]);
        expect((await sync.ensureSessionVisibleForMessageRoute('s1', {
            serverId: runtime.serverId, forceRefresh: true, hydrateMessages: false,
        })).kind).toBe('available');

        storage.getState().applySettingsLocal({ sessionMessageSendMode: 'agent_queue' });
        const openSession = () => renderScreen(
            <SessionView id="s1" routeServerId={runtime.serverId} surfaceFocusedOverride surfaceVisibleOverride />,
            { wrapper: runtime.Wrapper },
        );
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
            }, 'Custom emoji');
            await act(async () => {
                (readInput().props.onExpressionAttachment as ExpressionAttachmentHandler)(customEmoji, 'draft');
            });
            expect(readInput().props.hasSendableAttachments).toBe(true);

            // 2. Sticker with delivery='send' submits standalone while preserving the live draft text.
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
            const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: message },
                meta: { happierStructuredInputV1: structuredInput } } };

            expect(readText()).toBe('Keep my draft');

            await act(async () => {
                const socket = [...sockets].find(candidate => candidate.connected
                    && typeof candidate.auth === 'object' && candidate.auth.clientPurpose === 'sync');
                if (!socket) throw new Error('Expected the active Home socket');
                deliverServerSocketUpdate(socket, { id: 'sticker-echo', seq: 1, createdAt: 2,
                    body: { t: 'new-message', sid: 's1', delivery: 'full', message: {
                        id: 'sticker-message', seq: 2, localId, sidechainId: null,
                        createdAt: 2, updatedAt: 2, content,
                    } },
                });
            });
            await vi.waitFor(() => expect(Object.values(storage.getState().sessionMessages.s1?.messagesById ?? {}))
                .toContainEqual(expect.objectContaining({ kind: 'user-text', localId, realID: 'sticker-message' })));
            expect(readText()).toBe('Keep my draft');
            expect(readInput().props.hasSendableAttachments).toBe(true);
            await screen.unmount();
            screen = await openSession();
            expect(readText()).toBe('Keep my draft');
            expect(readInput().props.hasSendableAttachments).toBe(true);
        } finally {
            pendingReply?.resolve();
            pendingReply = undefined;
            await screen.unmount();
        }
    });
});
