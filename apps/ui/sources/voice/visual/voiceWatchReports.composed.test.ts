import { VOICE_WATCH_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } from '@happier-dev/protocol/voice/sessionBinding';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const homeSockets = vi.hoisted(() => new Set<Readonly<{ listeners(event: string): readonly ((value: unknown) => void)[] }>>());
vi.mock('socket.io-client', async importOriginal => {
    const boundary = await (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal);
    const dial = (...args: Parameters<typeof boundary.io>) => {
        const socket = boundary.io(...args);
        homeSockets.add(socket as never);
        return socket;
    };
    return { ...boundary, io: dial, default: dial } as unknown as typeof boundary;
});
vi.mock('expo-audio', async () => (await import('@/dev/testkit/mocks/expoAudio')).expoAudioModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/', params: {}, segments: [] }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web' } }));
vi.mock('@/voice/runtime/input/WebVadController', () => import('@/voice/runtime/input/WebVadController.web'));
vi.mock('@/voice/runtime/input/loadWebVad.web', () => ({
    loadWebVad: async () => ({
        assetBaseUrl: 'https://app.example/assets/voice-vad/',
        MicVAD: { new: async () => ({ start: async () => {}, pause: async () => {} }) },
    }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createDeferred } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createOpenAiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { resolveComputerRegionWatchMessage } from './resolveComputerRegionWatchMessage';
import '@/sync/syncEngine';
import type { Message } from '@happier-dev/session-core/messages';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import { ChangeDeliveryMuteRequestV1Schema, DELIVERY_MUTE_HTTP_PATHS_V1, type FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { executeSessionFollowAction } from '@/sync/api/session/sessionFollowApi';
import type { PrimaryTurnStatusV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { composeExecutionRunWorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { ComputerSelectedTargetResponseV1 } from '@happier-dev/protocol/computer/v1';
import type { MachineLiveStreamRelayEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import type { ComputerScreenStreamRequest } from '@/components/computer/ComputerScreenStreamScope';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { setRouteAnchorSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { t } from '@/text';
import { VoiceAnnouncer } from '@/components/voice/surface/VoiceAnnouncer';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { getVoiceContextSinkForSession } from '@/voice/context/getVoiceContextSinkForSession';
import { getVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';

import { openHostedVoiceCall, settleHostedVoiceEvents as settled } from './hostedVoiceCall.testkit';

const voiceRequest = vi.fn<(path: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>>();
const sessionRpc = vi.fn<(method: string, params: unknown) => unknown>();
let environment: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>;

beforeEach(async () => {
    voiceRequest.mockReset();
    sessionRpc.mockReset();
    environment = await createOpenAiVoiceRuntimeEnvironment({ voiceRequest, sessionRpc });
    voiceRequest.mockImplementation(path => {
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            return Response.json({ features: { voice: { enabled: true, happierVoice: { enabled: true } }, sessions: { following: { enabled: true } } }, capabilities: {} });
        }
        if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
            leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
            endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
        if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
    });
});
afterEach(async () => { await environment?.dispose(); });

/** One connected call: the provider socket and the speaker are the only test-owned parts. */
async function withCall(run: (call: Awaited<ReturnType<typeof openHostedVoiceCall>>) => Promise<void>): Promise<void> {
    const call = await openHostedVoiceCall(environment);
    try { await run(call); } finally { await call.close(); }
}

const SESSION_ID = 'voice-history-openai-composed';

it('starts with the words spoken after clearing the personal transcript', async () => {
    const call = await openHostedVoiceCall(environment);
    try {
        const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
        const { getVoiceSessionPresentedAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
        const serverId = environment.accountConnection.home.id;
        const newCarrier = 'voice-history-after-clear';
        environment.historySessionPost = init => Promise.resolve(environment.sessionHttp.createSessionFromPost(newCarrier, init));
        environment.allowedTranscriptMessageUrls.add(environment.transcriptMessageUrl(newCarrier));
        environment.sessionHttp.replaceSession(SESSION_ID);
        await act(async () => {
            storage.getState().deleteSession(SESSION_ID, serverId);
            await settled();
        });
        expect(getVoiceSessionSnapshot().status).toBe('connected');
        const words = 'Keep the question I asked after clearing history';
        call.personSays(words);
        const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
        await vi.waitFor(() => {
            expect(readStoredSessionMessages(storage.getState(), newCarrier)).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: 'user-text', text: words }),
            ]));
        });
        const features = createRootLayoutFeaturesResponse({ features: { voice: { enabled: true, happierVoice: { enabled: true } } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const { isRuntimeFeatureEnabled } = await import('@/sync/domains/features/featureDecisionInputs');
        expect(await isRuntimeFeatureEnabled({ featureId: 'voice' })).toBe(true);
        const context = { navigate() {} };
        await act(async () => {
            expect(await executeVoiceConversationAction('ui.voice_global.end',
                { expectedAttempt: getVoiceSessionPresentedAttemptId() }, context)).toMatchObject({ status: 'completed' });
        });
        const sentBeforeStart = call.sent().length;
        await act(async () => {
            const restarted = await executeVoiceConversationAction('ui.voice_global.start',
                { expectedAttempt: null, target: { kind: 'default' } }, context);
            expect(restarted, restarted.status === 'unavailable' ? restarted.code : '').toMatchObject({ status: 'completed' });
        });
        expect(getVoiceSessionPresentedBinding()).toMatchObject({ conversationSessionId: newCarrier, targetSessionAddress: null });
        const replay = call.sent().slice(sentBeforeStart)
            .filter(event => event.type === 'conversation.item.create' && event.item?.role === 'user');
        expect(replay).toEqual(expect.arrayContaining([expect.objectContaining({
            item: expect.objectContaining({ content: [expect.objectContaining({ text: words })] }),
        })]));
    } finally { await call.close(); }
});

async function shareBrowserTabForWatch(signal: AbortSignal) {
    const [{ getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId }, { captureActiveServerAccountScopeLifetime },
        { installImageAnnotationCanvasBoundary }, { applyBrowserControlEvent, createBrowserControlState },
        { buildBrowserAdapterCapabilities }, { registerBrowserRuntimeControlAdapter },
        { registerBrowserContextAnnotationAdapter }, { createBrowserContextAnnotationAdapter },
        { startBrowserAnnotationDraft }, { createBrowserContextState }] = await Promise.all([
        import('@/voice/session/voiceSessionStore'), import('@/sync/domains/scope/activeServerAccountScope'),
        import('@/dev/testkit/mocks/imageAnnotationCanvas'), import('@/sync/domains/browser/control'),
        import('@/sync/domains/browser/adapters/capabilities'), import('@/sync/domains/browser/actions/runtimeControlRegistry'),
        import('@/sync/domains/browser/context/runtimeAnnotationRegistry'), import('@/sync/domains/browser/context/annotationAdapter'),
        import('@/sync/domains/browser/context/annotationDraft'), import('@/sync/domains/browser/context/state'),
    ]);
    installImageAnnotationCanvasBoundary();
    const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
    const row = { key: 'tab', browserSessionId: 'browser', viewId: 'tab', navigationGeneration: 3,
        url: 'https://notes.example.test/', title: 'Willow Plan', platform: 'web' as const };
    const opened = applyBrowserControlEvent(createBrowserControlState(), {
        kind: 'sessionCreated', eventId: 'created', browserSessionId: row.browserSessionId, profileId: 'profile', occurredAt: 1,
    });
    const state = applyBrowserControlEvent(opened, {
        kind: 'viewOpened', eventId: 'opened', browserSessionId: row.browserSessionId, viewId: row.viewId,
        navigationGeneration: row.navigationGeneration, occurredAt: 2,
        target: { kind: 'externalUrl', targetId: 'notes', url: row.url }, platform: row.platform,
        adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
            adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
        }),
    });
    const stopControl = registerBrowserRuntimeControlAdapter({ browserSessionId: row.browserSessionId, managedAutomationMachineId: 'machine',
        control: { readState: () => state, applyDispatchResult: () => {}, accountLifetime } });
    let context = startBrowserAnnotationDraft(createBrowserContextState(), { browserSessionId: row.browserSessionId, viewId: row.viewId,
        navigationGeneration: row.navigationGeneration, source: { width: 120, height: 80, scale: 1, uri: 'data:image/png;base64,AQID' }, nowMs: 3,
        capture: { mediaId: 'picture', mediaKind: 'image', width: 120, height: 80, sizeBytes: 1 },
    });
    const annotation = createBrowserContextAnnotationAdapter({
        resolveBinding: () => ({ state: context, view: state.viewsById[row.viewId], browserContextEnabled: true,
            contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserAnnotation'],
                supportedAdapterKinds: ['chromiumSidecar'], screenshot: { supported: true, requiresAttachmentUploads: true },
                text: { maxSelectionChars: 20, maxSummaryChars: 20 }, disabledReasons: [], policyDeniedReasons: [] } }),
        onStateChange: next => { context = next; },
    });
    const stopAnnotation = registerBrowserContextAnnotationAdapter({ browserSessionId: row.browserSessionId, viewId: row.viewId,
        scope: accountLifetime.scope, adapter: annotation });
    const share = feature.mountVoiceBrowserPicker({ machineId: 'machine', accountLifetime, processingDestination: 'Happier Voice',
        listViews: () => [row], readView: () => row,
    }, signal)?.disclose({ key: row.key, access: 'see' })?.share();
    if (share !== true) throw new Error('Expected Browser tab sharing');
    expect(await annotation.applyOperations?.({ operations: [{ kind: 'mark.add', mark: {
        id: 'willow', kind: 'rectangle', rect: { x: 10, y: 13, width: 24, height: 20 }, color: 'red', size: 's',
    } }] })).toBe(true);
    return { stop() { stopAnnotation(); stopControl(); } };
}


it.each(['its own history', 'a continued Local conversation'])('keeps the mounted call live when another client clears %s', async carrier => {
    await withCall(async call => {
        const session = storage.getState().sessions[SESSION_ID]!;
        expect(session).toBeDefined();
        if (carrier !== 'its own history') await act(async () => {
            storage.getState().applySessions([{ ...session, metadataLayoutVersion: 1, seq: session.seq + 1, ownerMetadataView: {
                path: '', host: '', ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }) } }]);
            // Its Agent still ran, so the other client stops the Session before it deletes it.
            const continued = storage.getState().sessions[SESSION_ID]!;
            storage.getState().applySessions([{ ...continued, seq: continued.seq + 1, ownerMetadataView: { ...continued.ownerMetadataView!,
                sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'clear-history', requestedAtMs: 1 } } }]);
            await settled();
        });
        const newCarrier = 'voice-history-after-clear';
        const recreate = vi.fn((init: RequestInit) => Promise.resolve(environment.sessionHttp.createSessionFromPost(newCarrier, init)));
        environment.historySessionPost = recreate;
        environment.allowedTranscriptMessageUrls.add(environment.transcriptMessageUrl(newCarrier));
        environment.sessionHttp.replaceSession(SESSION_ID);
        await act(async () => {
            // Deliver the Home tombstone consumed by the mounted client after
            // another client's ordinary History deletion completes.
            storage.getState().deleteSession(SESSION_ID, environment.accountConnection.home.id);
            await settled();
        });
        await vi.waitFor(() => expect(storage.getState().sessions[SESSION_ID]).toBeUndefined());
        expect(getVoiceSessionSnapshot().status).toBe('connected');
        const previousReplies = call.replyRequests();
        const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
        await act(async () => {
            call.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'late-interim', delta: 'old interim' });
            await settled();
        });
        expect(recreate).not.toHaveBeenCalled();
        call.personSays('first final after Clear History');
        await vi.waitFor(() => expect(call.replyRequests()).toBe(previousReplies + 1));
        await vi.waitFor(() => expect(readStoredSessionMessages(storage.getState(), newCarrier)).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'user-text', text: 'first final after Clear History' }),
        ])));
        expect(recreate).toHaveBeenCalledTimes(1);
    });
});

it('keeps the shared target when the personal transcript is cleared', async () => {
    const serverId = environment.accountConnection.home.id;
    const target = { serverId, sessionId: 'shared-notes' };
    storage.getState().applySessions([createSessionFixture({ id: target.sessionId, serverId, active: true,
        encryptionMode: 'plain', metadataLayoutVersion: 1, ownerMetadataView: null,
        metadata: { path: '', host: '' }, accessLevel: 'view', canApprovePermissions: false })]);
    const call = await openHostedVoiceCall(environment, true, undefined, target);
    try {
        const { getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
        expect(getVoiceSessionPresentedBinding()).toMatchObject({
            targetSessionAddress: target, conversationSessionId: SESSION_ID,
        });
        const newCarrier = 'voice-history-shared-after-clear';
        environment.historySessionPost = init => Promise.resolve(environment.sessionHttp.createSessionFromPost(newCarrier, init));
        environment.allowedTranscriptMessageUrls.add(environment.transcriptMessageUrl(newCarrier));
        environment.sessionHttp.replaceSession(SESSION_ID);
        await act(async () => {
            storage.getState().deleteSession(SESSION_ID, serverId);
            await settled();
        });
        expect(getVoiceSessionSnapshot().status).toBe('connected');
        call.personSays('Question after clearing history');
        const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
        await vi.waitFor(() => {
            expect(readStoredSessionMessages(storage.getState(), newCarrier)).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: 'user-text', text: 'Question after clearing history' }),
            ]));
            expect(getVoiceSessionPresentedBinding()).toMatchObject({
                targetSessionAddress: target, conversationSessionId: newCarrier,
            });
        });
        expect(storage.getState().sessions[target.sessionId]).toBeDefined();
    } finally { await call.close(); }
});

/** The open Computer viewer of one shared display; its live frames and the canvas are the only test-owned parts. */
async function openSharedViewer(call: { signal: AbortSignal }, showControls = false) {
    const [{ useMachineComputerVoiceShare }, { ActiveComputerWatch }, { HeldComputerAnnotation }, { installVoicePictureCanvas }, { captureActiveServerAccountScopeLifetime },
        { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId }] = await Promise.all([
        import('@/components/computer/useMachineComputerVoiceShare'), import('@/components/computer/ComputerWatchRuntime'),
        import('@/components/computer/HeldComputerAnnotation'), import('@/dev/testkit/harness/voicePictureCanvas'), import('@/sync/domains/scope/activeServerAccountScope'),
        import('@/voice/session/voiceSessionStore'),
    ]);
    const raster = await installVoicePictureCanvas();
    const feature = await getRegisteredVoiceVisualFeature(getVoiceSessionAttemptId());
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!feature?.available || !accountLifetime) throw new Error('Expected the mounted visual attempt');
    const { serverId, accountId } = accountLifetime.scope;
    const target = { kind: 'display', displayId: 'main' } as const;
    const binding = await feature.reviewComputerShare({ source: { machineId: 'machine', provider: 'cua', target }, access: 'see',
        processingDestination: 'Happier Voice' }, { sourceId: 'screen', accountLifetime, signal: call.signal }).share();
    if (!('marks' in binding)) throw new Error('Expected the shared display');
    const deliveries = new Set<(envelope: MachineLiveStreamRelayEnvelopeV1) => void>();
    const admissions: string[] = [];
    const scope = { serverId, machineId: 'machine', source: { kind: 'machine-person', personId: accountId } } as const;
    const streamInput: ComputerScreenStreamRequest = {
        scope, machineId: 'machine', serverId, accountLifetime, sourceId: 'screen', machineName: 'Machine', onStatusChange() {},
        transport: {
            resolveSocket: async () => ({ scopeUserId: accountId, machineId: 'machine', viewerId: accountId, socketId: 'viewer',
                onSocketIdChange: () => () => {}, sendEnvelope() {},
                onEnvelope(listener) { deliveries.add(listener); return () => { deliveries.delete(listener); }; },
                disconnect: async () => {},
            }),
            openRelay: async ({ streamId }) => { admissions.push(streamId); return { ok: true, streamId }; },
        },
    };
    const selection = { sourceId: 'screen', selectedTarget: target, provider: 'cua', access: 'see', consentGranted: true } as unknown as ComputerSelectedTargetResponseV1;
    function Viewer() {
        const voice = useMachineComputerVoiceShare({ feature: feature as Extract<typeof feature, { available: true }>, scope, accountLifetime: accountLifetime!, selection, streamInput,
            execute: async () => { throw new Error('No Computer Action belongs to this journey'); } });
        return showControls ? React.createElement(React.Fragment, null, voice.controls,
            voice.heldAnnotation ? React.createElement(HeldComputerAnnotation, { annotation: voice.heldAnnotation }) : null) : null;
    }
    const screen = await renderScreen(React.createElement(React.Fragment, null,
        React.createElement(ActiveComputerWatch, { feature }), React.createElement(Viewer)));
    let sequence = 0;
    return {
        feature, binding, raster, screen,
        watching: () => admissions.length,
        async loseStream() {
            await act(async () => {
                for (const listener of [...deliveries]) listener({ v: 1, sourceMachineId: 'machine', targetMachineId: 'machine', viewerSocketId: 'viewer',
                    message: { kind: 'control', control: { v: 1, kind: 'stop', streamId: admissions.at(-1)!, reasonCode: 'stream_stopped' } } });
            });
        },
        async show(uri: string) {
            const base64 = uri.split(',')[1]!;
            sequence += 1;
            await act(async () => {
                for (const listener of [...deliveries]) listener({ v: 1, sourceMachineId: 'machine', targetMachineId: 'machine', viewerSocketId: 'viewer',
                    message: { kind: 'frame', frame: { v: 1, streamId: admissions.at(-1)!, sequence, timestampMs: sequence, payloadKind: 'image_keyframe',
                        payloadEncoding: 'binary_base64', payloadBase64: base64, payloadSizeBytes: Buffer.from(base64, 'base64').length } } });
            });
        },
    };
}

async function seedRegionWatch<T>(viewer: Awaited<ReturnType<typeof openSharedViewer>>, started: Promise<T>): Promise<T> {
    await vi.waitFor(() => expect(viewer.watching()).toBe(1));
    await viewer.show(viewer.raster.uri);
    return started;
}

