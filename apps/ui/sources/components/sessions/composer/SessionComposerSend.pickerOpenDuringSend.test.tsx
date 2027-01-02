import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { MINIMUM_CLI_PENDING_QUEUE_V2_VERSION } from '@/utils/system/versionUtils';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SessionSendUserTextInputSchema } from '@happier-dev/protocol/actions/specs/session/messages';
import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import {
    buildDeferredDaemonProjectionSections,
    DaemonContributionRegistryProjectionDescribeRequestSchema,
    DaemonContributionRegistryProjectionDescribeResponseSchema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ComposerAttachmentDraftV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { ComposerContentClaimRequestV1Schema, ComposerContentHandleV1Schema } from '@happier-dev/protocol/runtime/input/composerContentV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { readSessionDraftValue, writeSessionDraftValue } from '@/dev/testkit/sessionDraftRepositoryTestkit';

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
const machine = {
    ...createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' }),
    installationId: 'picker-send-test-installation',
    installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
    operationProtocolCapabilitiesRevision: 1,
};

const baseInventory = createReadyMachineAgentInventoryFixture([
    { agentId: 'codex', title: 'Codex' },
    { agentId: 'claude', title: 'Claude' },
]);
const deferredProjection = buildDeferredDaemonProjectionSections(
    DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1,
        projection: {
            ...baseInventory.projection,
            generation: 1,
            familiesById: {
                ...baseInventory.projection.familiesById,
                composerAttachments: {
                    family: 'composerAttachments',
                    entriesById: {
                        'acme.issues/issue': {
                            id: 'acme.issues/issue',
                            pluginId: 'acme.issues',
                            identity: { pluginId: 'acme.issues', localId: 'issue' },
                            occurrenceId: 'issue-gen-1',
                            definition: {
                                id: 'issue',
                                title: 'Issue',
                                icon: 'warning',
                                cardinality: 'many',
                                valueSchema: { type: 'object' },
                                preparedValueSchema: { type: 'object' },
                                runtime: { prepareForSend: true },
                            },
                        },
                    },
                },
            },
        },
        projectionDigest: 'c'.repeat(64),
    }),
);

const submitted: Array<ReturnType<typeof SessionSendUserTextInputSchema.parse>> = [];
const describeDemands: Array<readonly string[] | undefined> = [];
let captureStarted: ReturnType<typeof createDeferred<void>> | undefined;
let captureGate: ReturnType<typeof createDeferred<void>> | undefined;
let failCapture = false;
let sectionReads = 0;

const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    rpc: async (method, payload) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const parsed = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(payload ?? { protocolVersion: 1 });
            if (parsed.selection !== undefined || !parsed.deferredSections) {
                return deferredProjection.manifest;
            }
            if (!parsed.sectionRead) {
                describeDemands.push(parsed.sectionDemand);
                return deferredProjection.describe(parsed.sectionDemand);
            }
            sectionReads += 1;
            return deferredProjection.read(parsed.sectionRead.digest, parsed.sectionRead.offset, parsed.sectionRead.includeDigests);
        }
        if (method === RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CAPABILITY_GET_V1) {
            return { success: true, available: true, capability: 'composer.mediaContent.v1' };
        }
        if (method === RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CLAIM) {
            captureStarted?.resolve();
            await captureGate?.promise;
            if (failCapture) {
                return { success: false, error: 'capture_unavailable' };
            }
            const req = ComposerContentClaimRequestV1Schema.parse(payload);
            const destination = req.submission?.destinationComposerRef;
            const id = destination?.kind === 'session' && destination.sessionId === 's1' ? 'source-captured' : 'target-captured';
            return {
                success: true,
                newlyAcquired: true,
                ...(req.submission ? { handle: { ...req.handle, id } } : {}),
            };
        }
        if (method === RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_RELEASE) {
            return { success: true };
        }
        throw new RpcError('Daemon method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
    },
    request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/machines') return Response.json([machine]);
        if (path === '/v1/machines/m1') return Response.json({ machine });
        if (path === '/v1/machines/read-batch') return Response.json({
            results: [{ machineId: machine.id, status: 'found', machine }],
        });
        if (path === '/v1/machines/managed/actions/list') return Response.json({ machines: [] });
        if (path === '/v2/sessions/s1/messages' && init?.method === 'POST') {
            const { localId } = JSON.parse(String(init.body));
            return Response.json({ didWrite: true, message: { id: localId, seq: 3, localId, createdAt: 3 } });
        }
        if (path === '/v2/sessions/s2') {
            return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
                id: 's2',
                serverId: runtime.serverId,
                active: true,
                pendingVersion: 2,
                pendingCount: 0,
                agentState: { controlledByUser: true },
                metadata: {
                    machineId: 'm1',
                    host: 'test-home',
                    flavor: 'codex',
                    path: '/tmp',
                    homeDir: '/tmp',
                    version: MINIMUM_CLI_PENDING_QUEUE_V2_VERSION,
                },
            })));
        }
        if (path.startsWith('/v2/sessions/s1/messages/by-local-id/')) return new Response(null, { status: 404 });
        if (!path.startsWith('/v1/actions/action.spec.get') && !path.startsWith('/v1/actions/session.message.send')) return null;
        const actionId = path.startsWith('/v1/actions/action.spec.get') ? 'action.spec.get' : 'session.message.send';
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        if (path.endsWith('/execution-authorization')) {
            return Response.json({
                v: 1,
                token: 'picker-send-test',
                installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId),
                binding: {
                    accountId: 'account-a',
                    authentication: { kind: 'account', tokenEpoch: 0 },
                    serverIdentityId: 'srv_session_pane',
                    machineId: machine.id,
                    installationId: machine.installationId,
                    custodianAccountId: 'account-a',
                    accountEncryptionMode: 'plain',
                    actionId,
                    requestId: envelope.requestId,
                    target: envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                },
            });
        }
        if (path.endsWith('/action.spec.get')) {
            return Response.json({
                v: 1,
                actionId,
                requestId: envelope.requestId,
                execution: { ok: true, result: { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), { surface: 'ui', includeOutputSchema: false }) } },
            });
        }
        if (envelope.v !== 1) throw new Error('Expected plain Session message request');
        const message = SessionSendUserTextInputSchema.parse(envelope.input);
        submitted.push(message);
        return Response.json({
            v: 1,
            actionId,
            requestId: envelope.requestId,
            execution: { ok: true, result: { status: 'accepted', localId: message.localId } },
        });
    },
});

