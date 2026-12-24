import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { MINIMUM_CLI_PENDING_QUEUE_V2_VERSION } from '@/utils/system/versionUtils';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { PendingRequestedActionV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V3 } from '@happier-dev/protocol/clientCompatibility/primitives';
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
const submitted: Array<Readonly<{ localId: string; content: ReturnType<typeof SessionStoredMessageContentSchema.parse> }>> = [];
const runtime = installSessionPaneRuntimeTestHarness({
    features: () => {
        const features = createRootLayoutFeaturesResponse();
        features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V3 };
        return features;
    },
    rpc: async () => { throw new RpcError('Daemon method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE); },
    request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        const machine = createPlainMachineReadHttpResponseFixture(path, init, 'account-a');
        if (machine) return machine;
        if (path !== '/v2/sessions/s1/pending') return null;
        if ((init?.method ?? 'GET') === 'GET') return Response.json({ pending: [] });
        if (init?.method !== 'POST') throw new Error('Unexpected Pending write method');
        const body: unknown = JSON.parse(String(init.body));
        if (!body || typeof body !== 'object' || !('localId' in body) || typeof body.localId !== 'string'
            || !('content' in body) || !('requestedAction' in body)) throw new Error('Expected Pending submission envelope');
        const message = {
            localId: body.localId,
            content: SessionStoredMessageContentSchema.parse(body.content),
            requestedAction: PendingRequestedActionV1Schema.parse(body.requestedAction),
        };
        submitted.push(message);
        return Response.json({
            localId: message.localId,
            requestedAction: message.requestedAction,
            pending: { ...message, messageRole: 'user', status: 'queued', createdAt: 1, updatedAt: 1, position: 1 },
        });
    },
});
const { storage } = await import('@/sync/domains/state/storage');
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const transcriptActions = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
const { SessionSendUserTextInputSchema } = await import('@happier-dev/protocol/actions/specs/session/messages');
const { SessionView } = await import('../shell/SessionView');

describe('Main Session composer onExpressionAttachment wiring', () => {
    it('wires onExpressionAttachment to AgentInput for draft custom emoji and standalone sticker send', async () => {
        submitted.length = 0;
        const scope = runtime.accountScope;
        if (!scope) throw new Error('Expected the restored Account');
        storage.getState().applySessions([createSessionFixture({
            id: 's1', serverId: runtime.serverId, active: true,
            pendingVersion: 1, pendingCount: 0, agentState: { controlledByUser: true },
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

        const submitSpy = vi.spyOn(transcriptActions, 'submitAppSessionComposerMessage').mockResolvedValue({
            type: 'success',
            persistence: 'pending',
            localId: 'local-expr-1',
            wake: { attempted: false, state: 'not_needed' },
        });
        const screen = await renderScreen(
            <SessionView id="s1" routeServerId={runtime.serverId} surfaceFocusedOverride surfaceVisibleOverride />,
            { wrapper: runtime.Wrapper },
        );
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
            await act(async () => {
                (readInput().props.onExpressionAttachment as ExpressionAttachmentHandler)(sticker, 'send');
            });
            await vi.waitFor(() => {
                if (modalMock.alert.mock.calls.length > 0) {
                    throw new Error(`Modal.alert called: ${JSON.stringify(modalMock.alert.mock.calls)}`);
                }
                expect(submitSpy).toHaveBeenCalledTimes(1);
            }, { timeout: 5000 });
            const submitArgs = submitSpy.mock.calls[0]?.[1];
            expect(submitArgs?.text).toBe('');
            const structuredInput = (submitArgs?.metaOverrides as {
                happierStructuredInputV1?: { composerAttachments?: Array<{ instanceId?: string }> };
            } | undefined)?.happierStructuredInputV1;
            expect(structuredInput?.composerAttachments?.map((a) => a.instanceId)).toEqual([sticker.instanceId]);
            // Verify the exact attachment-only payload passes the canonical session.message.send schema.
            expect(SessionSendUserTextInputSchema.safeParse({
                sessionId: 's1',
                message: submitArgs?.text ?? '',
                structuredInput,
            }).success).toBe(true);
            // The user's typed draft was preserved.
            expect(readText()).toBe('Keep my draft');
        } finally {
            submitSpy.mockRestore();
            await screen.unmount();
        }
    });
});