describe('a watch started by speaking', () => {
    it.each(['first picture', 'refused capture', 'Stop'] as const)('settles Region Watch startup on %s', async event => {
        const share = new AbortController();
        await withCall(async call => {
            const viewer = await openSharedViewer(share);
            try {
                let answered = false;
                const start = call.askFor('Tell me when the display changes', 'startVoiceWatch',
                    { target: { kind: 'marked_region' } }).then(result => { answered = true; return result; });
                await vi.waitFor(() => expect(viewer.watching()).toBe(1));
                await settled();
                const answeredBeforePicture = answered;
                const stateBeforePicture = viewer.feature.regionWatch.read(viewer.binding);
                const watchesBeforePicture = viewer.feature.readWatches();
                if (event === 'first picture') {
                    await viewer.show(viewer.raster.uri);
                    expect(await start).toMatchObject({ status: 'completed' });
                    call.beginReply('confirmed');
                    call.endReply('confirmed');
                    await viewer.show(viewer.raster.picture('#00ff00'));
                    await vi.waitFor(() => expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'changed' }));
                } else {
                    if (event === 'Stop') viewer.feature.stopWatching(viewer.binding);
                    else await viewer.loseStream();
                    expect(await start).toMatchObject({ ok: false, errorCode: event === 'Stop' ? 'tool_cancelled' : 'stream_stopped' });
                    expect(viewer.feature.regionWatch.readStream(viewer.binding)).toBeNull();
                }
                expect(answeredBeforePicture).toBe(false);
                expect(stateBeforePicture).toBeNull();
                expect(watchesBeforePicture).toEqual([{ id: 'marked_region', kind: 'whole_picture' }]);
            } finally {
                share.abort();
                await viewer.screen.unmount();
            }
        });
    });

    it('says once that the part the person marked changed', async () => {
        const share = new AbortController();
        await withCall(async call => {
            const { settings } = storage.getState();
            storage.setState({ settings: { ...settings, voice: {
                ...settings.voice, visual: { ...settings.voice.visual, observationMode: 'live_watch' },
            } } });
            // The marked picture itself also goes to Voice with the person's words.
            const reports = () => call.spokenTexts().filter(text => text?.includes(t('voicePresence.heldPicture.changed')));
            const region = { target: { kind: 'marked_region', mode: 'once' } };
            expect(await call.askFor('Tell me when this changes', 'startVoiceWatch', region)).toMatchObject({ ok: false, errorCode: 'voice_watch_share_required' });
            call.beginReply('no_share');
            call.endReply('no_share');
            const viewer = await openSharedViewer(share);
            try {
                const picture = { id: 'held', image: { width: 3, height: 3, scale: 1 }, uri: viewer.raster.uri };
                viewer.binding.marks.present(picture);
                viewer.binding.marks.update(picture, 'person', [{ id: 'marked', kind: 'rectangle', color: 'red', size: 's',
                    rect: { x: 1, y: 1, width: 1, height: 1 } }]);
                const started = call.askFor('Tell me when this changes', 'startVoiceWatch', region);
                await vi.waitFor(() => expect(viewer.watching()).toBe(1));
                const watchesBeforePicture = viewer.feature.readWatches();
                expect(await seedRegionWatch(viewer, started)).toMatchObject({ status: 'completed' });
                expect(watchesBeforePicture).toEqual([{ id: 'marked_region', kind: 'marked_region' }]);
                call.beginReply('confirmed');
                call.endReply('confirmed');
                await settled();
                expect(reports()).toEqual([]);

                await viewer.show(viewer.raster.picture('#00ff00'));
                await vi.waitFor(() => expect(reports()).toHaveLength(1));
                expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'changed' });
                expect(viewer.feature.regionWatch.readStream(viewer.binding)).toBeNull();
                // Voice says it, so the screen reader is not told a second time.
                expect(viewer.screen.getTextContent()).not.toContain(t('voicePresence.heldPicture.changed'));
                await viewer.show(viewer.raster.uri);
                call.beginReply('report');
                call.endReply('report', [{ type: 'function_call', call_id: 'again', name: 'startVoiceWatch', arguments: JSON.stringify(region) }]);
                await settled();
                expect(reports()).toHaveLength(1);
                // The watch ended, nobody asked for another one, and so no request waits for the person either.
                const again = () => call.sent().find(event => event.item?.call_id === 'again')?.item.output;
                await vi.waitFor(() => expect(again()).toBeDefined());
                expect(JSON.parse(again())).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
            } finally {
                share.abort();
                await viewer.screen.unmount();
            }
        });
    });

    it.each(['once', 'continuous', undefined] as const)('watches the whole shared picture in %s mode', async mode => {
        const share = new AbortController();
        await withCall(async call => {
            const { settings } = storage.getState();
            storage.setState({ settings: { ...settings, voice: { ...settings.voice,
                visual: { ...settings.voice.visual, observationMode: 'live_watch' },
            } } });
            const reports = () => call.spokenTexts().filter(text => text?.includes(t('voicePresence.heldPicture.screenChanged')));
            const viewer = await openSharedViewer(share);
            try {
                const words = mode === 'continuous' ? 'Keep telling me what changes' : 'Tell me when the number of boxes changes';
                expect(await seedRegionWatch(viewer, call.askFor(words, 'startVoiceWatch', { target: { kind: 'marked_region', mode } })))
                    .toMatchObject({ status: 'completed' });
                call.beginReply('confirmed');
                call.endReply('confirmed');
                const before = call.replyRequests();
                await settled();
                expect(reports()).toEqual([]);
                expect(call.replyRequests()).toBe(before);
                await viewer.show(viewer.raster.picture('#00ff00'));
                await vi.waitFor(() => expect(reports()).toHaveLength(1));
                if (mode !== 'once') {
                    expect(reports()[0]).not.toContain('The watch has ended');
                    expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'watching' });
                    call.beginReply('first_change');
                    call.endReply('first_change');
                    await viewer.show(viewer.raster.uri);
                    await vi.waitFor(() => expect(reports()).toHaveLength(2));
                    viewer.feature.stopWatching(viewer.binding);
                    expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'stopped' });
                } else {
                    expect(reports()[0]).toContain('The watch has ended');
                    expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'changed' });
                }
                expect(viewer.feature.regionWatch.readStream(viewer.binding)).toBeNull();
            } finally {
                share.abort();
                await viewer.screen.unmount();
            }
        });
    });

    it.each(['button', 'spoken'] as const)('publishes the same refusal for a %s Watch request once', async requestedBy => {
        const share = new AbortController();
        await withCall(async call => {
            const viewer = await openSharedViewer(share, true);
            try {
                await act(async () => viewer.binding.marks.present({
                    id: 'marked-picture', uri: viewer.raster.uri, image: { width: 300, height: 150, scale: 1 }, chosen: true,
                }));
                await viewer.screen.pressByTestIdAsync('computer-voice-mark');
                await act(async () => expect(viewer.feature.recordComputerPoint(viewer.binding, 'marked-picture', { x: 300, y: 80 })).toBe(true));
                const refusal = { kind: 'region', status: 'unavailable', area: 'marked_region', code: 'target_unavailable' } as const;
                const message = resolveComputerRegionWatchMessage(refusal);
                const reports = () => call.spokenTexts().filter(text => text?.includes(message));
                if (requestedBy === 'button') {
                    await viewer.screen.pressByTestIdAsync('computer-held-watch-region');
                    await vi.waitFor(() => expect(reports()).toHaveLength(1));
                } else {
                    expect(await call.askFor('Tell me when the marked point changes', 'startVoiceWatch',
                        { target: { kind: 'marked_region' } })).toMatchObject({ ok: false, errorCode: refusal.code });
                    call.beginReply('refused');
                    call.endReply('refused');
                    await settled();
                    expect(reports()).toHaveLength(0);
                }
                expect(viewer.feature.regionWatch.read(viewer.binding)).toEqual(refusal);
                const result = viewer.screen.findByTestId('computer-voice-watch-result');
                expect(result && viewer.screen.getTextContent(result)).toBe(message);
                const announcement = viewer.screen.findByTestId('computer-voice-watch-announcement');
                if (announcement) expect(viewer.screen.getTextContent(announcement)).toBe('');
                expect(viewer.watching()).toBe(0);
            } finally {
                share.abort();
                await viewer.screen.unmount();
            }
        });
    });

    it('says the stream ended without reading the queued picture change', async () => {
        const share = new AbortController();
        await withCall(async call => {
            const viewer = await openSharedViewer(share);
            try {
                expect(await seedRegionWatch(viewer, call.askFor('Keep telling me what changes', 'startVoiceWatch',
                    { target: { kind: 'marked_region', mode: 'continuous' } }))).toMatchObject({ status: 'completed' });
                call.beginReply('confirmed');
                call.endReply('confirmed');
                await settled();
                const replies = call.replyRequests();
                const reply = call.personSays('What else is open?');
                await vi.waitFor(() => expect(call.replyRequests()).toBe(replies + 1));
                const playback = call.speaker.sources.length;
                call.beginReply(reply);
                call.playReply(reply);
                await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(playback));
                await viewer.show(viewer.raster.picture('#00ff00'));
                await vi.waitFor(() => expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ changes: 1 }));
                expect(call.spokenTexts().join('\n')).not.toContain(t('voicePresence.heldPicture.screenChanged'));
                await viewer.loseStream();
                await vi.waitFor(() => expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'unavailable' }));
                call.endReply(reply);
                for (const source of call.speaker.sources.slice(playback)) source.onended?.();
                const unavailable = resolveComputerRegionWatchMessage(viewer.feature.regionWatch.read(viewer.binding));
                expect(unavailable).toBeTruthy();
                await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining(unavailable)));
                expect(call.spokenTexts().join('\n')).not.toContain(t('voicePresence.heldPicture.screenChanged'));
            } finally {
                share.abort();
                await viewer.screen.unmount();
            }
        });
    });

    it.each(['before', 'after'] as const)('stops a region watch without a failed answer when the words arrive %s speech stops', async timing => {
        const share = new AbortController();
        await withCall(async call => {
            const viewer = await openSharedViewer(share);
            try {
                expect(await seedRegionWatch(viewer, call.askFor('Keep telling me what changes', 'startVoiceWatch',
                    { target: { kind: 'marked_region', mode: 'continuous' } }))).toMatchObject({ status: 'completed' });
                call.beginReply('confirmed');
                call.endReply('confirmed');
                await settled();
                const before = call.replyRequests();
                const stopSpeech = () => call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'stop' });
                call.emit({ type: 'input_audio_buffer.speech_started', item_id: 'stop' });
                call.emit({ type: 'input_audio_buffer.committed', item_id: 'stop' });
                if (timing === 'after') {
                    stopSpeech();
                    await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 1));
                    call.beginReply('stop_watching');
                }
                call.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'stop', transcript: 'Stop watching.' });
                if (timing === 'before') stopSpeech();
                await vi.waitFor(() => expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'stopped' }));
                if (timing === 'after') {
                    call.emit({ type: 'response.done', response: { id: 'stop_watching', status: 'failed', output: [] } });
                }
                await settled();
                expect(call.replyRequests()).toBe(before + (timing === 'after' ? 1 : 0));
                expect(call.forcedWords()).toEqual([]);
            } finally {
                share.abort();
                await viewer.screen.unmount();
            }
        });
    });

    it('says aloud, once, that a reply failed after the last tool step', async () => {
        const failure = t('settingsVoice.local.machineErrors.voice_response_incomplete');
        await withCall(async call => {
            const said = () => call.sent().filter(event => event.item?.type === 'force_message' && event.item.content[0].text === failure);
            const failReply = (id: string, itemId?: string) => {
                call.beginReply(id, itemId);
                call.emit({ type: 'response.done', response: { id, status: 'failed', output: [] } });
            };
            expect(await call.askFor('Tell me when this changes', 'startVoiceWatch', { target: { kind: 'marked_region' } })).toMatchObject({ ok: false });
            failReply('after_the_tool');
            await vi.waitFor(() => expect(said()).toHaveLength(1));
            // The voice service refuses that sentence too: nothing goes round, and the call goes on.
            failReply('the_sentence', said()[0]!.item.id);
            await settled();
            expect(said()).toHaveLength(1);
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        });
    });

    it('says aloud, once, that the reply to a question failed, unless some of it was heard', async () => {
        const failure = t('settingsVoice.local.machineErrors.voice_response_incomplete');
        await withCall(async call => {
            const said = () => call.sent().filter(event => event.item?.type === 'force_message' && event.item.content[0].text === failure);
            const ask = async (id: string, heard: boolean) => {
                const replies = call.replyRequests();
                call.emit({ type: 'input_audio_buffer.speech_started', item_id: id });
                call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: id });
                call.emit({ type: 'input_audio_buffer.committed', item_id: id });
                call.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: 'What is open?' });
                await vi.waitFor(() => expect(call.replyRequests()).toBe(replies + 1));
                call.beginReply(id);
                if (heard) call.playReply(id);
                await settled();
                call.emit({ type: 'response.done', response: { id, status: heard ? 'incomplete' : 'failed', output: [] } });
                await settled();
            };
            await ask('empty', false);
            await vi.waitFor(() => expect(said()).toHaveLength(1));
            call.beginReply('the_sentence', said()[0]!.item.id);
            call.emit({ type: 'response.done', response: { id: 'the_sentence', status: 'failed', output: [] } });
            await settled();
            expect(said()).toHaveLength(1);
            await ask('cut_short', true);
            expect(said()).toHaveLength(1);
        });
    });

    it.each([
        ['succeeded', 'voicePresence.runWatch.finished'],
        ['cancelled', 'voicePresence.runWatch.cancelled'],
        ['failed', 'voicePresence.runWatch.failed'],
    ] as const)('says once how the Run ended (%s)', async (outcome, sentence) => {
        const run = { runId: 'run_docs', callId: 'call_docs', sidechainId: 'side_docs', intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1 };
        let finish = (_status: typeof outcome) => {};
        const finished = new Promise<typeof outcome>(resolve => { finish = resolve; });
        sessionRpc.mockImplementation(async (method, params) => {
            if (!method.startsWith(`${SESSION_ID}:execution.run.`)) return undefined;
            if ((params as { runId?: string }).runId !== run.runId) {
                return { ok: false, error: 'execution_run_not_found', errorCode: 'execution_run_not_found' };
            }
            if (method.endsWith('.get')) return { run: { ...run, status: 'running' } };
            const status = await finished;
            return { ok: true, status, result: { run: { ...run, status, finishedAtMs: 2 } } };
        });
        await withCall(async call => {
            expect(await call.askFor('Tell me when that other Run is done', 'startVoiceWatch',
                { target: { kind: 'run', runId: 'run_unknown', sessionId: SESSION_ID } })).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
            call.beginReply('refused');
            call.endReply('refused');
            const started = await call.askFor('Tell me when that Run is done', 'startVoiceWatch',
                { target: { kind: 'run', runId: run.runId, sessionId: SESSION_ID } });
            expect(started).toMatchObject({ status: 'completed' });

            const announcer = await renderScreen(React.createElement(VoiceAnnouncer));
            call.beginReply('confirmed');
            call.playReply('confirmed');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            // The Session answers something else while its Run goes on.
            await sessionAnswers(SESSION_ID, 'The title is changed.');
            finish(outcome);
            await settled();
            // Then it hears the Run ended, answers that and finishes too: the same thing, told by the watch.
            await sessionHears(SESSION_ID, { kind: 'agent-event', id: 'run-report', localId: null, createdAt: Date.now(), event: { type: 'worker-update',
                update: composeExecutionRunWorkerUpdateV1({ runId: run.runId, sessionId: SESSION_ID, status: outcome, canInspect: false }) } });
            await sessionAnswers(SESSION_ID, 'The Run ended.');
            call.endReply('confirmed');
            for (const source of call.speaker.sources) source.onended?.();
            call.beginReply('title');
            call.endReply('title');
            await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining(t(sentence))));
            expect(call.spokenTexts()).toEqual(expect.arrayContaining([expect.stringContaining('The title is changed.')]));
            expect(call.spokenTexts().join()).not.toContain('The Run ended.');
            const told = call.spokenTexts().length;

            call.beginReply('report');
            call.endReply('report');
            await settled();
            expect(call.spokenTexts()).toHaveLength(told);
            // Voice says it, so the screen reader is not told a second time.
            expect(announcer.getTextContent()).not.toContain(t(sentence));
            await announcer.unmount();
        });
    });
});

describe('the Session of a watched Run', () => {
    it.each([{ working: false }, { working: true }])('is not reported again when it only answers the end of the Run, unless it worked itself: $working', async ({ working }) => {
        const run = { runId: 'run_quiet', callId: 'call_quiet', sidechainId: 'side_quiet', intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1 };
        let finish = () => {};
        const finished = new Promise<void>(resolve => { finish = resolve; });
        sessionRpc.mockImplementation(async (method, params) => {
            if (!method.startsWith(`${SESSION_ID}:execution.run.`) || (params as { runId?: string }).runId !== run.runId) return undefined;
            if (method.endsWith('.get')) return { run: { ...run, status: 'running' } };
            await finished;
            return { ok: true, status: 'succeeded', result: { run: { ...run, status: 'succeeded', finishedAtMs: 2 } } };
        });
        await withCall(async call => {
            const { voiceHooks } = await import('@/voice/context/voiceHooks');
            const address = { serverId: environment.accountConnection.home.id, sessionId: SESSION_ID };
            const latestTurnStatus = (working ? 'in_progress' : 'completed') as never;
            const metadata = { path: '/work', host: 'work.test' };
            environment.sessionHttp.replaceSession(SESSION_ID, { ...createPlainSessionCurrentProjectionRecordFixture({ id: SESSION_ID, active: true,
                activeAt: Date.now(), metadata }), latestTurnStatus });
            storage.getState().applySessions([createSessionFixture({ id: SESSION_ID, serverId: address.serverId, active: true,
                encryptionMode: 'plain', metadata, latestTurnStatus })]);
            expect(await call.askFor('Tell me when that Run is done', 'startVoiceWatch',
                { target: { kind: 'run', runId: run.runId, sessionId: SESSION_ID } })).toMatchObject({ status: 'completed' });
            call.beginReply('confirmed');
            call.endReply('confirmed');
            finish();
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual([expect.stringContaining(t('voicePresence.runWatch.finished'))]));
            call.beginReply('report');
            call.endReply('report');
            // Nobody has this Session open, so Sync only says that a turn ended there.
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
            await voiceHooks.onReady(address, []);
            await settled();
            if (working) return void await vi.waitFor(() => expect(call.spokenTexts()).toHaveLength(2));
            expect(call.spokenTexts()).toHaveLength(1);
            // The next turn that ends there is other work.
            await voiceHooks.onReady(address, []);
            await settled();
            expect(call.spokenTexts()).toHaveLength(2);
        });
    });
});

async function sessionHears(sessionId: string, message: Message) {
    const { voiceHooks } = await import('@/voice/context/voiceHooks');
    await voiceHooks.onMessages({ serverId: environment.accountConnection.home.id, sessionId }, [message]);
}