const { storage } = await import('@/sync/domains/state/storage');
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { SessionView } = await import('../shell/SessionView');

async function prepareSession() {
    const scope = runtime.accountScope;
    if (!scope) throw new Error('Expected restored Account');
    storage.getState().applySessions(['s1', 's2'].map((id) => createSessionFixture({
        id,
        serverId: runtime.serverId,
        active: true,
        pendingVersion: 2,
        pendingCount: 0,
        agentState: { controlledByUser: true },
        metadata: {
            machineId: 'm1',
            host: 'test-home',
            flavor: 'codex',
            path: '/tmp',
            homeDir: '/tmp',
            version: MINIMUM_CLI_PENDING_QUEUE_V2_VERSION,
        },
    })));
    storage.getState().applyMachines([createMachineFixture({
        id: 'm1',
        activeAt: Date.now(),
        access: createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' }).access,
    })], true, { sourceServerId: runtime.serverId });
    await publishMachineInventoryForTest(scope, [storage.getState().machines.m1!]);
    expect((await sync.ensureSessionVisibleForMessageRoute('s1', {
        serverId: runtime.serverId, forceRefresh: true, hydrateMessages: false,
    })).kind).toBe('available');
    storage.getState().applySettingsLocal({ sessionMessageSendMode: 'agent_queue' });
    const screen = await renderScreen(
        <SessionView id="s1" routeServerId={runtime.serverId} surfaceFocusedOverride surfaceVisibleOverride />,
        { wrapper: runtime.Wrapper },
    );
    const input = () => screen.tree.findAllByType('AgentInput' as React.ElementType).at(-1)!;
    const text = () => typeof input().props.value === 'string' ? input().props.value : input().props.value.getPrompt();
    return { scope, screen, input, text };
}