/** The Session writes an answer and ends its turn, as Sync reports it. */
async function sessionAnswers(sessionId: string, text: string) {
    const { voiceHooks } = await import('@/voice/context/voiceHooks');
    const address = { serverId: environment.accountConnection.home.id, sessionId };
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
    const answer = [{ kind: 'agent-text', id: text, localId: null, text, createdAt: Date.now() }] as never;
    await voiceHooks.onMessages(address, answer);
    await voiceHooks.onReady(address, answer);
    await settled();
}

describe('a Session watched by speaking', () => {
    const sessionId = 'blue-notes';
    const metadata = { path: '/notes', host: 'notes.test', summary: { text: 'Blue notes', updatedAt: 1 } };
    let status: string;
    const setStatus = (next: string) => {
        status = next;
        environment.sessionHttp.replaceSession(sessionId, { ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true,
            activeAt: Date.now(), metadata }), latestTurnId: 'blue-turn', latestTurnStatus: next as never, pendingCount: 0, pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0 });
    };
    /** The Home pushes the end of the turn. */
    const endTurn = (next: string) => {
        setStatus(next);
        for (const socket of homeSockets) for (const listener of socket.listeners('update')) listener({ id: `ended-${next}`, seq: 2, createdAt: 2, body: {
            t: 'update-session', id: sessionId, latestTurnStatus: next, pendingCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
        } });
    };
    const watch = { target: { kind: 'session', sessionId } };

    beforeEach(() => {
        setStatus('in_progress');
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: environment.accountConnection.home.id, active: true,
            encryptionMode: 'plain', metadata, latestTurnStatus: 'in_progress' as never })]);
        const answer = voiceRequest.getMockImplementation()!;
        voiceRequest.mockImplementation((path, init) => path === `/v1/sessions/${sessionId}/messages`
            ? Response.json({ messages: [], hasMore: false, activity: { latestTurnStatus: status, pendingCount: 0, pendingBlockedCount: 0,
                pendingBlockedNoEffectCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 } })
            : answer(path, init));
    });

    const afterCall = (event: 'finished' | 'needs_you') => ({
        target: { kind: 'session', sessionId, afterCall: event },
    });
    const followPath = `/v2/sessions/${sessionId}/follow`;
    const follow = { sessionId, following: true, notificationLevel: 'important', includeInVoice: false };
    const followWrites = () => voiceRequest.mock.calls.filter(([path, init]) => path === followPath && init?.method === 'PUT');

    async function setUpNotificationBoundary(disposition: 'enabled' | 'off' | 'no-device', write?: (request: RequestInit) => Promise<Response>) {
        const features = createRootLayoutFeaturesResponse({ features: {
            sessions: { enabled: true, following: { enabled: true } },
            voice: { enabled: true, happierVoice: { enabled: true } },
        } });
        primeServerFeaturesSnapshot({ serverId: environment.accountConnection.home.id, snapshot: { status: 'ready', features } });
        await environment.publishAccountSettings({ ...environment.persistedAccountSettings, sessionRemoteAlertsEnabled: disposition !== 'off' });
        const answer = voiceRequest.getMockImplementation()!;
        voiceRequest.mockImplementation((path, init) => {
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === DELIVERY_MUTE_HTTP_PATHS_V1.account) return Response.json({ scopes: [] });
            if (path === '/v1/push-tokens') {
                const device = { id: 'my-phone', token: 'ExponentPushToken[my-phone]', createdAt: 1, updatedAt: 1,
                    remoteAlerts: { v: 1, enabled: true, nativeConsumer: 'android_native_v1',
                        quietHoursOverride: { mode: 'account' }, foregroundBehavior: 'account', previewCeiling: 'account', soundVolume: 1 } };
                return Response.json({ v: 2, accountRemoteAlerts: { settingsVersion: 1, status: disposition === 'off' ? 'disabled' : 'current' },
                    tokens: disposition === 'no-device' ? [] : [device] });
            }
            if (path === followPath) {
                if (init?.method === 'PUT' && write) return write(init);
                return Response.json({ follow, isSessionOwner: true, capabilities: { manageFollow: true }, voiceInitialSnapshotPending: false });
            }
            return answer(path, init);
        });
    }

    it.each([['off', 'notifications_off', false], ['no-device', 'no_device', true]] as const)(
        'reports %s and watches in the open call without changing Follow',
        async (availability, notification, exactSpeech) => {
            await setUpNotificationBoundary(availability);
            const call = await openHostedVoiceCall(environment, exactSpeech);
            try {
                const watch = call.askFor('Notify me when Blue notes finishes', 'startVoiceWatch', afterCall('finished'));
                if (exactSpeech) {
                    void watch.catch(() => {});
                    await vi.waitFor(() => expect(call.forcedWords()).toEqual([
                        [t('voiceSurface.followAfterCallNoDevice'), t('voiceSurface.followInCall')].join(' '),
                    ]));
                    await call.playForcedWords();
                }
                const result = await watch;
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true, notification, watchingInCall: true });
                if (exactSpeech) expect(result.notificationTold).toBe(true);
                expect(followWrites()).toEqual([]);
                expect(getVoiceSessionSnapshot().status).toBe('connected');
                const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
                const feature = await getRegisteredVoiceVisualFeature();
                if (!feature?.available) throw new Error('Expected the registered visual feature');
                expect(feature.runWatch.read()?.status).toBe('watching');
                await vi.waitFor(() => {
                    endTurn('completed');
                    expect(feature.runWatch.read()?.status).toBe('finished');
                }, { timeout: 5_000 });
            } finally { await call.close(); }
        },
    );

    it.each([
        { availability: 'off', endFirst: false, unavailable: 'voiceSurface.followAfterCallOff' },
        { availability: 'no-device', endFirst: false, unavailable: 'voiceSurface.followAfterCallNoDevice' },
        { availability: 'enabled', endFirst: false },
        { availability: 'enabled', endFirst: true },
    ] as const)('settles an alert before End in the same Hosted reply ($availability, End first: $endFirst)', async ({ availability, endFirst, ...test }) => {
        await setUpNotificationBoundary(availability, async () =>
            Response.json({ changed: true, follow, voiceInitialSnapshotPending: false }));
        const settings = environment.persistedAccountSettings;
        await environment.publishAccountSettings({ ...settings, actionsSettingsV1: {
            ...settings.actionsSettingsV1, approvalWaivedSurfaces: { [VOICE_WATCH_START_ACTION_ID_V1]: ['voice'] },
        } });
        await withCall(async call => {
            const previousReplies = call.replyRequests();
            const id = call.personSays('Notify me when Blue notes finishes, then end the call.');
            await vi.waitFor(() => expect(call.replyRequests()).toBe(previousReplies + 1));
            const watch = { type: 'function_call', call_id: 'watch-in-reply', name: 'startVoiceWatch',
                arguments: JSON.stringify(afterCall('finished')) };
            const end = { type: 'function_call', call_id: 'end-in-reply', name: 'endVoiceCall', arguments: '{}' };
            call.beginReply(id);
            call.endReply(id, endFirst ? [end, watch] : [watch, end]);

            if ('unavailable' in test && test.unavailable) {
                const unavailable = t(test.unavailable);
                await vi.waitFor(() => expect(call.forcedWords()).toEqual([
                    [unavailable, t('voiceSurface.followInCall')].join(' '),
                ]));
                await call.playForcedWords();
                await vi.waitFor(() => {
                    const result = call.sent().find(event => event.item?.call_id === end.call_id)?.item.output;
                    expect(JSON.parse(result ?? '{}')).toMatchObject({ errorCode: 'tool_cancelled' });
                });
                expect(getVoiceSessionSnapshot().status).toBe('connected');
                expect(followWrites()).toEqual([]);
                return;
            }

            await vi.waitFor(() => expect(followWrites()).toHaveLength(1));
            await vi.waitFor(() => expect(call.forcedWords()).toEqual([t('voiceSurface.followAfterCallFinished')]));
            expect(getVoiceSessionSnapshot().status).toBe('connected');
            await call.playForcedWords();
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().status).toBe('disconnected'));
            expect(followWrites()).toHaveLength(1);
        });
    });

    it('returns a Session list and asks for a reply when the same reply arms a Watch', async () => {
        await setUpNotificationBoundary('enabled', async () =>
            Response.json({ changed: true, follow, voiceInitialSnapshotPending: false }));
        const settings = environment.persistedAccountSettings;
        await environment.publishAccountSettings({ ...settings, actionsSettingsV1: {
            ...settings.actionsSettingsV1, approvalWaivedSurfaces: { [VOICE_WATCH_START_ACTION_ID_V1]: ['voice'] },
        } });
        await withCall(async call => {
            const previousReplies = call.replyRequests();
            const id = call.personSays('Notify me when Blue notes finishes, and which Sessions do I have?');
            await vi.waitFor(() => expect(call.replyRequests()).toBe(previousReplies + 1));
            call.beginReply(id);
            call.endReply(id, [
                { type: 'function_call', call_id: 'watch', name: 'startVoiceWatch', arguments: JSON.stringify(afterCall('finished')) },
                { type: 'function_call', call_id: 'read', name: 'listSessions', arguments: '{}' },
            ]);
            const result = (id: string) => JSON.parse(call.sent().find(event => event.item?.call_id === id)?.item.output ?? '{}');
            await vi.waitFor(() => {
                expect(result('watch')).toMatchObject({ ok: true, notification: 'armed' });
                expect(result('read')).toMatchObject({
                    ok: true, sessions: expect.arrayContaining([expect.objectContaining({ title: 'Blue notes' })]),
                });
                expect(call.replyRequests()).toBe(previousReplies + 2);
            });
            expect(followWrites()).toHaveLength(1);
            expect(call.forcedWords()).toEqual([]);
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        });
    });

    it('keeps the call open without replaying an armed Watch confirmation when the person speaks over it', async () => {
        await setUpNotificationBoundary('enabled', async () =>
            Response.json({ changed: true, follow, voiceInitialSnapshotPending: false }));
        const settings = environment.persistedAccountSettings;
        await environment.publishAccountSettings({ ...settings, actionsSettingsV1: {
            ...settings.actionsSettingsV1, approvalWaivedSurfaces: { [VOICE_WATCH_START_ACTION_ID_V1]: ['voice'] },
        } });
        await withCall(async call => {
            const previousReplies = call.replyRequests();
            const id = call.personSays('Notify me when Blue notes finishes, then end the call.');
            await vi.waitFor(() => expect(call.replyRequests()).toBe(previousReplies + 1));
            call.beginReply(id);
            call.endReply(id, [
                { type: 'function_call', call_id: 'watch', name: 'startVoiceWatch', arguments: JSON.stringify(afterCall('finished')) },
                { type: 'function_call', call_id: 'end', name: 'endVoiceCall', arguments: '{}' },
            ]);
            const confirmation = t('voiceSurface.followAfterCallFinished');
            await vi.waitFor(() => expect(call.forcedWords()).toEqual([confirmation]));
            const playback = call.sent().find(event => event.item?.type === 'force_message')!.item;
            const sourceCount = call.speaker.sources.length;
            call.beginReply('watch-confirmation', playback.id);
            call.emit({ type: 'response.output_audio.delta', response_id: 'watch-confirmation', item_id: playback.id,
                delta: Buffer.from(new Int16Array(24_000).fill(8_000).buffer).toString('base64') });
            await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(sourceCount));
            call.emit({ type: 'response.output_audio_transcript.done', response_id: 'watch-confirmation',
                item_id: playback.id, transcript: confirmation });
            call.endReply('watch-confirmation');
            const repliesAtPlayback = call.replyRequests();
            const spokenTextsAtPlayback = call.spokenTexts();

            const next = call.personSays('Wait, one more thing.');
            await vi.waitFor(() => {
                const end = call.sent().find(event => event.item?.call_id === 'end')?.item.output;
                expect(JSON.parse(end ?? '{}')).toMatchObject({ errorCode: 'tool_cancelled' });
                expect(call.replyRequests()).toBe(repliesAtPlayback + 1);
            });
            call.beginReply(next);
            call.endReply(next);
            await settled();
            expect(call.replyRequests()).toBe(repliesAtPlayback + 1);
            expect(call.spokenTexts()).toEqual(spokenTextsAtPlayback);
            expect(call.forcedWords()).toEqual([confirmation]);
            expect(followWrites()).toHaveLength(1);
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        });
    });

    it.each([true, false])('answers once when a person speaks over an in-call Watch confirmation (shared: %s)', async shared => {
        await setUpNotificationBoundary('off');
        await withCall(async call => {
            const surface = new AbortController();
            let sharedTab: Awaited<ReturnType<typeof shareBrowserTabForWatch>> | undefined;
            try {
                const watch = call.askFor('Tell me when Blue notes is done.', 'startVoiceWatch', afterCall('finished'));
                void watch.catch(() => {});
                const confirmation = [t('voiceSurface.followAfterCallOff'), t('voiceSurface.followInCall')].join(' ');
                await vi.waitFor(() => expect(call.forcedWords()).toEqual([confirmation]));
                if (shared) sharedTab = await shareBrowserTabForWatch(surface.signal);
                const playback = call.sent().find(event => event.item?.type === 'force_message')!.item;
                const start = call.sent().length;
                const sourceCount = call.speaker.sources.length;
                call.beginReply('watch-confirmation', playback.id);
                call.emit({ type: 'response.output_audio.delta', response_id: 'watch-confirmation', item_id: playback.id,
                    delta: Buffer.from(new Int16Array(24_000).fill(8_000).buffer).toString('base64') });
                await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(sourceCount));
                const overlapId = 'watch-overlap';
                call.emit({ type: 'input_audio_buffer.speech_started', item_id: overlapId });
                await settled();
                call.emit({ type: 'response.done', response: { id: 'watch-confirmation', status: 'cancelled', output: [] } });
                for (const source of call.speaker.sources.slice(sourceCount)) source.onended?.();
                await settled();
                call.emit({ type: 'input_audio_buffer.committed', item_id: overlapId });
                call.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: overlapId,
                    transcript: 'What do you see on the page?' });
                call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: overlapId });

                const outcome = await watch;
                expect(outcome).toMatchObject({ ok: true, notification: 'notifications_off', watchingInCall: true });
                expect(outcome.notificationTold).not.toBe(true);
                await vi.waitFor(() => expect(call.sent().slice(start).some(event => event.type === 'response.create')).toBe(true));
                await settled();
                const interactions = () => call.sent().slice(start).flatMap(event => {
                    if (event.type === 'response.create') return ['reply'];
                    if (event.item?.content?.some((part: { type: string }) => part.type === 'input_image')) return ['picture'];
                    return [];
                });
                expect(interactions()).toEqual(shared ? ['picture', 'reply'] : ['reply']);
                call.beginReply('overlap-answer');
                call.endReply('overlap-answer');
                await settled();
                expect(interactions()).toEqual(shared ? ['picture', 'reply'] : ['reply']);
                expect(call.forcedWords()).toEqual([confirmation]);
                expect(followWrites()).toEqual([]);
                expect(getVoiceSessionSnapshot().status).toBe('connected');

                const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
                const feature = await getRegisteredVoiceVisualFeature();
                if (!feature?.available) throw new Error('Expected the registered visual feature');
                expect(feature.runWatch.read()?.status).toBe('watching');
                const report = t('voicePresence.sessionWatch.finished', { name: 'Blue notes' });
                await vi.waitFor(() => {
                    endTurn('completed');
                    expect(feature.runWatch.read()?.status).toBe('finished');
                    expect(call.spokenTexts().filter(text => text?.includes(report))).toHaveLength(1);
                });
                call.beginReply('watch-finished');
                call.endReply('watch-finished');
                await settled();
                expect(call.spokenTexts().filter(text => text?.includes(report))).toHaveLength(1);
            } finally {
                sharedTab?.stop();
                surface.abort();
            }
        });
    });


    it('refuses a Watch hang-up operand for a request to hang up later', async () => {
        await setUpNotificationBoundary('enabled', async () =>
            Response.json({ changed: true, follow, voiceInitialSnapshotPending: false }));
        const call = await openHostedVoiceCall(environment, false);
        try {
            const result = await call.askFor('Hang up when it’s done', 'startVoiceWatch', {
                target: { ...afterCall('finished').target, hangUp: true },
            });
            expect(result).toMatchObject({ ok: false, errorCode: 'invalid_tool_call' });
            expect(followWrites()).toEqual([]);
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        } finally { await call.close(); }
    });

    it('saves only the exact one-shot and keeps the call open after acknowledgement', async () => {
        const requested = createDeferred<void>();
        const acknowledged = createDeferred<void>();
        await setUpNotificationBoundary('enabled', async init => {
            expect(JSON.parse(String(init.body))).toEqual({ once: { kind: 'turn_finished', sourceTurnId: 'blue-turn' } });
            requested.resolve();
            await acknowledged.promise;
            return Response.json({ changed: true, follow, voiceInitialSnapshotPending: false });
        });
        await withCall(async call => {
            const result = call.askFor('Notify me when Blue notes finishes', 'startVoiceWatch', afterCall('finished'));
            await requested.promise;
            expect(call.forcedWords()).toEqual([]);
            expect(getVoiceSessionSnapshot().status).toBe('connected');
            acknowledged.resolve();
            expect(await result).toMatchObject({ ok: true, notification: 'armed' });
            expect(getVoiceSessionSnapshot().status).toBe('connected');
            // The Home merges the wish itself, so nothing is read for it first.
            expect(voiceRequest.mock.calls.filter(([path]) => path === followPath)).toHaveLength(1);
        });
    });

    it('stays in the call when the service cannot say exact words, and lets Voice tell it', async () => {
        await setUpNotificationBoundary('enabled', async () =>
            Response.json({ changed: true, follow, voiceInitialSnapshotPending: false }));
        const call = await openHostedVoiceCall(environment, false);
        try {
            const result = await call.askFor('Notify me when Blue notes finishes', 'startVoiceWatch', afterCall('finished'));
            expect(result).toMatchObject({ ok: true, notification: 'armed' });
            expect(result).not.toHaveProperty('notificationTold');
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        } finally { await call.close(); }
    });

    it('leaves the call open when the one-shot write is refused', async () => {
        await setUpNotificationBoundary('enabled', async () => Response.json({ error: 'invalid_parameters' }, { status: 400 }));
        await withCall(async call => {
            const result = await call.askFor('Notify me if Blue notes needs me', 'startVoiceWatch', afterCall('needs_you'));
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
            expect(JSON.parse(String(followWrites()[0]?.[1]?.body))).toEqual({ once: { kind: 'first_needs_you' } });
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        });
    });

    it('sets the one-time wish for the exact Run and retains its other wish', async () => {
        const runId = 'blue-run';
        const run = { runId, callId: 'blue-call', sidechainId: 'blue-side', intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, status: 'running',
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1 };
        sessionRpc.mockImplementation(async (method, params) => method === `${sessionId}:execution.run.get`
            && (params as { runId?: string }).runId === runId ? { run } : undefined);
        await setUpNotificationBoundary('enabled');
        const answer = voiceRequest.getMockImplementation()!;
        const runPath = '/v2/account/follows/sources';
        const previous = { source: { kind: 'execution_run', sessionId, runId }, following: true, persistent: false,
            policy: { preset: 'quiet' }, once: [{ kind: 'first_needs_you' }] };
        const once = [...previous.once, { kind: 'run_settled' }];
        voiceRequest.mockImplementation((path, init) => path !== runPath ? answer(path, init)
            : init?.method === 'PUT' ? Response.json({ changed: true, follow: { ...previous, once } })
              : Response.json({ follow: previous }));
        await withCall(async call => {
            const result = await call.askFor('Notify me when the Blue notes Run finishes', 'startVoiceWatch', {
                target: { kind: 'run', sessionId, runId, afterCall: 'finished' },
            });
            expect(result).toMatchObject({ ok: true, notification: 'armed' });
            const write = voiceRequest.mock.calls.find(([path, init]) => path === runPath && init?.method === 'PUT');
            expect(JSON.parse(String(write?.[1]?.body))).toEqual({ once });
        });
    });

    it('arms the wish on the ended Turn when a helper still owes an answer', async () => {
        await setUpNotificationBoundary('enabled', async () =>
            Response.json({ changed: true, follow, voiceInitialSnapshotPending: false }));
        setStatus('completed');
        environment.sessionHttp.replaceSession(sessionId, {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, activeAt: Date.now(), metadata }),
            latestTurnId: 'blue-turn', latestTurnStatus: 'completed', latestTurnHelpersOut: 'this_request',
        });
        await withCall(async call => {
            const result = await call.askFor('Notify me when Blue notes finishes', 'startVoiceWatch', afterCall('finished'));
            expect(result).toMatchObject({ ok: true, notification: 'armed' });
            expect(followWrites()).toHaveLength(1);
            expect(JSON.parse(String(followWrites()[0]?.[1]?.body))).toEqual({ once: { kind: 'turn_finished', sourceTurnId: 'blue-turn' } });
        });
    });

    it('says the Session already finished and leaves Follow untouched', async () => {
        setStatus('completed');
        await withCall(async call => {
            const result = await call.askFor('Notify me when Blue notes finishes', 'startVoiceWatch', afterCall('finished'));
            expect(result).toMatchObject({ ok: true, notification: 'already_finished' });
            expect(voiceRequest.mock.calls.some(([path, init]) => path.endsWith('/follow') && init?.method === 'PUT')).toBe(false);
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        });
    });

    it.each([
        ['completed', 'voicePresence.sessionWatch.finished'],
        ['cancelled', 'voicePresence.sessionWatch.cancelled'],
        ['failed', 'voicePresence.sessionWatch.failed'],
    ] as const)('says once, at the end, how its work ended (%s)', async (outcome, sentence) => {
        await withCall(async call => {
            expect(await call.askFor('Tell me when Green notes is done', 'startVoiceWatch', { target: { kind: 'session', sessionId: 'unknown' } }))
                .toMatchObject({ ok: false, errorCode: 'session_not_found' });
            call.beginReply('refused');
            call.endReply('refused');
            expect(await call.askFor('Tell me when Blue notes is done', 'startVoiceWatch', watch)).toMatchObject({ ok: true, status: 'completed' });
            call.beginReply('confirmed');
            call.endReply('confirmed');
            await sessionAnswers(sessionId, 'I will wait for the first check.');
            expect(call.spokenTexts()).toEqual([]);

            await vi.waitFor(() => {
                endTurn(outcome);
                expect(call.spokenTexts()).toEqual([expect.stringContaining(t(sentence, { name: 'Blue notes' }))]);
            }, { timeout: 5_000 });
            call.beginReply('report');
            call.endReply('report');
            await sessionAnswers(sessionId, 'All checks are written down.');
            expect(call.spokenTexts()).toHaveLength(1);

            // The next question starts new work, which the general notice reports again.
            await sessionHears(sessionId, { kind: 'user-text', id: 'next', localId: null, text: 'And the second list?', createdAt: Date.now() });
            await sessionAnswers(sessionId, 'The second list is ready.');
            expect(call.spokenTexts()).toHaveLength(2);
        });
    });

    it.each(['helper failure', 'inactive Session'] as const)('keeps a watched Session open until %s', async settlement => {
        await withCall(async call => {
            const { socketApplyFrame } = await import('@/sync/engine/sessions/socketApplyFrame');
            const { sync } = await import('@/sync/syncEngine');
            const { handleUpdate } = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
            let seq = 1;
            const startedAt = Date.now();
            const push = async (latestTurnId: string, latestTurnStatus: PrimaryTurnStatusV1, active: boolean,
                latestTurnHelpersOut?: 'this_request') => {
                status = latestTurnStatus;
                const latestTurnStatusObservedAt = startedAt + seq;
                const fields = { latestTurnId, latestTurnStatus, latestTurnStatusObservedAt };
                environment.sessionHttp.replaceSession(sessionId, {
                    ...createPlainSessionCurrentProjectionRecordFixture({
                        id: sessionId, active, activeAt: startedAt, metadata, updatedAt: latestTurnStatusObservedAt,
                    }),
                    ...fields, latestTurnHelpersOut,
                });
                seq += 1;
                const update = {
                    id: `watched-turn-${seq}`, seq, createdAt: Date.now(),
                    body: { t: 'update-session', id: sessionId, ...fields, active, activeAt: latestTurnStatusObservedAt,
                        pendingCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 },
                };
                await handleUpdate(update);
                for (const socket of homeSockets) for (const listener of socket.listeners('update')) listener(update);
                socketApplyFrame.flushNow();
                await vi.waitFor(() => expect(storage.getState().sessions[sessionId]).toMatchObject({ latestTurnId, latestTurnStatus, active }));
                await settled();
            };
            await push('blue-turn', 'completed', true, 'this_request');
            expect(await call.askFor('Tell me when Blue notes is done', 'startVoiceWatch', watch))
                .toMatchObject({ ok: true, status: 'completed' });
            call.beginReply('confirmed');
            call.endReply('confirmed');
            await settled();
            expect(call.spokenTexts()).toEqual([]);

            if (settlement === 'helper failure') {
                await push('helper-answer', 'in_progress', true);
                expect(call.spokenTexts()).toEqual([]);
                await push('helper-answer', 'failed', true);
            } else {
                await push('blue-turn', 'completed', false, 'this_request');
            }
            const sentence = settlement === 'helper failure' ? 'voicePresence.sessionWatch.failed' : 'voicePresence.sessionWatch.finished';
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual([expect.stringContaining(t(sentence, { name: 'Blue notes' }))]));
        });
    });

    it('says once by itself that a turn failed there, and why, when nobody watches it', async () => {
        const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
        await environment.configureVoice({
            ...voice,
            privacy: { ...voice.privacy, shareSessionSummary: true },
            ui: { ...voice.ui, updates: { ...voice.ui.updates, otherSessions: 'summaries' } },
        });

        await withCall(async call => {
            const { sync } = await import('@/sync/syncEngine');
            const { socketApplyFrame } = await import('@/sync/engine/sessions/socketApplyFrame');
            const { handleUpdate } = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
            let cursor = 1;
            const startedAt = Date.now();
            const projection = (latestTurnId: string, latestTurnStatus: PrimaryTurnStatusV1, latestTurnStatusObservedAt: number,
                lastRuntimeIssue: SessionRuntimeIssueV1 | null = null) =>
                ({ latestTurnId, latestTurnStatus, latestTurnStatusObservedAt, lastRuntimeIssue });
            const record = (turn: ReturnType<typeof projection>) => ({
                ...createPlainSessionCurrentProjectionRecordFixture({
                    id: sessionId, active: true, activeAt: startedAt, metadata,
                    updatedAt: turn.latestTurnStatusObservedAt,
                }),
                ...turn,
            });
            const pushTurn = async (turn: ReturnType<typeof projection>) => {
                status = turn.latestTurnStatus;
                environment.sessionHttp.replaceSession(sessionId, record(turn));
                cursor += 1;
                await handleUpdate({ id: `turn-${cursor}`, seq: cursor, createdAt: Date.now(),
                    body: { t: 'update-session', id: sessionId, ...turn } });
            };
            await pushTurn(projection('blue-turn', 'in_progress', startedAt));
            await call.askFor('Which Sessions are there?', 'listSessions', {});
            call.beginReply('listed');
            call.endReply('listed');
            await pushTurn(projection('blue-turn', 'cancelled', startedAt + 1));
            socketApplyFrame.flushNow();
            await settled();
            expect(call.spokenTexts()).toEqual([]);

            const working = projection('failing-turn', 'in_progress', startedAt + 2);
            await pushTurn(working);
            const failedAt = startedAt + 3;
            const issue = {
                v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: failedAt,
            } satisfies SessionRuntimeIssueV1;
            const failed = projection(working.latestTurnId, 'failed', failedAt, issue);
            // A detail read that started before the failure can still finish after its push.
            const readStarted = createDeferred<void>();
            const readResult = createDeferred<void>();
            const answer = voiceRequest.getMockImplementation()!;
            voiceRequest.mockImplementation(async (path, init) => {
                if (path === `/v2/sessions/${sessionId}` && (init?.method ?? 'GET') === 'GET') {
                    readStarted.resolve();
                    await readResult.promise;
                    return Response.json({ session: record(working) });
                }
                return answer(path, init);
            });
            const read = sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false });
            try {
                await Promise.race([
                    readStarted.promise,
                    read.then(() => { throw new Error('Expected the Home detail read'); }),
                ]);
                await pushTurn(failed);
            } finally {
                readResult.resolve();
                voiceRequest.mockImplementation(answer);
            }
            await read;
            expect(storage.getState().sessions[sessionId]).toMatchObject({
                latestTurnId: working.latestTurnId, latestTurnStatus: 'failed', latestTurnStatusObservedAt: failedAt,
            });
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual([expect.stringMatching(/usage_limit/)]));
            expect(call.spokenTexts()[0]).toContain(t('voicePresence.sessionWatch.failed', { name: 'Blue notes' }));
            call.beginReply('report');
            call.endReply('report');
            await settled();
            await pushTurn(failed);
            socketApplyFrame.flushNow();
            await settled();
            expect(call.spokenTexts()).toHaveLength(1);

            const currentVoice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
            await environment.configureVoice({
                ...currentVoice,
                ui: { ...currentVoice.ui, updates: { ...currentVoice.ui.updates, activeSession: 'none', otherSessions: 'none' } },
            });
            await pushTurn(projection('muted-turn', 'in_progress', failedAt + 1));
            await pushTurn(projection('muted-turn', 'failed', failedAt + 2, {
                ...issue, occurredAt: failedAt + 2,
            }));
            socketApplyFrame.flushNow();
            await settled();
            expect(call.spokenTexts()).toHaveLength(1);
        });
    });

    it('sends no message and starts no Session or Run in a reply nobody asked for, also after a look-up', async () => {
        await withCall(async call => {
            const message = { sessionTitle: 'Blue notes', message: 'Check the list' };
            const replyCalls = async (id: string, name: string, args: unknown): Promise<Record<string, any>> => {
                call.beginReply(id);
                call.endReply(id, [{ type: 'function_call', call_id: `${id}_call`, name, arguments: JSON.stringify(args) }]);
                const output = () => call.sent().find(event => event.item?.call_id === `${id}_call`)?.item.output;
                await vi.waitFor(() => expect(output()).toBeDefined());
                return JSON.parse(output());
            };
            // This Home takes no message, so one that Voice may send ends as "not sent" there.
            const tried = { ok: false, errorCode: 'target_unavailable' };
            // Asked for, but Voice looks something up first: the next reply still belongs to the person's words.
            expect(await call.askFor('Tell Blue notes to check the list', 'listSessions', {})).toMatchObject({ ok: true });
            expect(await replyCalls('looked_up', 'sendSessionMessage', message)).toMatchObject(tried);
            call.beginReply('sent');
            call.endReply('sent');
            await settled();

            // The Session answers by itself, and the App has Voice say so.
            await sessionAnswers(SESSION_ID, 'The list is checked.');
            await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining('The list is checked.')));
            expect(await replyCalls('report', 'listSessions', {})).toMatchObject({ ok: true });
            const refused = { ok: false, errorCode: 'voice_tool_requires_user_input', details: { nextStep: expect.stringContaining('Shall I') } };
            expect(await replyCalls('unasked', 'sendSessionMessage', message)).toMatchObject(refused);
            expect(await replyCalls('unasked_start', 'spawnSession', { initialInput: { text: 'Check the list' } })).toMatchObject(refused);
            expect(await replyCalls('unasked_run', 'startDelegate', { backendTargetKeys: ['agent:codex'], instructions: 'Check the list' })).toMatchObject(refused);
            call.beginReply('shall_i');
            call.endReply('shall_i');
            await settled();

            expect(await call.askFor('Yes', 'sendSessionMessage', message)).toMatchObject(tried);
        });
    });

    it.each([
        { ends: 'before', shared: true, shareTitle: true, muted: false },
        { ends: 'after', shared: true, shareTitle: true, muted: false },
        { ends: 'after', shared: false, shareTitle: false, muted: false },
        { ends: 'after', shared: true, shareTitle: true, muted: true },
    ] as const)('reports an explicitly awaited answer with no duplicated Ready (turn ends $ends, answers shared: $shared, source muted: $muted)', async ({ ends, shared, shareTitle, muted }) => {
        const [{ createExternalActionAccountHttpBoundary }, { createMachineReadBatchResponseFixture }, { actionSpecToActionDefinitionV1 }, { getActionSpec },
            { getActiveServerSnapshot }, { voiceHooks }] = await Promise.all([
            import('@/dev/testkit/harness/externalActionAccountHttpBoundary'), import('@/dev/testkit/fixtures/machineFixtures'),
            import('@happier-dev/protocol/actions/actionCatalog'), import('@happier-dev/protocol/actions/actionSpecs'),
            import('@/sync/domains/server/serverRuntime'), import('@/voice/context/voiceHooks'),
        ]);
        await environment.dispose();
        environment = await createOpenAiVoiceRuntimeEnvironment({ voiceRequest, sessionRpc, serverIdentityId: 'srv_watch' });
        const accountId = 'openai-composed-account';
        const { serverId, serverUrl } = getActiveServerSnapshot();
        const address = { serverId, sessionId };
        /** The Home says that a turn ended there; nobody has the Session open. */
        const turnEnds = async () => {
            storage.getState().applySessions([{ ...storage.getState().sessions[sessionId]!, latestTurnStatus: 'completed' }]);
            await voiceHooks.onReady(address, []);
        };
        const onMachine = { ...metadata, machineId: 'm1' };
        environment.sessionHttp.replaceSession(sessionId, { ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true,
            activeAt: Date.now(), metadata: onMachine }), latestTurnStatus: 'in_progress' });
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, active: true, presence: 'online', encryptionMode: 'plain',
            metadata: onMachine, latestTurnStatus: 'in_progress' })]);
        const answer = createDeferred<void>();
        const mintStarted = createDeferred<void>();
        const releaseMint = createDeferred<void>();
        const sendIssued = createDeferred<void>();
        const fullAnswer = 'All green.\n\n1. Run `pnpm test`.\n2. See the attached logs.';
        const { bindExternalActionExecutionAuthorizationHttpPathV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
        const boundaries = await Promise.all((['action.spec.get', 'session.message.send'] as const).map(actionId =>
            createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: 'srv_watch', accountId, machineId: 'm1', tokenEpoch: 0, actionId,
                execute: async () => {
                    if (actionId === 'action.spec.get') return { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'),
                        { surface: 'ui', includeOutputSchema: true }) };
                    sendIssued.resolve();
                    await answer.promise;
                    if (ends === 'before') await turnEnds();
                    return { status: 'replied', localId: 'told', outcome: { kind: 'answer', text: fullAnswer,
                        messageRef: { kind: 'session', session: { serverId: 'srv_watch', sessionId }, messageId: 'answer' } } };
                } })));
        const others = voiceRequest.getMockImplementation()!;
        let scopes: FollowDeliveryMuteScopeV1[] = [];
        voiceRequest.mockImplementation(async (path, init) => {
            if (path === bindExternalActionExecutionAuthorizationHttpPathV1('session.message.send')) {
                mintStarted.resolve();
                await releaseMint.promise;
            }
            if (path === DELIVERY_MUTE_HTTP_PATHS_V1.account && init?.method === 'PUT') {
                scopes = [ChangeDeliveryMuteRequestV1Schema.parse(JSON.parse(String(init.body))).scope];
                return Response.json({ changed: true, disposition: 'muted' });
            }
            if (path === DELIVERY_MUTE_HTTP_PATHS_V1.account && (init?.method ?? 'GET') === 'GET') {
                return Response.json({ scopes });
            }
            for (const boundary of boundaries) {
                const machine = { ...boundary.machine, operationProtocolCapabilitiesRevision: 1,
                    operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] } } };
                if (path === '/v1/machines') return Response.json([machine]);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? machine : null);
                const answer = await boundary.handle(new URL(path, serverUrl), init);
                if (answer) return answer;
            }
            return await others(path, init);
        });
        if (muted) {
            expect(await executeSessionFollowAction({
                actionId: 'session.delivery.mute.set',
                input: { receiver: { kind: 'account' }, scope: { kind: 'sender_session', sessionId } },
                serverId,
            })).toMatchObject({ kind: 'ok', value: { disposition: 'muted' } });
        }
        await withCall(async call => {
            const { settings } = storage.getState();
            storage.setState({ settings: { ...settings, voice: { ...settings.voice, privacy: { ...settings.voice.privacy, shareRecentMessages: shared, shareSessionSummary: shareTitle } } } });
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
            const finishes = () => call.spokenTexts().filter(text => text?.includes('finished working')).length;
            const reply = call.askFor('Ask blue notes to run the tests and tell me what it says', 'sendSessionMessage',
                { sessionTitle: 'Blue notes', message: 'Run the tests', reply: 'wait' });
            void reply.catch(() => {});
            try {
                await mintStarted.promise;
                expect(call.forcedWords()).toEqual([]);
            } finally { releaseMint.resolve(); }
            await sendIssued.promise;
            await vi.waitFor(() => expect(call.forcedWords()).toEqual([
                t('voiceSurface.sessionReplyAwaited', shareTitle ? { title: 'Blue notes' } : {}),
            ]));
            const beforeContinuation = call.replyRequests();
            await call.playForcedWords();
            expect(await reply).toMatchObject({ status: 'awaiting_reply' });
            await vi.waitFor(() => expect(call.replyRequests()).toBe(beforeContinuation + 1));
            call.beginReply('waiting');
            call.endReply('waiting');
            await settled();
            expect(finishes()).toBe(0);
            answer.resolve();
            await vi.waitFor(() => expect(call.replyRequests()).toBe(beforeContinuation + 2));
            const report = call.spokenTexts().at(-1)!;
            const told = JSON.parse(report.slice(report.indexOf('{')));
            expect(told).toMatchObject({ status: 'replied', outcome: { kind: 'answer' } });
            if (shareTitle) expect(told.title).toBe('Blue notes');
            else expect(told).not.toHaveProperty('title');
            if (shared) {
                expect(told.outcome.text).toBe(fullAnswer);
                expect(told.summary).toBeUndefined();
            } else {
                expect(told.outcome).not.toHaveProperty('text');
            }
            expect(call.forcedWords()).toHaveLength(1);
            call.beginReply('told');
            call.playReply('told');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            call.endReply('told', [{ type: 'message', role: 'assistant', content: [{ type: 'audio',
                transcript: shared ? 'Blue notes says the checks passed.' : 'There is an answer' }] }]);
            await settled();
            for (const source of call.speaker.sources) source.onended?.();
            await settled();
            if (ends === 'after') await turnEnds();
            await settled();
            expect(finishes()).toBe(shared ? 0 : 1);
            if (!shared) {
                call.beginReply('finished');
                call.endReply('finished');
            }
            // The closed Session does other work without Voice waiting on an answer.
            storage.getState().applySessions([{ ...storage.getState().sessions[sessionId]!, latestTurnStatus: 'in_progress' }]);
            await turnEnds();
            if (muted) expect(finishes()).toBe(0);
            else await vi.waitFor(() => expect(finishes()).toBe(shared ? 1 : 2));
        });
    });

    it.each([
        { target: 'current', reply: 'none', spokenReplies: 'always', afterApproval: false },
        { target: 'background', reply: 'none', spokenReplies: 'always', afterApproval: false },
        { target: 'current', reply: 'none', spokenReplies: 'always', afterApproval: true },
        { target: 'current', reply: 'wait', spokenReplies: 'always', afterApproval: false },
        { target: 'background', reply: 'wait', spokenReplies: 'always', afterApproval: false },
        { target: 'current', reply: 'wait', spokenReplies: 'off', afterApproval: false },
    ] as const)('reports only the owed answer from a muted $target Session after the send returns ($reply, spoken replies $spokenReplies, after approval $afterApproval)', async ({ target, reply, spokenReplies, afterApproval }) => {
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { sync } = await import('@/sync/syncEngine');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
        const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { getActionSpec, SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
        await environment.dispose();
        environment = await createOpenAiVoiceRuntimeEnvironment({ voiceRequest, sessionRpc, serverIdentityId: 'srv_watch' });
        const { serverId, serverUrl } = getActiveServerSnapshot();
        const address = { serverId, sessionId };
        const onMachine = { ...metadata, summary: { text: 'Harbour', updatedAt: 1 }, machineId: 'm1' };
        const harbour = createPlainSessionCurrentProjectionRecordFixture({
            id: sessionId, active: true, activeAt: Date.now(), metadata: onMachine,
        });
        environment.sessionHttp.replaceSession(sessionId, harbour);
        storage.getState().applySessions([createSessionFixture({ ...address, active: true, presence: 'online',
            encryptionMode: 'plain', metadata: onMachine })]);
        const accepted = createDeferred<{ localId: string; message: string }>();
        const sentMessageIds: string[] = [];
        const sameBatch = target === 'current' && reply === 'none';
        const muteReadStarted = createDeferred<void>();
        const releaseMuteRead = createDeferred<void>();
        let holdMuteRead = false;
        const boundaryOptions = { serverUrl, serverIdentityId: 'srv_watch', accountId: 'openai-composed-account',
            machineId: 'm1', tokenEpoch: 0 };
        const describe = await createExternalActionAccountHttpBoundary({ ...boundaryOptions, actionId: 'action.spec.get',
            execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'),
                { surface: 'ui', includeOutputSchema: true }) }) });
        const send = await createExternalActionAccountHttpBoundary({ ...boundaryOptions, actionId: 'session.message.send',
            execute(input, { requestId }) {
                const message = SessionSendMessageInputSchema.parse(input);
                expect(message).toMatchObject({ sessionId, message: 'What failed?', reply });
                if (!('message' in message)) throw new Error('Expected the authored question');
                const localId = message.localId ?? requestId;
                if (!localId) throw new Error('Expected an id for the sent question');
                sentMessageIds.push(localId);
                accepted.resolve({ localId, message: message.message });
                const admission = { status: 'accepted', localId };
                return reply === 'wait'
                    ? { ok: false, errorCode: 'session_reply_timeout', error: 'session_reply_timeout', details: { admission } }
                    : admission;
            },
            failure: outcome => ActionExecuteFailureSchema.safeParse(outcome).data ?? null,
        });
        let scopes: FollowDeliveryMuteScopeV1[] = [];
        const messages: Array<{ id: string; seq: number; localId: string | null; sidechainId: null; messageRole: 'user' | 'agent';
            createdAt: number; updatedAt: number; content: { t: 'plain'; v: { role: 'user' | 'agent'; content: unknown } } }> = [];
        const turnsByInput = new Map<string, { turnId: string; status: 'completed'; startedAt: number; updatedAt: number;
            terminalAt: number; transcriptAnchors: { startUserMessageSeq: number; endSeqInclusive: number; finalAssistantMessageSeq: number } }>();
        const others = voiceRequest.getMockImplementation()!;
        voiceRequest.mockImplementation(async (path, init) => {
            if (path === DELIVERY_MUTE_HTTP_PATHS_V1.account && init?.method === 'PUT') {
                scopes = [ChangeDeliveryMuteRequestV1Schema.parse(JSON.parse(String(init.body))).scope];
                return Response.json({ changed: true, disposition: 'muted' });
            }
            if (path === DELIVERY_MUTE_HTTP_PATHS_V1.account && (init?.method ?? 'GET') === 'GET') {
                if (holdMuteRead) {
                    muteReadStarted.resolve();
                    await releaseMuteRead.promise;
                }
                return Response.json({ scopes });
            }
            const url = new URL(path, serverUrl);
            if (url.pathname === '/v2/sessions') {
                return Response.json({ sessions: [harbour], hasNext: false, nextCursor: null });
            }
            if (url.pathname === `/v1/sessions/${sessionId}/messages`) {
                const afterSeq = Number(url.searchParams.get('afterSeq') ?? 0);
                return Response.json({ hasMore: false, nextAfterSeq: null, messages: messages.filter(row => row.seq > afterSeq) });
            }
            if (url.pathname.startsWith(`/v2/sessions/${sessionId}/messages/by-local-id/`)) {
                const localId = decodeURIComponent(url.pathname.split('/').at(-1)!);
                const original = messages.find(row => row.localId === localId);
                const turn = turnsByInput.get(localId);
                return original ? Response.json({ message: { ...original, ...(turn ? { acceptedTurnId: turn.turnId, turn } : {}) } })
                    : Response.json({}, { status: 404 });
            }
            const machine = { ...send.machine, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] } } };
            if (path === '/v1/machines') return Response.json([machine]);
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? machine : null);
            return await send.handle(new URL(path, serverUrl), init) ?? await describe.handle(new URL(path, serverUrl), init)
                ?? await others(path, init);
        });
        const muteHarbour = () => executeSessionFollowAction({ actionId: 'session.delivery.mute.set',
            input: { receiver: { kind: 'account' }, scope: { kind: 'sender_session', sessionId } }, serverId,
        });
        expect(await muteHarbour()).toMatchObject({ kind: 'ok', value: { disposition: 'muted' } });
        await environment.configureVoice({ ...voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1), spokenReplies });
        await withCall(async call => {
            const { settings } = storage.getState();
            storage.setState({ settings: { ...settings, voice: { ...settings.voice,
                privacy: { ...settings.voice.privacy, shareRecentMessages: true, shareSessionSummary: true } } } });
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress(target === 'current' ? address : { serverId, sessionId: SESSION_ID });
            const sendInput = { sessionTitle: 'Harbour', message: 'What failed?', reply };
            const sendAfterApproval = async () => {
                const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
                const feature = await getRegisteredVoiceVisualFeature();
                if (!feature?.available) throw new Error('Expected the mounted visual attempt');
                const requests = call.replyRequests();
                const personReply = call.personSays('Save that value, ask Harbour what failed, then check whether it is active.');
                await vi.waitFor(() => expect(call.replyRequests()).toBe(requests + 1));
                call.beginReply(personReply);
                const approved = createDeferred<void>();
                await feature.waitingRequests.follow({ actionId: 'browser.automation.setValue', input: {}, subject: new AbortController().signal,
                    async run({ ask }) {
                        ask('request', { serverId, accountId: 'openai-composed-account' });
                        await approved.promise;
                        return { ok: true, result: { status: 'succeeded' } };
                    },
                });
                call.playReply(personReply);
                await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
                call.endReply(personReply);
                await settled();
                approved.resolve();
                for (const source of call.speaker.sources) source.onended?.();
                await vi.waitFor(() => {
                    expect(call.spokenTexts()).toContainEqual(expect.stringContaining('go on with what they asked for'));
                    expect(call.replyRequests()).toBe(requests + 2);
                });
                call.beginReply('after_approval');
                call.endReply('after_approval', [{ type: 'function_call', call_id: 'approved_send', name: 'sendSessionMessage',
                    arguments: JSON.stringify(sendInput) }]);
                const output = () => call.sent().find(event => event.item?.call_id === 'approved_send')?.item.output;
                await vi.waitFor(() => expect(output()).toBeDefined());
                return JSON.parse(output());
            };
            const independentAnswer = target === 'background' && reply === 'wait' && spokenReplies === 'always'
                ? 'Two plus two is four.' : null;
            const tool = afterApproval ? sendAfterApproval() :
                call.askFor(reply === 'none' ? 'Ask Harbour what failed, then check whether it is active.'
                    : independentAnswer ? 'Ask Harbour what failed, and tell me what two plus two is.' : 'Ask Harbour what failed.',
                    'sendSessionMessage', sendInput);
            if (reply === 'wait') {
                if (spokenReplies === 'off') {
                    expect(call.sent().find(event => event.type === 'session.update')?.session.output_modalities).toEqual(['text']);
                    expect(call.forcedWords()).toEqual([]);
                } else {
                    await vi.waitFor(() => expect(call.forcedWords()).toContain(t('voiceSurface.sessionReplyAwaited', { title: 'Harbour' })));
                    await call.playForcedWords();
                }
                expect(await tool).toMatchObject({ status: 'awaiting_reply' });
                call.beginReply('waiting');
                if (independentAnswer) {
                    const before = call.speaker.sources.length;
                    call.playReply('waiting');
                    await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(before));
                    call.endReply('waiting', [{ type: 'message', role: 'assistant',
                        content: [{ type: 'audio', transcript: independentAnswer }] }]);
                    for (const source of call.speaker.sources.slice(before)) source.onended?.();
                } else {
                    call.endReply('waiting');
                }
                const pending = `${t('voiceSurface.sessionSendQueued', { title: 'Harbour' })}. ${t('session.askRecord.noAnswerYet')}`;
                await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining(pending)));
                call.beginReply('send_returned');
                if (spokenReplies === 'always') {
                    const before = call.speaker.sources.length;
                    call.playReply('send_returned');
                    await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(before));
                    call.endReply('send_returned', [{ type: 'message', role: 'assistant',
                        content: [{ type: 'audio', transcript: pending }] }]);
                    for (const source of call.speaker.sources.slice(before)) source.onended?.();
                } else {
                    call.endReply('send_returned');
                }
                await settled();
                if (spokenReplies === 'off') return;
            } else {
                expect(await tool).toMatchObject({ status: 'accepted', title: 'Harbour' });
            }
            if (reply === 'none') {
                const confirmation = t('voiceSurface.sessionSendQueued', { title: 'Harbour' });
                await vi.waitFor(() => expect(call.forcedWords()).toEqual([confirmation]));
                const before = call.replyRequests();
                await call.playForcedWords();
                await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 1));
                call.beginReply('check_activity');
                call.endReply('check_activity', [{ type: 'function_call', call_id: 'check_activity', name: 'getSessionActivity',
                    arguments: JSON.stringify({ sessionId }) }]);
                await vi.waitFor(() => {
                    const output = call.sent().find(event => event.item?.call_id === 'check_activity')?.item.output;
                    expect(output && JSON.parse(output)).toMatchObject({ ok: true, active: true });
                });
                await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 2));
                call.beginReply('activity_checked');
                call.endReply('activity_checked');
                expect(call.forcedWords()).toEqual([confirmation]);
            }
            const { localId, message } = await accepted.promise;
            const delivery = sync as unknown as {
                handleUpdate(update: unknown): Promise<void>;
                applyMessages(sessionId: string, messages: NormalizedMessage[]): unknown;
            };
            const addMessage = async (role: 'user' | 'agent', content: unknown, localId: string | null = null, publish = true) => {
                const seq = messages.length + 1;
                const createdAt = Date.now();
                const message = { id: `harbour-${seq}`, seq, localId, sidechainId: null, messageRole: role,
                    createdAt, updatedAt: createdAt, content: { t: 'plain' as const, v: { role, content } } };
                messages.push(message);
                if (publish) await delivery.handleUpdate({ id: `update-${message.id}`, seq, createdAt,
                    body: { t: 'new-message', delivery: 'full', sid: sessionId, message } });
                return message;
            };
            const addAnswer = async (text: string, publish = true) => {
                const input = messages.at(-1)!;
                const answer = await addMessage('agent', { type: 'acp', agentId: 'claude', data: { type: 'text', text } }, null, publish);
                const at = Date.now();
                const turn = { turnId: `turn-${input.id}`, status: 'completed' as const, startedAt: input.createdAt,
                    updatedAt: at, terminalAt: at, transcriptAnchors: { startUserMessageSeq: input.seq,
                        endSeqInclusive: answer.seq, finalAssistantMessageSeq: answer.seq } };
                turnsByInput.set(input.localId!, turn);
                const ready = await addMessage('agent', { type: 'event', id: `harbour-ready-${messages.length}`, data: { type: 'ready' } }, null, publish);
                if (!publish) return;
                await delivery.handleUpdate({ id: `projection-${ready.id}`, seq: ready.seq + 1, createdAt: ready.createdAt,
                    body: { t: 'update-session', id: sessionId, latestTurnId: turn.turnId, latestTurnStatus: 'completed',
                        latestReadyEventSeq: ready.seq, latestReadyEventAt: ready.createdAt } });
                await vi.waitFor(() => expect(storage.getState().sessions[sessionId]?.latestReadyEventSeq).toBe(ready.seq));
            };
            const answer = 'The migration check failed.';
            const readyReports = () => call.spokenTexts().filter(text => text.includes('Coding assistant finished working'));
            if (sameBatch) {
                await addMessage('user', { type: 'text', text: message }, localId, false);
                await addAnswer(answer, false);
                await muteHarbour();
                holdMuteRead = true;
                try {
                    delivery.applyMessages(sessionId, messages.map(row => {
                        const message = normalizeRawMessage(row.id, row.localId, row.createdAt, row.content.v,
                            { seq: row.seq, messageRole: row.messageRole });
                        if (!message) throw new Error('Expected a normalized Harbour message');
                        return message;
                    }));
                    expect(storage.getState().sessionMessages[sessionId]?.latestReadyEventSeq).toBe(3);
                    await muteReadStarted.promise;
                    await settled();
                    expect(readyReports()).toEqual([]);
                } finally {
                    releaseMuteRead.resolve();
                }
            } else {
                if (target === 'current') await sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, awaitMessageHydration: true });
                await addMessage('user', { type: 'text', text: message }, localId);
                await addAnswer(answer);
                if (target === 'background') expect(storage.getState().sessionMessages[sessionId]?.latestReadyEventSeq).toBeFalsy();
            }
            await vi.waitFor(() => expect(readyReports()).toEqual([expect.stringContaining(answer)]));
            const before = call.replyRequests();
            call.beginReply('harbour_answer');
            call.playReply('harbour_answer');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            call.endReply('harbour_answer', [{ type: 'message', role: 'assistant', content: [{ type: 'audio', transcript: answer }] }]);
            for (const source of call.speaker.sources) source.onended?.();
            await settled();
            const spokenBefore = call.spokenTexts();
            await addMessage('user', { type: 'text', text: 'Run another check.' }, 'unrelated');
            await addAnswer('An unrelated check finished.');
            await settled();
            expect(call.spokenTexts()).toEqual(spokenBefore);
            expect(call.replyRequests()).toBe(before);
            expect(sentMessageIds).toEqual([localId]);
        });
    });

    it('stays silent about it after Stop watching', async () => {
        await withCall(async call => {
            expect(await call.askFor('Tell me when Blue notes is done', 'startVoiceWatch', watch)).toMatchObject({ ok: true });
            call.beginReply('confirmed');
            call.endReply('confirmed');
            const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the mounted visual attempt');
            feature.stopWatching();
            endTurn('completed');
            await sessionAnswers(sessionId, 'All checks are written down.');
            expect(call.spokenTexts()).toEqual([]);
        });
    });

    it('lists two watches, asks which to stop, and stops only the one the person picks', async () => {
        const sessionId = 'desk-watch';
        const run = { runId: 'run_build', callId: 'call_build', sidechainId: 'side_build', intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1 };
        const finished = createDeferred<void>();
        sessionRpc.mockImplementation(async method => {
            if (method === `${sessionId}:execution.run.get`) return { run: { ...run, status: 'running' } };
            if (method !== `${sessionId}:execution.run.wait`) return undefined;
            await finished.promise;
            return { ok: true, status: 'succeeded', result: { run: { ...run, status: 'succeeded', finishedAtMs: 2 } } };
        });
        const share = new AbortController();
        await withCall(async call => {
            const { settings } = storage.getState();
            const title = 'S187 Voice Desk';
            const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
            const { serverId } = getActiveServerSnapshot();
            const metadata = { path: '/work', host: 'work.test', summary: { text: title, updatedAt: 1 } };
            environment.sessionHttp.replaceSession(sessionId, createPlainSessionCurrentProjectionRecordFixture({
                id: sessionId, active: true, metadata,
            }));
            storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, active: true, encryptionMode: 'plain', metadata })]);
            storage.setState({ settings: { ...settings, voice: {
                ...settings.voice, visual: { ...settings.voice.visual, observationMode: 'live_watch' },
                privacy: { ...settings.voice.privacy, shareSessionSummary: true },
                ui: { ...settings.voice.ui, updates: { ...settings.voice.ui.updates, otherSessions: 'activity' } },
            } } });
            const viewer = await openSharedViewer(share);
            try {
                expect(await call.askFor('Tell me when the build is done', 'startVoiceWatch', {
                    target: { kind: 'run', runId: run.runId, sessionId },
                })).toMatchObject({ ok: true });
                expect(viewer.feature.runWatch.read()).toMatchObject({ status: 'watching' });
                call.beginReply('build-watched');
                call.endReply('build-watched');
                expect(await seedRegionWatch(viewer, call.askFor('Keep watching this display', 'startVoiceWatch', {
                    target: { kind: 'marked_region', mode: 'continuous' },
                }))).toMatchObject({ ok: true });
                call.beginReply('display-watched');
                call.endReply('display-watched');
                const listed = await call.askFor('What are you watching?', 'getVoiceWatches', {});
                expect(listed).toMatchObject({ ok: true, watches: [
                    { kind: 'run', label: t('runPage.intentTitles.delegate'), id: expect.any(String) },
                    { kind: 'whole_picture' },
                ] });
                expect(listed.watches[0].label).not.toContain(run.runId);
                const [runWatch] = listed.watches as { id: string }[];
                call.beginReply('listed-watches');
                call.endReply('listed-watches');
                const current = storage.getState().settings;
                storage.setState({ settings: { ...current, voice: {
                    ...current.voice, privacy: { ...current.voice.privacy, shareSessionSummary: false },
                } } });
                const privateList = await call.askFor('Stop watching that', 'getVoiceWatches', {});
                expect(privateList).toMatchObject({
                    ok: true, watches: [{ id: runWatch!.id }, { kind: 'whole_picture' }],
                });
                expect(privateList.watches[0]).not.toHaveProperty('label');
                call.beginReply('which-watch');
                call.endReply('which-watch', [{ type: 'message', role: 'assistant', content: [
                    { type: 'audio', transcript: 'Which should I stop watching, the build or the shared display?' },
                ] }]);
                expect(viewer.feature.runWatch.read()).toMatchObject({ status: 'watching' });
                expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'watching' });
                const stopped = await call.askFor('The build. Stop watching that.', 'stopVoiceWatch', {
                    watchId: runWatch!.id,
                });
                expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
                call.beginReply('stopped-watch');
                call.endReply('stopped-watch');
                finished.resolve();
                await settled();
                expect(call.spokenTexts()).toEqual([]);
                expect(viewer.feature.regionWatch.read(viewer.binding)).toMatchObject({ status: 'watching' });
                expect(await call.askFor('What are you watching now?', 'getVoiceWatches', {}))
                    .toMatchObject({ ok: true, watches: [{ kind: 'whole_picture' }] });
            } finally {
                finished.resolve();
                share.abort();
                await viewer.screen.unmount();
            }
        });
    });

    it('returns a Session recovery hint when a named Watch target is refused', async () => {
        sessionRpc.mockImplementation(method => method.endsWith('.get')
            ? { ok: false, errorCode: 'execution_run_not_found', error: 'execution_run_not_found' } : undefined);
        await withCall(async call => {
            const mistakenRun = await call.askFor('Tell me when Blue notes finishes', 'startVoiceWatch', {
                target: { kind: 'run', runId: sessionId, sessionId, afterCall: 'finished' },
            });
            expect(mistakenRun).toMatchObject({
                ok: false, errorCode: 'execution_run_not_found', summary: expect.stringMatching(/may refer to a Session.*listSessions/i),
            });
            call.beginReply('run-refused');
            call.endReply('run-refused');
            const titleAsId = await call.askFor('Keep watching Blue notes', 'startVoiceWatch', {
                target: { kind: 'session', sessionId: 'Blue notes' },
            });
            expect(titleAsId).toMatchObject({
                ok: false, errorCode: 'session_not_found', summary: expect.stringMatching(/listSessions.*Session id/i),
            });
        });
    });

    it.each(['completed', 'failed after a question'] as const)('reports the remaining named Session once when both Home turns settle together (%s)', async outcome => {
        const secondId = 'cedar-desk';
        const secondTitle = 'Cedar Desk';
        const secondMetadata = { path: '/cedar', host: 'notes.test', summary: { text: secondTitle, updatedAt: 1 } };
        const startedAt = Date.now() - 10_000;
        const sessions = [
            { id: sessionId, title: 'Blue notes', metadata, turnId: 'blue-turn' },
            { id: secondId, title: secondTitle, metadata: secondMetadata, turnId: 'cedar-turn' },
        ];
        type WatchedSession = (typeof sessions)[number];
        const retain = (session: WatchedSession, latestTurnStatus: 'in_progress' | 'completed' | 'waiting' | 'failed', at: number, questions = 0) => {
            if (session.id === sessionId) status = latestTurnStatus;
            const turn = { latestTurnId: session.turnId, latestTurnStatus, latestTurnStatusObservedAt: at };
            environment.sessionHttp.replaceSession(session.id, {
                ...createPlainSessionCurrentProjectionRecordFixture({
                    id: session.id, active: true, activeAt: startedAt, metadata: session.metadata, updatedAt: at,
                }),
                ...turn, pendingCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: questions,
            });
            return turn;
        };
        for (const session of sessions) {
            retain(session, 'in_progress', startedAt);
        }
        const { sync } = await import('@/sync/syncEngine');
        const { handleUpdate } = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
        for (const session of sessions) {
            expect(await sync.ensureSessionVisibleForMessageRoute(session.id, { forceRefresh: true, hydrateMessages: false }))
                .toMatchObject({ kind: 'available' });
        }
        // Their current work began before Voice. Neither Session is open on screen.
        const { isSessionListRowVisible } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        expect(isSessionListRowVisible(secondId, environment.accountConnection.home.id, 'session')).toBe(false);
        const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
        await environment.configureVoice({ ...voice, privacy: { ...voice.privacy, shareSessionSummary: true } });

        const failed = outcome === 'failed after a question';
        const releaseTerminalActivityRead = createDeferred<void>();
        let cedarStatus = 'in_progress';
        let cedarPending = 1;
        let cedarQuestions = 0;
        let holdTerminalActivityRead = false;
        const answer = voiceRequest.getMockImplementation()!;
        voiceRequest.mockImplementation(async (path, init) => {
            if (path !== `/v1/sessions/${secondId}/messages`) return answer(path, init);
            if (holdTerminalActivityRead) {
                holdTerminalActivityRead = false;
                await releaseTerminalActivityRead.promise;
            }
            return Response.json({ messages: [], hasMore: false, activity: {
                latestTurnStatus: cedarStatus, pendingCount: cedarPending, pendingBlockedCount: 0,
                pendingBlockedNoEffectCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: cedarQuestions,
            } });
        });
        async function deliver(id: string, seq: number, createdAt: number, body: Record<string, unknown>) {
            const update = { id, seq, createdAt, body };
            const accepted = handleUpdate.call(sync, update);
            for (const socket of homeSockets) for (const listener of socket.listeners('update')) listener(update);
            await accepted;
        }

        await withCall(async call => {
            expect(await call.askFor('Watch Blue notes until it finishes', 'startVoiceWatch', watch)).toMatchObject({ ok: true });
            call.beginReply('blue-watched');
            call.endReply('blue-watched');
            expect(await call.askFor('Watch Cedar Desk until it finishes as well', 'startVoiceWatch', {
                target: { kind: 'session', sessionId: secondId },
            })).toMatchObject({ ok: true });
            call.beginReply('cedar-watched');
            call.endReply('cedar-watched');
            const listed = await call.askFor('What are you watching?', 'getVoiceWatches', {});
            expect(listed).toMatchObject({ ok: true, watches: [
                { kind: 'session', label: 'Blue notes', id: expect.any(String) },
                { kind: 'session', label: secondTitle, id: expect.any(String) },
            ] });
            const watches: { id: string; label: string }[] = listed.watches;
            const blue = watches.find(entry => entry.label === 'Blue notes')!;
            const cedar = watches.find(entry => entry.label === secondTitle)!;
            expect(blue.id).not.toBe(cedar.id);
            call.beginReply('watches-listed');
            call.endReply('watches-listed');
            expect(await call.askFor('Stop watching Blue notes', 'stopVoiceWatch', { watchId: blue.id })).toMatchObject({ ok: true });
            call.beginReply('blue-stopped');
            call.endReply('blue-stopped');
            expect(await call.askFor('What are you watching now?', 'getVoiceWatches', {})).toMatchObject({ ok: true, watches: [cedar] });
            call.beginReply('cedar-listed');
            call.endReply('cedar-listed');
            await settled();
            if (!failed) {
                const at = Date.now() - 1;
                await deliver('cedar-active-with-input', 1, at, {
                    t: 'update-session', id: secondId, latestTurnStatus: 'in_progress', pendingCount: 1,
                    pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
                });
                await settled();
            }
            const completedAt = Date.now();
            const advanceCedar = (next: string, questions = 0) => {
                cedarStatus = next;
                cedarPending = 0;
                cedarQuestions = questions;
            };
            const pushTurn = (session: WatchedSession, next: Parameters<typeof retain>[1], seq: number, at: number,
                questions?: number) => {
                const turn = retain(session, next, at, questions);
                return deliver(`turn-${seq}`, seq, at, {
                    t: 'update-session', id: session.id, ...turn, lastRuntimeIssue: null,
                    ...(questions === undefined ? {} : { pendingCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: questions }),
                });
            };
            if (failed) {
                advanceCedar('waiting', 1);
                await pushTurn(sessions[1]!, 'waiting', 2, completedAt - 1, 1);
                await vi.waitFor(() => expect(storage.getState().sessions[secondId]).toMatchObject({
                    pendingUserActionRequestCount: 1,
                }));
                expect(await call.askFor('Still watching Cedar Desk?', 'getVoiceWatches', {}))
                    .toMatchObject({ ok: true, watches: [{ label: secondTitle }] });
                call.beginReply('waiting-on-question');
                call.endReply('waiting-on-question');
                expect(call.spokenTexts()).toEqual([]);
            }
            advanceCedar(failed ? 'failed' : 'completed');
            holdTerminalActivityRead = !failed;
            try {
                await Promise.all([
                    pushTurn(sessions[0]!, 'completed', 3, completedAt),
                    pushTurn(sessions[1]!, failed ? 'failed' : 'completed', 4, completedAt + 19, failed ? 0 : undefined),
                ]);
                if (!failed) {
                    await vi.waitFor(() => expect(holdTerminalActivityRead).toBe(false));
                    // Home sends ready while the sparse terminal update's activity read is still in flight.
                    await deliver('cedar-ready', 5, completedAt + 20, {
                        t: 'new-message', sid: secondId, delivery: 'full', message: {
                            id: 'cedar-ready-message', seq: 5, localId: null, sidechainId: null,
                            createdAt: completedAt + 20, updatedAt: completedAt + 20,
                            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', data: { type: 'ready' } } } },
                        },
                    });
                    await settled();
                }
            } finally {
                releaseTerminalActivityRead.resolve();
            }
            await vi.waitFor(() => {
                for (const session of sessions) {
                    expect(storage.getState().sessions[session.id]?.latestTurnStatus)
                        .toBe(session.id === secondId && failed ? 'failed' : 'completed');
                }
            });
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual([
                expect.stringContaining(t(failed ? 'voicePresence.sessionWatch.failed' : 'voicePresence.sessionWatch.finished',
                    { name: secondTitle })),
            ]), { timeout: 5_000 });
            if (!failed) {
                call.beginReply('cedar-report');
                call.endReply('cedar-report');
                // The same Session can be watched again after Stop, even if it is now idle.
                expect(await call.askFor('Watch Blue notes again', 'startVoiceWatch', watch)).toMatchObject({ ok: true });
                call.beginReply('blue-watched-again');
                call.endReply('blue-watched-again');
                await vi.waitFor(() => expect(call.spokenTexts()).toEqual([
                    expect.stringContaining(t('voicePresence.sessionWatch.finished', { name: secondTitle })),
                    expect.stringContaining(t('voicePresence.sessionWatch.finished', { name: 'Blue notes' })),
                ]), { timeout: 5_000 });
            }
        });
    });

    it('leaves the name out when Session names are not shared with Voice', async () => {
        await withCall(async call => {
            const { settings } = storage.getState();
            storage.setState({ settings: { ...settings, voice: { ...settings.voice, privacy: { ...settings.voice.privacy, shareSessionSummary: false } } } });
            expect(await call.askFor('Tell me when that Session is done', 'startVoiceWatch', watch)).toMatchObject({ ok: true });
            call.beginReply('confirmed');
            call.endReply('confirmed');
            await vi.waitFor(() => { endTurn('completed'); expect(call.spokenTexts()).toHaveLength(1); }, { timeout: 5_000 });
            expect(call.spokenTexts()[0]).toContain(t('voicePresence.sessionWatch.unnamed'));
            expect(call.spokenTexts()[0]).not.toContain('Blue notes');
        });
    });
});

function installTwoRunWaits(titles?: Readonly<Record<string, string>>) {
    const firstEnded = createDeferred<void>();
    const secondEnded = createDeferred<void>();
    sessionRpc.mockImplementation(async (method, params) => {
        if (!method.startsWith(`${SESSION_ID}:execution.run.`)) return undefined;
        const runId = (params as { runId: string }).runId;
        const run = { runId, callId: `call_${runId}`, sidechainId: `side_${runId}`, intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1 };
        if (method.endsWith('.get')) {
            const title = titles?.[runId];
            return { run: { ...run, status: 'running', ...(title ? { display: { title } } : {}) } };
        }
        const first = runId === 'run_first';
        await (first ? firstEnded : secondEnded).promise;
        const status = first ? 'cancelled' : 'succeeded';
        return { ok: true, status, result: { run: { ...run, status, finishedAtMs: 2 } } };
    });
    return { firstEnded, secondEnded };
}

const namedRunWatch = (runId: string) => ({ target: { kind: 'run', runId, sessionId: SESSION_ID } });

describe('a result that still waits to be said', () => {
    it('stops the speaking Brief and still tells the next Watch result', async () => {
        const { firstEnded, secondEnded } = installTwoRunWaits();
        const { voice } = storage.getState().settings;
        await environment.configureVoice({ ...voice, privacy: { ...voice.privacy, shareSessionSummary: true } });
        const { VoiceBriefBlock } = await import('@/components/voice/brief/VoiceBrief');
        const { executeVoiceBriefOperation } = await import('@/components/voice/brief/voiceBriefActionRuntime');
        const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
        try {
            await withCall(async call => {
                expect(await call.askFor('Tell me when the Run is done', 'startVoiceWatch', namedRunWatch('run_second')))
                    .toMatchObject({ status: 'completed' });
                call.beginReply('watch-confirmed');
                call.endReply('watch-confirmed');
                const feature = await getRegisteredVoiceVisualFeature();
                if (!feature?.available) throw new Error('Expected the mounted Watch owner');
                expect(feature.runWatch.read()).toMatchObject({ status: 'watching' });

                const brief = await renderScreen(React.createElement(VoiceBriefBlock, { onClose() {} }));
                let approve = () => {};
                const approved = new Promise<void>(resolve => { approve = resolve; });
                try {
                    const replies = call.replyRequests();
                    await act(async () => {
                        expect(executeVoiceBriefOperation('request')).toMatchObject({ ok: true, result: { status: 'sent' } });
                    });
                    await vi.waitFor(() => expect(call.replyRequests()).toBe(replies + 1));
                    call.beginReply('brief', 'brief_item');
                    call.playReply('brief');
                    await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
                    const speaker = call.speaker.sources.at(-1)!;
                    await feature.waitingRequests.follow({ actionId: 'browser.automation.setValue', input: {}, subject: new AbortController().signal,
                        async run({ ask }) {
                            ask('request', { serverId: environment.accountConnection.home.id, accountId: 'person' });
                            await approved;
                            return { ok: true, result: { status: 'succeeded' } };
                        } });
                    await act(async () => {
                        expect(executeVoiceBriefOperation('stop')).toMatchObject({ ok: true });
                        await settled();
                    });
                    await vi.waitFor(() => expect(call.sent()).toContainEqual(expect.objectContaining({ type: 'response.cancel' })));
                    expect(speaker.stop).toHaveBeenCalled();
                    call.emit({ type: 'response.done', response: { id: 'brief', status: 'cancelled', output: [] } });
                    speaker.onended?.();
                    approve();
                    await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining('go on with what they asked for')));
                    call.beginReply('approval-outcome');
                    call.endReply('approval-outcome');
                    expect(feature.runWatch.read()).toMatchObject({ status: 'watching' });
                    secondEnded.resolve();
                    await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining(t('voicePresence.runWatch.finished'))));
                } finally {
                    approve();
                    await brief.unmount();
                }
            });
        } finally {
            firstEnded.resolve();
            secondEnded.resolve();
        }
    });

    it('stops only the named Run when two Runs are active', async () => {
        const { firstEnded, secondEnded } = installTwoRunWaits({ run_first: 'Cedar audit', run_second: 'Willow build' });
        try {
            const { voice } = storage.getState().settings;
            await environment.configureVoice({ ...voice, privacy: { ...voice.privacy, shareSessionSummary: true } });
            await withCall(async call => {
                for (const [runId, reply] of [['run_first', 'first_confirmed'], ['run_second', 'second_confirmed']] as const) {
                    expect(await call.askFor('Tell me when this Run is done', 'startVoiceWatch', namedRunWatch(runId)))
                        .toMatchObject({ status: 'completed' });
                    call.beginReply(reply);
                    call.endReply(reply);
                }
                const list = await call.askFor('What are you watching?', 'getVoiceWatches', {});
                expect(list).toMatchObject({ ok: true, watches: [{ kind: 'run', label: 'Cedar audit' }, { kind: 'run', label: 'Willow build' }] });
                const [first, second] = list.watches as [{ id: string }, { id: string }];
                call.beginReply('listed');
                call.endReply('listed');
                expect(await call.askFor('Stop watching Cedar audit', 'stopVoiceWatch', { watchId: first.id }))
                    .toMatchObject({ status: 'completed' });
                call.beginReply('stopped');
                call.endReply('stopped');
                expect(await call.askFor('What are you watching now?', 'getVoiceWatches', {}))
                    .toMatchObject({ ok: true, watches: [{ id: second.id }] });
                call.beginReply('listed_again');
                call.endReply('listed_again');
                firstEnded.resolve();
                secondEnded.resolve();
                await vi.waitFor(() => expect(call.spokenTexts()).toEqual([expect.stringContaining(t('voicePresence.runWatch.finished'))]));
            });
        } finally {
            firstEnded.resolve();
            secondEnded.resolve();
        }
    });

    it('keeps the queued Run result when another Run Watch starts', async () => {
        const { firstEnded, secondEnded } = installTwoRunWaits();
        await withCall(async call => {
            expect(await call.askFor('Tell me when the first Run is done', 'startVoiceWatch', namedRunWatch('run_first')))
                .toMatchObject({ status: 'completed' });
            call.beginReply('first_confirmed');
            call.endReply('first_confirmed');
            await settled();
            const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the mounted visual attempt');

            const before = call.replyRequests();
            call.personSays('Tell me when the second Run is done');
            await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 1));
            call.beginReply('replace');
            call.playReply('replace');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            firstEnded.resolve();
            await vi.waitFor(() => expect(feature.runWatch.read()).toMatchObject({ status: 'finished', runStatus: 'cancelled' }));
            expect(call.spokenTexts()).toEqual([]);

            call.endReply('replace', [{ type: 'function_call', call_id: 'replace_call', name: 'startVoiceWatch',
                arguments: JSON.stringify(namedRunWatch('run_second')) }]);
            const output = () => call.sent().find(event => event.item?.call_id === 'replace_call')?.item.output;
            await vi.waitFor(() => expect(output()).toBeDefined());
            expect(JSON.parse(output())).toMatchObject({ status: 'completed' });
            for (const source of call.speaker.sources) source.onended?.();
            call.beginReply('second_confirmed');
            call.endReply('second_confirmed');
            await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining(t('voicePresence.runWatch.cancelled'))));
            call.beginReply('first_report');
            call.endReply('first_report');
            secondEnded.resolve();
            await vi.waitFor(() => expect(call.spokenTexts()).toContainEqual(expect.stringContaining(t('voicePresence.runWatch.finished'))));
            expect(call.spokenTexts()).toHaveLength(2);
        });
    });

    it('is not said after the person says Stop watching', async () => {
        const run = { runId: 'run_docs', callId: 'call_docs', sidechainId: 'side_docs', intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1 };
        let finish = () => {};
        const finished = new Promise<void>(resolve => { finish = resolve; });
        sessionRpc.mockImplementation(async method => {
            if (!method.startsWith(`${SESSION_ID}:execution.run.`)) return undefined;
            if (method.endsWith('.get')) return { run: { ...run, status: 'running' } };
            await finished;
            return { ok: true, status: 'succeeded', result: { run: { ...run, status: 'succeeded', finishedAtMs: 2 } } };
        });
        await withCall(async call => {
            expect(await call.askFor('Tell me when that Run is done', 'startVoiceWatch',
                { target: { kind: 'run', runId: run.runId, sessionId: SESSION_ID } })).toMatchObject({ status: 'completed' });
            call.beginReply('confirmed');
            call.endReply('confirmed');
            await settled();
            const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the mounted visual attempt');

            const before = call.replyRequests();
            call.emit({ type: 'input_audio_buffer.speech_started', item_id: 'stop' });
            await new Promise(resolve => setTimeout(resolve, 200));
            finish();
            await vi.waitFor(() => expect(feature.runWatch.read()?.status).toBe('finished'));
            call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'stop' });
            call.emit({ type: 'input_audio_buffer.committed', item_id: 'stop' });
            await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 1));
            call.beginReply('stop_watching');
            call.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'stop', transcript: 'Stop watching' });
            await settled();
            call.endReply('stop_watching');
            await settled();
            expect(call.spokenTexts()).toEqual([]);
        });
    });
});