describe('Composer Ask with picture survives picker open/close and reports real failure (fff91e4304a regression)', () => {
    it('delivers an in-flight Ask with a staged picture even when the Agent/Model picker opens and closes mid-send', async () => {
        submitted.length = 0;
        describeDemands.length = 0;
        modalMock.alert.mockClear();
        failCapture = false;
        captureStarted = createDeferred<void>();
        captureGate = createDeferred<void>();
        const { scope, screen, input, text } = await prepareSession();
        const mediaHandle = ComposerContentHandleV1Schema.parse({
            v: 1,
            id: 'original-source-media',
            executionTarget: { serverId: scope.serverId, machineId: 'm1' },
            owner: { pluginId: 'acme.issues', localId: 'issue' },
            mediaKind: 'image',
            mimeType: 'image/png',
            name: 'picture.png',
            sizeBytes: 4,
            sha256: 'a'.repeat(64),
        });
        const mediaAttachment = ComposerAttachmentDraftV1Schema.parse({
            v: 1,
            instanceId: 'media-instance-1',
            attachment: mediaHandle.owner,
            key: 'picture',
            value: { caption: 'Keep sending' },
            presentation: { label: 'Picture', typeLabel: 'Issue' },
            content: { kind: 'stagedMedia', handle: mediaHandle },
        });

        try {
            await vi.waitFor(() => expect(sectionReads).toBeGreaterThanOrEqual(1));
            await act(async () => {
                (input().props.onChangeText as (v: string) => void)('Check this picture');
                writeSessionDraftValue(scope, 's1', 'structuredInput.composerAttachments', [mediaAttachment]);
            });
            expect(text()).toBe('Check this picture');

            // Start Ask-another-Session and pause deterministically inside media capture.
            let sendPromise!: Promise<unknown>;
            await act(async () => {
                sendPromise = (input().props.onSend as (opts: unknown) => Promise<unknown>)({
                    sessionMessage: { kind: 'ask', target: 's2' },
                });
            });
            await captureStarted.promise;

            // Open and close the Agent/Model picker while the Ask is in flight (widening & narrowing sections).
            const sectionReadsBeforePicker = sectionReads;
            await act(async () => {
                (input().props.onAgentPickerVisibilityChange as (visible: boolean) => void)(true);
            });
            await vi.waitFor(() => expect(
                sectionReads > sectionReadsBeforePicker
                || describeDemands.some((demand) => demand?.includes('agentsById')),
            ).toBe(true));
            await act(async () => {
                (input().props.onAgentPickerVisibilityChange as (visible: boolean) => void)(false);
            });

            // Release the in-flight capture and verify the Ask completes intact.
            captureGate.resolve();
            await act(async () => {
                await sendPromise;
            });

            await vi.waitFor(() => expect(submitted).toHaveLength(1));
            expect(submitted[0]).toMatchObject({
                sessionId: 's2',
                message: 'Check this picture',
                structuredInput: {
                    composerAttachments: [
                        expect.objectContaining({
                            instanceId: 'media-instance-1',
                            content: {
                                kind: 'stagedMedia',
                                handle: expect.objectContaining({ id: 'target-captured' }),
                            },
                        }),
                    ],
                },
            });
            expect(modalMock.alert).not.toHaveBeenCalled();
            expect(text()).toBe('');
        } finally {
            captureGate?.resolve();
            captureGate = undefined;
            captureStarted = undefined;
            await screen.unmount();
        }
    });

    it('reports a real media-capture failure and keeps both text and picture in the composer', async () => {
        submitted.length = 0;
        modalMock.alert.mockClear();
        captureGate = undefined;
        failCapture = true;
        const { scope, screen, input, text } = await prepareSession();
        const mediaHandle = ComposerContentHandleV1Schema.parse({
            v: 1,
            id: 'failing-source-media',
            executionTarget: { serverId: scope.serverId, machineId: 'm1' },
            owner: { pluginId: 'acme.issues', localId: 'issue' },
            mediaKind: 'image',
            mimeType: 'image/png',
            name: 'picture.png',
            sizeBytes: 4,
            sha256: 'b'.repeat(64),
        });
        const mediaAttachment = ComposerAttachmentDraftV1Schema.parse({
            v: 1,
            instanceId: 'media-instance-2',
            attachment: mediaHandle.owner,
            key: 'picture',
            value: { caption: 'Must stay' },
            presentation: { label: 'Picture', typeLabel: 'Issue' },
            content: { kind: 'stagedMedia', handle: mediaHandle },
        });

        try {
            await vi.waitFor(() => expect(sectionReads).toBeGreaterThanOrEqual(1));
            await act(async () => {
                (input().props.onChangeText as (v: string) => void)('Do not silently drop me');
                writeSessionDraftValue(scope, 's1', 'structuredInput.composerAttachments', [mediaAttachment]);
            });

            await act(async () => {
                await (input().props.onSend as (opts: unknown) => Promise<unknown>)({
                    sessionMessage: { kind: 'ask', target: 's2' },
                });
            });

            await vi.waitFor(() => expect(modalMock.alert).toHaveBeenCalledWith('common.error', 'errors.failedToSendMessage'));
            expect(submitted).toHaveLength(0);
            expect(text()).toBe('Do not silently drop me');
            expect(readSessionDraftValue(scope, 's1', 'structuredInput.composerAttachments')).toEqual([mediaAttachment]);
        } finally {
            failCapture = false;
            await screen.unmount();
        }
    });
});