describe('a call before the person speaks', () => {
    const question = 'Should I open the blue folder?';
    const requests = { 'open-folder': { kind: 'user_action' as const, tool: 'AskUserQuestion', createdAt: 1,
        arguments: { questions: [{ question, options: [{ label: 'Yes' }, { label: 'No' }] }] } } };
    const prepareSession = (agentState: { requests: typeof requests } | null) => {
        const serverId = environment.accountConnection.home.id;
        const session = createSessionFixture({ id: 'blue-folder', serverId, active: true, encryptionMode: 'plain',
            metadata: { path: '/notes', host: 'notes.test' }, agentState });
        environment.sessionHttp.replaceSession(session.id, {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, active: true, metadata: session.metadata }),
            agentState: agentState ? JSON.stringify(agentState) : null,
        });
        return session;
    };

    beforeEach(async () => {
        const { voice } = storage.getState().settings;
        await environment.configureVoice({ ...voice, canApproveRequests: true,
            privacy: { ...voice.privacy, sharePermissionRequests: true, shareToolNames: true, shareToolArgs: true,
                shareRecentMessages: true },
            ui: { ...voice.ui, updates: { ...voice.ui.updates, activeSession: 'snippets' } },
        });
    });

    it.each(['same', 'replaced', 'unattended', 'negative first', 'ambiguous', 'two yes choices', 'plain refusal', 'Non-blocking', 'No-op change'])('reads a new question once and accepts only its spoken answer (%s)', async scenario => {
        const session = prepareSession(null);
        storage.getState().applySessions([session]);
        const { sync } = await import('@/sync/syncEngine');
        const { handleUpdate } = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
        await sync.ensureSessionVisibleForMessageRoute(session.id, { forceRefresh: true, hydrateMessages: false });
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
        const answerMethod = `${session.id}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`;
        sessionRpc.mockImplementation(method => method === answerMethod ? { ok: true } : undefined);
        await withCall(async call => {
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: environment.accountConnection.home.id, sessionId: session.id });
            const plainRefusal = ['plain refusal', 'Non-blocking', 'No-op change'].includes(scenario);
            const options = scenario === 'negative first' ? ['Do not open the folder', 'Yes, open the folder']
                : scenario === 'ambiguous' ? ['Open the folder', 'Show its name']
                : scenario === 'two yes choices' ? ['Yes, always allow', 'Allow once', 'No']
                : scenario === 'Non-blocking' ? ['Non-blocking', 'Blocking']
                : scenario === 'No-op change' ? ['No-op change', 'Full rewrite']
                : plainRefusal ? ['Red', 'Blue', 'Green'] : ['Yes', 'No'];
            const questions = scenario === 'ambiguous'
                ? [{ question, options: [{ label: 'Yes' }, { label: 'No' }] },
                    { question: 'How should I present the folder?', options: options.map(label => ({ label })) }]
                : [{ question, options: options.map(label => ({ label })) }];
            const appeared = { 'open-folder': { ...requests['open-folder'], createdAt: Date.now() + 1,
                arguments: { questions } } };
            const pushQuestion = async (version: number, open: Record<string, (typeof requests)['open-folder']> = appeared) => {
                const createdAt = Date.now();
                environment.sessionHttp.updateAgentState(session.id, { requests: open }, version);
                await handleUpdate({ id: `question-${version}`, seq: version, createdAt,
                    body: { t: 'update-session', id: session.id, pendingPermissionRequestCount: 0,
                        pendingUserActionRequestCount: 1, pendingRequestObservedAt: createdAt,
                        agentState: { version, value: JSON.stringify({ requests: open }) } } });
                await settled();
            };
            expect(call.replyRequests()).toBe(0);
            await pushQuestion(2);
            expect(storage.getState().sessions[session.id]?.agentState?.requests).toEqual(appeared);
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual([expect.stringContaining(question)]));
            call.beginReply('read_question');
            call.playReply('read_question');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            call.endReply('read_question');
            for (const source of call.speaker.sources) source.onended?.();
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).not.toBe('speaking'));
            await pushQuestion(3);
            expect(call.spokenTexts()).toEqual([expect.stringContaining(question)]);
            expect(call.replyRequests()).toBe(1);

            if (plainRefusal || ['negative first', 'ambiguous', 'two yes choices'].includes(scenario)) {
                const replies = call.replyRequests();
                const replyId = call.personSays(plainRefusal ? 'Reject that' : 'Yes');
                const toolCallId = `${replyId}_answer`;
                await vi.waitFor(() => expect(call.replyRequests()).toBe(replies + 1));
                call.beginReply(replyId);
                call.endReply(replyId, [{ type: 'function_call', call_id: toolCallId, name: 'answerUserActionRequest',
                    arguments: JSON.stringify({ sessionId: session.id, requestId: 'open-folder', decision: plainRefusal ? 'reject' : 'approve' }) }]);
                const output = () => call.sent().find(event => event.item?.call_id === toolCallId)?.item.output;
                await vi.waitFor(() => expect(output() !== undefined || call.forcedWords().length > 0).toBe(true));
                if (call.forcedWords().length > 0) await call.playForcedWords();
                await vi.waitFor(() => expect(output()).toBeDefined());
                const result = JSON.parse(output());
                const sends = () => sessionRpc.mock.calls.filter(([method]) => method === answerMethod);
                if (scenario === 'negative first') {
                    expect(result).toMatchObject({ ok: true });
                    expect(sends()).toEqual([[answerMethod, expect.objectContaining({
                        id: 'open-folder', answers: { [question]: ['Yes, open the folder'] },
                    })]]);
                } else if (plainRefusal) {
                    expect(result).toMatchObject({ ok: true });
                    expect(sends()).toEqual([[answerMethod, expect.objectContaining({ id: 'open-folder', approved: false })]]);
                    expect(sends()[0]?.[1]).not.toHaveProperty('answers');
                } else {
                    expect(result).toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
                    expect(JSON.stringify(result)).toContain(scenario === 'ambiguous' ? 'How should I present the folder?' : question);
                    for (const option of options) expect(JSON.stringify(result)).toContain(option);
                    expect(sends()).toEqual([]);
                }
                return;
            }

            if (scenario !== 'same') {
                const next = 'Should I delete the blue folder?';
                await pushQuestion(4, { 'delete-folder': { ...requests['open-folder'], createdAt: Date.now() + 1,
                    arguments: { questions: [{ question: next, options: [{ label: 'Yes' }, { label: 'No' }] }] } } });
                await vi.waitFor(() => expect(call.replyRequests()).toBe(2));
                if (scenario === 'unattended') {
                    const answerWithoutWords = async (id: string, requestId: string) => {
                        call.beginReply(id);
                        call.endReply(id, [{ type: 'function_call', call_id: id, name: 'answerUserActionRequest',
                            arguments: JSON.stringify({ sessionId: session.id, requestId, answers: [{ values: ['Yes'] }] }) }]);
                        const output = () => call.sent().find(event => event.item?.call_id === id)?.item.output;
                        await vi.waitFor(() => expect(output()).toBeDefined());
                        return JSON.parse(output());
                    };
                    const gone = await answerWithoutWords('stale_question', 'open-folder');
                    const unattended = await answerWithoutWords('unattended_answer', 'delete-folder');
                    expect(gone).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
                    expect(JSON.stringify(gone)).toContain('Nothing was answered');
                    expect(unattended).toMatchObject({ ok: false, errorCode: 'present_user_required' });
                    expect(sessionRpc.mock.calls.filter(([method]) => method === answerMethod)).toEqual([]);
                    return;
                }
                call.beginReply('unheard');
                call.endReply('unheard');
                await settled();
                const refused = await call.askFor('Yes', 'answerUserActionRequest', {
                    sessionId: session.id, requestId: 'open-folder', answers: [{ question, values: ['Yes'] }] });
                expect(refused).toMatchObject({ errorCode: 'spoken_decision_required' });
                expect(JSON.stringify(refused)).toContain(next);
                // Voice reads the open question; a fixed sentence would leave the person waiting for it.
                await vi.waitFor(() => expect(call.replyRequests()).toBe(4));
                expect(call.forcedWords()).toEqual([]);
                call.beginReply('read_next');
                call.playReply('read_next');
                await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
                call.endReply('read_next');
                for (const source of call.speaker.sources) source.onended?.();
                await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).not.toBe('speaking'));
                expect(sessionRpc.mock.calls.filter(([method]) => method === answerMethod)).toEqual([]);
                expect(await call.askFor('Yes', 'answerUserActionRequest', {
                    sessionId: session.id, requestId: 'delete-folder', answers: [{ values: ['Yes'] }],
                })).toMatchObject({ ok: true });
                expect(sessionRpc.mock.calls.filter(([method]) => method === answerMethod)).toEqual([
                    [answerMethod, expect.objectContaining({ id: 'delete-folder', answers: { [next]: ['Yes'] } })],
                ]);
                return;
            }

            expect(await call.askFor('Yes', 'answerUserActionRequest', {
                sessionId: session.id, requestId: 'open-folder', answers: [{ question, values: ['Yes'] }],
            })).toMatchObject({ ok: true });
            expect(sessionRpc.mock.calls.filter(([method]) => method === answerMethod)).toEqual([
                [answerMethod, expect.objectContaining({ id: 'open-folder', answers: { [question]: ['Yes'] } })],
            ]);
        });
    });

    const location = 'Where should the report go?';
    const format = 'What format should it use?';
    const reportQuestions = [
        { id: 'location', question: location, selection: 'single', required: true, allowCustom: true, allowNote: true,
            options: [{ id: 'archive', label: 'Archive' }] },
        { id: 'format', question: format, selection: 'single', required: true,
            options: [{ id: 'plain', label: 'Plain text' }] },
    ];
    it.each([
        { name: 'text field', said: 'Use the blue folder in my home', answers: [{ freeText: 'the blue folder in my home' }],
            received: { answers: { location: ['the blue folder in my home'] } } },
        { name: 'free text', said: 'Use the blue folder in my home', answers: [{ freeText: 'the blue folder in my home' }],
            received: { answers: { location: [] }, answerDetails: { location: { freeText: 'the blue folder in my home' } } } },
        { name: 'choice with note', said: 'Archive, because the team needs a copy',
            answers: [{ question: location, values: ['Archive'], note: 'The team needs a copy.' }],
            received: { answers: { location: ['archive'] }, answerDetails: { location: { note: 'The team needs a copy.' } } } },
        { name: 'multiple questions', said: 'Use the blue folder, in plain text',
            answers: [{ question: location, freeText: 'the blue folder' }, { question: format, values: ['Plain text'] }],
            received: { answers: { location: [], format: ['plain'] }, answerDetails: { location: { freeText: 'the blue folder' } } } },
        { name: 'choices only', said: 'Archive', answers: [{ question: location, values: ['Archive'] }],
            received: { answers: { location: ['archive'] } } },
        { name: 'legacy answer', said: 'Archive', answers: [{ question: location, answer: 'Archive' }],
            received: { answers: { location: ['archive'] } } },
    ])('delivers $name from the spoken question to the Agent', async ({ answers, name, received, said }) => {
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
        const { SessionUserActionAnswerRpcParamsV1Schema } = await import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1');
        const { normalizeStructuredQuestionPermissionAnswers } = await import('../../../../cli/src/agent/permissions/structuredQuestionAnswers');
        const { sync } = await import('@/sync/syncEngine');
        const { handleUpdate } = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
        const session = prepareSession(null);
        storage.getState().applySessions([session]);
        await sync.ensureSessionVisibleForMessageRoute(session.id, { forceRefresh: true, hydrateMessages: false });
        const toolName = 'AskUserQuestion';
        const toolInput = { questions: name === 'multiple questions' ? reportQuestions
            : name === 'text field' ? [{ id: 'location', question: location, selection: 'text', required: true, options: [] }]
            : reportQuestions.slice(0, 1) };
        let delivery: ReturnType<typeof normalizeStructuredQuestionPermissionAnswers> | undefined;
        sessionRpc.mockImplementation((method, params) => {
            if (method !== `${session.id}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`) return undefined;
            const payload = SessionUserActionAnswerRpcParamsV1Schema.parse(params);
            if (!('approved' in payload) || !payload.approved || payload.id !== 'report') return { ok: false };
            delivery = normalizeStructuredQuestionPermissionAnswers({
                toolName, toolInput, answers: payload.answers ?? {}, answerDetails: payload.answerDetails,
            });
            return delivery ? { ok: true } : { ok: false, errorCode: 'permission_response_invalid' };
        });

        await withCall(async call => {
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: environment.accountConnection.home.id, sessionId: session.id });
            const createdAt = Date.now();
            const agentState = { requests: { report: { kind: 'user_action' as const, tool: toolName, createdAt, arguments: toolInput } } };
            environment.sessionHttp.updateAgentState(session.id, agentState, 2);
            await handleUpdate({ id: 'report-question', seq: 2, createdAt,
                body: { t: 'update-session', id: session.id, pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 1, pendingRequestObservedAt: createdAt,
                    agentState: { version: 2, value: JSON.stringify(agentState) } } });
            await vi.waitFor(() => expect(call.spokenTexts()[0]).toContain(location));
            if (name === 'multiple questions') expect(call.spokenTexts()[0]).toContain(format);
            call.beginReply('read_report_question');
            call.playReply('read_report_question');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            call.endReply('read_report_question');
            for (const source of call.speaker.sources) source.onended?.();
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).not.toBe('speaking'));

            const result = await call.askFor(said, 'answerUserActionRequest', {
                sessionId: session.id, requestId: 'report', answers,
            });
            // The Session also keeps the finished answer in its own record.
            const { answers: structuredAnswersV1, ...details } = received;
            expect(delivery, JSON.stringify(result)).toEqual({ ...received, completion: { structuredAnswersV1, ...details } });
            expect(result).toMatchObject({ ok: true });
        });
    });

    it.each([true, false])('keeps an existing open question quiet (loaded before the call: %s)', async loaded => {
        const session = prepareSession({ requests });
        if (loaded) storage.getState().applySessions([session]);
        await withCall(async call => {
            const { sync } = await import('@/sync/syncEngine');
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: environment.accountConnection.home.id, sessionId: session.id });
            await sync.ensureSessionVisibleForMessageRoute(session.id, { forceRefresh: true, hydrateMessages: false });
            expect(storage.getState().sessions[session.id]?.agentState?.requests).toEqual(requests);
            await settled();
            expect(call.spokenTexts()).toEqual([]);
            expect(call.replyRequests()).toBe(0);
        });
    });

    it.each(['socket hydration', 'list snapshot'] as const)('reads a new question on the first document from %s', async source => {
        const serverId = environment.accountConnection.home.id;
        const { sync } = await import('@/sync/syncEngine');
        const delivery = sync as unknown as {
            handleUpdate(update: unknown): Promise<void>;
            fetchSessions(options: { awaitSessionListHydration: true; prioritizeSessionIds: string[] }): Promise<unknown>;
        };
        await withCall(async call => {
            const session = prepareSession(null);
            storage.getState().applyServerScopedSessionListRows(serverId, [createSessionListRenderableSessionFixture(session)], {
                source: 'ordinary', mode: 'append',
            });
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId, sessionId: session.id });
            expect(storage.getState().sessions[session.id]).toBeUndefined();
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[session.id]).toBeDefined();
            expect(call.replyRequests()).toBe(0);
            const createdAt = Date.now();
            const liveRequests = { 'open-folder': { ...requests['open-folder'], createdAt } };
            environment.sessionHttp.replaceSession(session.id, {
                ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, active: true, metadata: session.metadata }),
                seq: 2, updatedAt: createdAt, agentStateVersion: 2, agentState: JSON.stringify({ requests: liveRequests }),
            });
            if (source === 'socket hydration') setRouteAnchorSessionId(session.id, serverId);
            try {
                await delivery.handleUpdate({ id: 'list-row-question', seq: 2, createdAt,
                    body: { t: 'update-session', id: session.id, pendingPermissionRequestCount: 0,
                        pendingUserActionRequestCount: 1, pendingRequestObservedAt: createdAt,
                        agentState: { version: 2, value: JSON.stringify({ requests: liveRequests }) } } });
                if (source === 'list snapshot') {
                    expect(storage.getState().sessions[session.id]).toBeUndefined();
                    await delivery.fetchSessions({ awaitSessionListHydration: true, prioritizeSessionIds: [session.id] });
                }
                await vi.waitFor(() => expect(storage.getState().sessions[session.id]?.agentState?.requests).toEqual(liveRequests));
                await vi.waitFor(() => expect(call.spokenTexts()).toEqual([expect.stringContaining(question)]));
                await sync.ensureSessionVisibleForMessageRoute(session.id, { forceRefresh: true, hydrateMessages: false });
                await settled();
                expect(call.spokenTexts()).toEqual([expect.stringContaining(question)]);
                expect(call.replyRequests()).toBe(1);
            } finally {
                if (source === 'socket hydration') setRouteAnchorSessionId(null);
            }
        });
    });

    it.each([true, false])('only reads the first transcript result if it finished during the call (%s)', async duringCall => {
        const { sync } = await import('@/sync/syncEngine');
        const serverId = environment.accountConnection.home.id;
        const answerText = 'The blue folder is ready.';
        await withCall(async call => {
            const session = prepareSession(null);
            storage.getState().applyServerScopedSessionListRows(serverId, [createSessionListRenderableSessionFixture(session)], {
                source: 'ordinary', mode: 'append',
            });
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId, sessionId: session.id });
            expect(storage.getState().sessionMessages[session.id]?.isLoaded).not.toBe(true);
            expect(call.replyRequests()).toBe(0);
            const createdAt = duringCall ? Date.now() : 1;
            const respond = voiceRequest.getMockImplementation()!;
            const storedMessage = (seq: number, content: unknown) => ({
                id: `folder-message-${seq}`, seq, localId: null, sidechainId: null,
                content: { t: 'plain', v: { role: 'agent', content } }, createdAt, updatedAt: createdAt,
            });
            voiceRequest.mockImplementation((path, init) => path === `/v1/sessions/${session.id}/messages`
                ? Response.json({ hasMore: false, nextAfterSeq: null, messages: [
                    storedMessage(1, { type: 'acp', provider: 'claude', data: { type: 'message', message: answerText } }),
                    storedMessage(2, { type: 'event', id: 'folder-ready', data: { type: 'ready' } }),
                ] })
                : respond(path, init));

            await sync.ensureSessionVisibleForMessageRoute(session.id, { forceRefresh: true, awaitMessageHydration: true });
            expect(storage.getState().sessionMessages[session.id]).toMatchObject({
                isLoaded: true, latestReadyEventSeq: 2, latestReadyEventAt: createdAt,
            });
            const expected = duringCall ? [expect.stringContaining(answerText)] : [];
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual(expected));
            // Once the first page records the sequence, a later projection is an echo.
            const delivery = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
            await delivery.handleUpdate({ id: 'folder-ready-echo', seq: 2, createdAt, body: {
                t: 'update-session', id: session.id, latestReadyEventSeq: 2, latestReadyEventAt: createdAt,
            } });
            await settled();
            expect(call.spokenTexts()).toEqual(expected);
            expect(call.replyRequests()).toBe(duringCall ? 1 : 0);
        });
    });
});

describe('host text during a call', () => {
    it('counts a waiting request as read out only once Voice was given its words', async () => {
        const [{ voiceHooks }, { createVoiceSpokenDecisionLedger, registerActiveVoiceDecisionLedger }] = await Promise.all([
            import('@/voice/context/voiceHooks'), import('@/sync/ops/actions/voiceActionApprovalAuthority'),
        ]);
        await withCall(async call => {
            const ledger = createVoiceSpokenDecisionLedger();
            const unregister = registerActiveVoiceDecisionLedger(ledger);
            try {
                call.emit({ type: 'input_audio_buffer.speech_started', item_id: 'words' });
                call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'words' });
                call.emit({ type: 'input_audio_buffer.committed', item_id: 'words' });
                await vi.waitFor(() => expect(call.replyRequests()).toBe(1));
                call.beginReply('answer');
                call.playReply('answer');
                await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
                await voiceHooks.onAgentRequest({ serverId: environment.accountConnection.home.id, sessionId: SESSION_ID },
                    'request-1', 'permission', 'Bash', { command: 'rm -rf build' });
                await settled();
                expect(call.spokenTexts()).toEqual([]);
                expect([...ledger.snapshotPendingReadout().keys()]).toEqual([]);

                call.endReply('answer');
                for (const source of call.speaker.sources) source.onended?.();
                await vi.waitFor(() => expect(call.spokenTexts()).toEqual([expect.stringContaining('request-1')]));
                expect([...ledger.snapshotPendingReadout().keys()]).toEqual([`permission:${SESSION_ID}:request-1`]);
            } finally { unregister(); }
        });
    });

    it.each([
        ['a sound without words, which nobody answers', [{ type: 'input_audio_buffer.speech_stopped', item_id: 'noise' },
            { type: 'input_audio_buffer.committed', item_id: 'noise' },
            { type: 'conversation.item.input_audio_transcription.completed', item_id: 'noise', transcript: '' }]],
        ['speech recognition that failed in the middle', [{ type: 'conversation.item.input_audio_transcription.failed',
            item_id: 'noise', error: { code: 'voice_stt_failed' } }]],
    ])('goes on after %s', async (_name, ending) => {
        await withCall(async call => {
            const sink = getVoiceContextSinkForSession(VOICE_AGENT_GLOBAL_SESSION_ID);
            if (!sink) throw new Error('Expected the connected context channel');
            call.beginReply('hello');
            call.endReply('hello');
            call.emit({ type: 'input_audio_buffer.speech_started', item_id: 'noise' });
            await new Promise(resolve => setTimeout(resolve, 200));
            sink.sendTextMessage(VOICE_AGENT_GLOBAL_SESSION_ID, 'The Run finished.');
            await settled();
            expect(call.spokenTexts()).toEqual([]);
            for (const event of ending) {
                call.emit(event);
                await settled();
            }
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual(['The Run finished.']));
        });
    });

    it('goes on after the person mutes in the middle of a sound', async () => {
        const { voiceSessionManager } = await import('@/voice/session/voiceSession');
        await withCall(async call => {
            const sink = getVoiceContextSinkForSession(VOICE_AGENT_GLOBAL_SESSION_ID);
            if (!sink) throw new Error('Expected the connected context channel');
            call.beginReply('hello');
            call.playReply('hello');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            call.endReply('hello');
            for (const source of call.speaker.sources) source.onended?.();
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).not.toBe('speaking'));
            call.emit({ type: 'input_audio_buffer.speech_started', item_id: 'noise' });
            await new Promise(resolve => setTimeout(resolve, 200));
            sink.sendTextMessage(VOICE_AGENT_GLOBAL_SESSION_ID, 'The Run finished.');
            await settled();
            expect(call.spokenTexts()).toEqual([]);
            // No audio of a muted microphone reaches the provider, so it never reports the end of that sound.
            await voiceSessionManager.setMuted(getVoiceSessionSnapshot().sessionId!, true);
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual(['The Run finished.']));
        });
    });

    it.each([{ stops: false }, { stops: true }])('tells how an approved request ended, and goes on only while the person has not stopped the work: $stops', async ({ stops }) => {
        const [{ voiceSessionManager }, { getRegisteredVoiceVisualFeature }] = await Promise.all([
            import('@/voice/session/voiceSession'), import('@/voice/session/voiceSessionStore'),
        ]);
        await withCall(async call => {
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) throw new Error('Expected the mounted visual attempt');
            const scope = { serverId: environment.accountConnection.home.id, accountId: 'person' };
            let approve = () => {};
            const approved = new Promise<void>(resolve => { approve = resolve; });
            call.beginReply('answer');
            call.playReply('answer');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));
            await feature.waitingRequests.follow({ actionId: 'browser.automation.setValue', input: {}, subject: new AbortController().signal,
                async run({ ask }) {
                    ask('request', scope);
                    await approved;
                    return { ok: true, result: { status: 'succeeded' } };
                } });
            approve();
            await settled();
            // All words are made. Only their sound still keeps the report waiting.
            call.endReply('answer');
            await settled();
            expect(call.spokenTexts()).toEqual([]);

            if (stops) await voiceSessionManager.interrupt(getVoiceSessionSnapshot().sessionId!);
            else for (const source of call.speaker.sources) source.onended?.();
            await vi.waitFor(() => expect(call.spokenTexts()).toHaveLength(1));
            expect(call.spokenTexts()[0]).toContain('"status":"succeeded"');
            expect(call.spokenTexts()[0]!.includes('go on with what they asked for')).toBe(!stops);
        });
    });

    it('sends a report that arrives while Voice is speaking once, after the speech', async () => {
        await withCall(async call => {
            const sink = getVoiceContextSinkForSession(VOICE_AGENT_GLOBAL_SESSION_ID);
            if (!sink) throw new Error('Expected the connected context channel');
            call.beginReply('answer');
            call.playReply('answer');
            await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('speaking'));

            const before = call.replyRequests();
            sink.sendTextMessage(VOICE_AGENT_GLOBAL_SESSION_ID, 'The first Run finished.');
            sink.sendTextMessage(VOICE_AGENT_GLOBAL_SESSION_ID, 'The second Run finished.');
            await settled();
            expect(call.spokenTexts()).toEqual([]);
            // The words are all made, but the speaker is still playing them.
            call.endReply('answer');
            await settled();
            expect(call.replyRequests()).toBe(before);

            for (const source of call.speaker.sources) source.onended?.();
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual(['The first Run finished.']));
            expect(call.replyRequests()).toBe(before + 1);

            // The person takes the next turn before the second report could be said.
            call.beginReply('first_report');
            call.emit({ type: 'input_audio_buffer.speech_started', item_id: 'words' });
            call.endReply('first_report');
            await settled();
            expect(call.spokenTexts()).toEqual(['The first Run finished.']);
            call.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'words' });
            call.emit({ type: 'input_audio_buffer.committed', item_id: 'words' });
            await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 2));
            await settled();
            expect(call.spokenTexts()).toEqual(['The first Run finished.']);
            call.beginReply('answer_two');
            call.endReply('answer_two');
            await vi.waitFor(() => expect(call.spokenTexts()).toEqual(['The first Run finished.', 'The second Run finished.']));
            expect(call.replyRequests()).toBe(before + 3);
        });
    });
});

it.each(['new', 'forget'] as const)('replays the older Hosted conversation after reopening until %s', async (override) => {
    const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
    const { getVoiceSessionPresentedAttemptId, resetVoiceSessionRuntimeStateForTests } = await import('@/voice/session/voiceSessionStore');
    const { buildVoiceTranscriptHistorySessionMetadata } = await import('@/voice/persistence/voiceTranscriptHistorySession');
    const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
    const { home } = environment.accountConnection;
    const older = { serverId: home.id, sessionId: 'older-hosted-history' };
    const defaultWords = 'Default call about the timetable';
    const olderWords = 'Older call about the orchard';
    const context = { navigate() {} };
    const end = () => executeVoiceConversationAction('ui.voice_global.end',
        { expectedAttempt: getVoiceSessionPresentedAttemptId() }, context);
    const waitForWords = (sessionId: string, text: string) => vi.waitFor(() => {
        expect(readStoredSessionMessages(storage.getState(), sessionId)).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'user-text', text }),
        ]));
    });

    const homeFetch = globalThis.fetch;
    const homeLocalStorage = globalThis.localStorage;
    const reopen = async () => {
        await resetVoiceSessionRuntimeStateForTests();
        vi.stubGlobal('fetch', homeFetch);
        vi.stubGlobal('localStorage', homeLocalStorage);
        storage.setState(state => ({
            sessions: Object.fromEntries(Object.entries(state.sessions).filter(([id]) => id !== older.sessionId)),
            sessionMessages: {},
        }));
        expect(readStoredSessionMessages(storage.getState(), older.sessionId) ?? []).toEqual([]);
        return openHostedVoiceCall(environment);
    };
    const call = await openHostedVoiceCall(environment);
    try {
        primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true, happierVoice: { enabled: true } } } }),
        } });
        const metadata = { path: '', host: '', ...buildVoiceTranscriptHistorySessionMetadata() };
        environment.sessionHttp.replaceSession(older.sessionId, createPlainSessionCurrentProjectionRecordFixture({
            id: older.sessionId, metadata, metadataVersion: 1, active: false, updatedAt: 1,
        }));
        storage.getState().applySessions([createSessionFixture({
            id: older.sessionId, serverId: home.id, encryptionMode: 'plain', metadata, metadataVersion: 1,
            active: false, updatedAt: 1,
        })]);
        environment.allowedTranscriptMessageUrls.add(environment.transcriptMessageUrl(older.sessionId));
        call.personSays(defaultWords);
        await waitForWords(environment.historySessionId, defaultWords);
        await act(async () => {
            expect(await end()).toMatchObject({ status: 'completed' });
            expect(await executeVoiceConversationAction('ui.voice_global.continue_conversation',
                { expectedAttempt: null, conversationSessionAddress: older }, context)).toMatchObject({ status: 'completed' });
        });
        call.personSays(olderWords);
        await waitForWords(older.sessionId, olderWords);
        await act(async () => { expect(await end()).toMatchObject({ status: 'completed' }); });
    } finally { await call.close(); }

    const reopened = await reopen();
    const newWords = 'New call about the bridge';
    try {
        expect(reopened.spokenTexts()).toContain(olderWords);
        expect(reopened.spokenTexts()).not.toContain(defaultWords);
        await act(async () => { expect(await end()).toMatchObject({ status: 'completed' }); });
        if (override === 'forget') {
            const { invalidatePersistentVoiceTranscript } = await import('@/voice/persistence/invalidatePersistentVoiceTranscript');
            await invalidatePersistentVoiceTranscript(storage.getState().settingsScope);
        } else {
            const beforeNew = reopened.sent().length;
            await act(async () => {
                expect(await executeVoiceConversationAction('ui.voice_global.new_conversation',
                    { expectedAttempt: null, target: { kind: 'default' } }, context)).toMatchObject({ status: 'completed' });
            });
            expect(reopened.sent().slice(beforeNew).some(event => event.type === 'conversation.item.create'
                && event.item?.role === 'user')).toBe(false);
            reopened.personSays(newWords);
            await waitForWords(environment.historySessionId, newWords);
            await act(async () => { expect(await end()).toMatchObject({ status: 'completed' }); });
        }
    } finally { await reopened.close(); }

    const afterOverride = await reopen();
    try {
        expect(afterOverride.spokenTexts()).toEqual(override === 'forget' ? [] : [newWords]);
    } finally { await afterOverride.close(); }
});

it('starts again in the hidden conversation and keeps its working target', async () => {
    const call = await openHostedVoiceCall(environment);
    try {
        const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
        const { getVoiceSessionPresentedAttemptId, getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
        const { writeVoiceConversationScopeMetadata } = await import('@/voice/persistence/voiceConversationScopeMetadata');
        const serverId = environment.accountConnection.home.id;
        const target = { serverId, sessionId: 'continued-target' };
        const carrier = { serverId, sessionId: 'hidden-continuation' };
        const targetMetadata = { path: '/notes', host: 'test', name: 'Notes' };
        const carrierMetadata = writeVoiceConversationScopeMetadata({ path: '/notes', host: 'test',
            ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }),
        }, { kind: 'session_root', sessionRootId: target.sessionId });
        for (const [address, metadata] of [[target, targetMetadata], [carrier, carrierMetadata]] as const) {
            environment.sessionHttp.replaceSession(address.sessionId, createPlainSessionCurrentProjectionRecordFixture({
                id: address.sessionId, metadata, metadataVersion: 1, active: true,
            }));
            storage.getState().applySessions([createSessionFixture({ id: address.sessionId, serverId,
                encryptionMode: 'plain', metadata, metadataVersion: 1, active: true })]);
        }
        environment.allowedTranscriptMessageUrls.add(environment.transcriptMessageUrl(carrier.sessionId));
        const features = createRootLayoutFeaturesResponse({ features: { voice: { enabled: true, happierVoice: { enabled: true } } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const { isRuntimeFeatureEnabled } = await import('@/sync/domains/features/featureDecisionInputs');
        expect(await isRuntimeFeatureEnabled({ featureId: 'voice' })).toBe(true);
        const context = { navigate() {} };
        const end = () => executeVoiceConversationAction('ui.voice_global.end',
            { expectedAttempt: getVoiceSessionPresentedAttemptId() }, context);
        await act(async () => {
            expect(await end()).toMatchObject({ status: 'completed' });
            const continued = await executeVoiceConversationAction('ui.voice_global.continue_conversation',
                { expectedAttempt: null, conversationSessionAddress: carrier }, context);
            expect(continued, continued.status === 'unavailable' ? continued.code : '').toMatchObject({ status: 'completed' });
        });
        expect(getVoiceSessionPresentedBinding()).toMatchObject({ conversationSessionAddress: carrier, targetSessionAddress: target });
        await act(async () => {
            expect(await end()).toMatchObject({ status: 'completed' });
            expect(await executeVoiceConversationAction('ui.voice_global.start',
                { expectedAttempt: null, target: { kind: 'default' } }, context)).toMatchObject({ status: 'completed' });
        });
        expect(getVoiceSessionPresentedBinding()).toMatchObject({ conversationSessionAddress: carrier, targetSessionAddress: target });
    } finally { await call.close(); }
});
