import 'fake-indexeddb/auto';
import type {
    BrowserRecordingCapabilities} from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import type {
    BrowserRecordingSessionV1,
} from '@happier-dev/protocol/browser/recording/v1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import * as React from 'react';
import { Pressable, Text, View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import type { BrowserRecordingStartControlRequest } from '@/components/browser/recording';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installOwnMachineApprovalReplayBoundary } from '@/dev/testkit/harness/approvalInbox';
import { resetMmkvStoresForTests } from '@/dev/reactNativeMmkvStub';
import { t } from '@/text';
import type { SimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/types';
import { resolveLiveStreamViewerCapabilities } from '@/sync/domains/machines/peer/mediation/stream/capabilities';
import {
    createSimulatorRelayStreamState,
    mapSimulatorRelayEnvelopeToIngestionEvent,
    reduceSimulatorRelayStreamState,
    toSimulatorPreviewStreamState,
} from '@/sync/domains/devices/simulator/relay/streamState';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const daemonMock = vi.hoisted(() => ({
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
    listForView: vi.fn(),
    status: vi.fn(),
}));
const nativeCaptureDisposers: Array<() => void> = [];
const modalSpies = vi.hoisted(() => ({ alert: vi.fn() }));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true, renderCustomModals: true, spies: { alert: modalSpies.alert } }).module;
});

// The daemon answers through the Home's Action route; recording has no Machine RPC of its own.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(async ({ method }) => { throw new Error(`Unexpected Machine RPC: ${method}`); });
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const initialStorage = storage.getState();
let homeId: string;

const recordingCapabilities = {
    enabled: true,
    attachmentsEnabled: true,
    available: true,
    supportedCaptureKinds: ['nativeViewCapture'],
    supportedMimeTypes: ['image/png'],
    supportedAdapterKinds: ['externalUrl'],
    maxFps: 12,
    audioSupported: false,
    cursorOverlaySupported: true,
    actionTimelineChaptersSupported: true,
    supportedRetentionClasses: ['preSend', 'attached'],
    disabledReasons: [],
    policyDeniedReasons: [],
} satisfies BrowserRecordingCapabilities;

const streamRecordingCapabilities = {
    ...recordingCapabilities,
    supportedCaptureKinds: ['streamFrameCapture'],
    supportedMimeTypes: ['video/webm'],
    supportedAdapterKinds: ['localPreview'],
} satisfies BrowserRecordingCapabilities;

const nativeRecordingRequest = {
    browserSessionId: 'browser_session_1', viewId: 'view_1', profileId: 'profile_1',
    target: { kind: 'externalUrl', targetId: 'external_1', url: 'https://example.com/' },
    targetKind: 'externalUrl', adapterKind: 'externalUrl', renderEngineKind: 'desktopWebView',
    captureKind: 'nativeViewCapture', fidelity: 'nativeCallback', navigationGeneration: 2,
    mimeType: 'image/png', retentionClass: 'preSend', policyState: 'allowed',
} satisfies BrowserRecordingStartControlRequest;

function recording(overrides: Partial<BrowserRecordingSessionV1> = {}): BrowserRecordingSessionV1 {
    return {
        v: 1,
        recordingId: 'recording_1',
        browserSessionId: 'browser_session_1',
        viewId: 'view_1',
        profileId: 'profile_1',
        targetKind: 'externalUrl',
        adapterKind: 'externalUrl',
        renderEngineKind: 'desktopWebView',
        captureKind: 'nativeViewCapture',
        fidelity: 'nativeCallback',
        startedAtMs: 10_000,
        status: 'recording',
        navigationGenerationStart: 2,
        durationMs: 0,
        byteSize: 0,
        frameCount: 0,
        fps: 12,
        mimeType: 'image/png',
        retentionClass: 'preSend',
        redactionLevel: 'metadataOnly',
        policyState: 'allowed',
        actionChapters: [],
        relatedReferences: [],
        ...overrides,
    };
}

function simulatorRecording(): BrowserRecordingSessionV1 {
    return recording({
        browserSessionId: 'session_1', viewId: 'source_1', targetKind: 'simulatorPreview', adapterKind: 'simulatorPreview',
        renderEngineKind: 'streamedSurface', captureKind: 'streamFrameCapture', fidelity: 'streamFrame', mimeType: 'video/mp4',
    });
}

function failedSimulatorRecording(active: BrowserRecordingSessionV1): BrowserRecordingSessionV1 {
    return { ...active, status: 'failed', outcomeReason: 'media_persistence_failed', stoppedAtMs: 12_000 };
}

function simulatorViewModel(): SimulatorPreviewViewModel {
    return {
        kind: 'selected', viewerId: 'viewer_1', selectedSimulatorId: 'sim_1',
        devices: [{ simulatorId: 'sim_1', label: 'Pixel 9', platformLabel: 'Android', selected: true, state: 'running',
            canBoot: false, availability: { state: 'available' } }],
        resource: { v: 1, simulatorId: 'sim_1', platform: 'android', deviceId: 'emulator-5554', displayName: 'Pixel 9',
            capture: { status: 'available', sourceId: 'source_1', supportedCodecs: ['image.mjpeg'], inputMode: 'exclusive' } },
        stream: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 },
        codec: { selected: 'image.mjpeg' }, lease: { state: 'available' }, activeLease: null,
        controls: { canWatch: true, canControl: false, canRequestKeyframe: false, canSetQuality: false, canSetFps: false,
            canSetScale: false, supportedInputKinds: [], hardwareButtons: ['home'], deviceOperations: ['hardware', 'power_off'] },
        sidebands: {}, diagnostics: [], availability: { state: 'available' },
    };
}

async function registerNativeCaptureHandler(machineId = 'machine_1'): Promise<void> {
    const { registerDesktopBrowserRecordingReverseCaptureHandler } = await import(
        '@/sync/domains/browser/recording/reverseCaptureAvailability'
    );
    nativeCaptureDisposers.push(registerDesktopBrowserRecordingReverseCaptureHandler(machineId));
}

async function renderRecordingScreen(element: React.ReactElement) {
    const screen = await renderScreen(element);
    await waitForHomeGovernance(() => expect(screen.findByTestId('start-recording')?.props.disabled).toBe(false));
    return screen;
}

describe('session browser recording runtime', () => {
    beforeEach(async () => {
        await homes.reset();
        resetMmkvStoresForTests();
        storage.setState(initialStorage, true);
        await loadSyncSingletonForTests();
        homeId = await homes.addHome({ name: 'Recording Home', serverUrl: 'https://recording.test',
            serverIdentityId: 'srv_recording', accountId: 'owner', currentAccount: true });
        await installOwnMachineApprovalReplayBoundary({ harness: homes, serverId: homeId,
            accountId: 'owner', machineId: 'machine_1' });
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [] });
        for (const operation of ['start', 'stop', 'cancel', 'listForView', 'status'] as const) {
            const actionId = `browser.recording.${operation}` as const;
            homes.answer(homeId, `/v1/actions/${actionId}`, { select: async (body, request) => {
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
                expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine_1' });
                const input = getActionSpec(actionId).inputSchema.parse(envelope.input);
                const response = await daemonMock[operation]({ machineId: 'machine_1', serverId: 'srv_recording',
                    signal: request.signal,
                    ...(operation === 'start' ? { input } : input as Record<string, unknown>) });
                return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
                    requestId: envelope.requestId, execution: response?.ok ? { ok: true, result: response.result }
                        : response?.errorCode ? response : { ok: false, errorCode: 'rpc_unavailable', error: 'rpc_unavailable' } }) };
            } });
        }
    });

    it('discards a running phone recording from the viewer menu', async () => {
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const active = recording({
            browserSessionId: 'session_1', viewId: 'source_1', targetKind: 'simulatorPreview', adapterKind: 'simulatorPreview',
            renderEngineKind: 'streamedSurface', captureKind: 'streamFrameCapture', fidelity: 'streamFrame', mimeType: 'video/mp4',
        });
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [active] });
        const canceled = { ...active, status: 'canceled' as const, outcomeReason: 'user_canceled' as const, stoppedAtMs: 12_000 };
        daemonMock.cancel.mockResolvedValue({ ok: true, result: { status: 'canceled', recording: canceled } });
        const viewModel = simulatorViewModel();
        const screen = await renderScreen(<SessionSimulatorPreviewPane sessionId="session_1" serverId="srv_recording"
            machineId="machine_1" viewModel={viewModel} actions={{}} testID="phone" />);
        const menu = () => screen.findAll(node => node.type === DropdownMenu)[0]!;
        const discard = () => menu().props.items.find((item: { id: string }) => item.id === 'discard-recording');
        await waitForHomeGovernance(() => expect(screen.findByTestId('phone-preview-toolbar-recording-status-recording')).toBeTruthy());
        expect(discard()).toMatchObject({ destructive: true });
        await act(async () => { menu().props.onSelect('discard-recording'); });
        await waitForHomeGovernance(() => expect(daemonMock.cancel).toHaveBeenCalledWith(
            expect.objectContaining({ recordingId: active.recordingId, reason: 'user_canceled' })));
        await waitForHomeGovernance(() => expect(screen.findByTestId('phone-preview-toolbar-recording-status-recording')).toBeNull());
        expect(discard()).toBeUndefined();
        expect(daemonMock.stop).not.toHaveBeenCalled();
        expect(modalSpies.alert).not.toHaveBeenCalled();
    });

    it('keeps two playing Simulator viewers in sync with recording actions', async () => {
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const sourceId = 'simulator:android:emulator-5554:screen';
        const features = createRootLayoutFeaturesResponse({
            features: { browser: { enabled: true, recording: { enabled: true, attachments: { enabled: true } } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_recording' }, browser: { recording: {
                ...streamRecordingCapabilities, supportedMimeTypes: ['video/mp4'], supportedAdapterKinds: ['simulatorPreview'],
            } } },
        });
        homes.answer(homeId, '/v1/features', { body: features });
        homes.answer(homeId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId: 'srv_recording', snapshot: { status: 'ready', features } });
        const active = recording({
            browserSessionId: 'session_1', viewId: sourceId, targetKind: 'simulatorPreview', adapterKind: 'simulatorPreview',
            renderEngineKind: 'streamedSurface', captureKind: 'streamFrameCapture', fidelity: 'streamFrame', mimeType: 'video/mp4',
        });
        let listed: BrowserRecordingSessionV1[] = [];
        daemonMock.listForView.mockImplementation(async () => ({ ok: true, result: listed }));
        daemonMock.stop.mockImplementation(async () => {
            const saved: BrowserRecordingSessionV1 = { ...active, status: 'finalized', outcomeReason: 'user_stopped', stoppedAtMs: 12_000,
                mediaRef: { refKind: 'sessionMedia', mediaId: 'media_1', mediaKind: 'video', mimeType: 'video/mp4', sizeBytes: 2048 } };
            listed = [saved];
            return { ok: true, result: { status: 'finalized', recording: saved } };
        });
        const agentRecording = { ...active, recordingId: 'agent_recording' };
        daemonMock.cancel.mockImplementation(async () => {
            const discarded: BrowserRecordingSessionV1 = { ...agentRecording, status: 'canceled', outcomeReason: 'user_canceled', stoppedAtMs: 15_000 };
            listed = [discarded];
            return { ok: true, result: { status: 'canceled', recording: discarded } };
        });
        const baseViewModel = simulatorViewModel();
        if (baseViewModel.resource?.capture.status !== 'available') throw new Error('Expected an available Simulator');
        const viewModel = { ...baseViewModel, resource: {
            ...baseViewModel.resource, capture: { ...baseViewModel.resource.capture, sourceId },
        } };
        const entered = createDeferred<AbortSignal>();
        const started = createDeferred<{ ok: true; result: { status: 'started'; recording: BrowserRecordingSessionV1 } }>();
        daemonMock.start.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
            entered.resolve(signal);
            return started.promise;
        });
        const streamId = 'simulator_stream';
        const frame = {
            v: 1, streamId, sequence: 1, timestampMs: 1_000, payloadKind: 'image_keyframe',
            payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3,
        } as const;
        let state = reduceSimulatorRelayStreamState(createSimulatorRelayStreamState(streamId), {
            type: 'open', sourceCodecs: ['image.mjpeg'],
            capabilities: resolveLiveStreamViewerCapabilities({
                platform: 'web', renderers: { mjpeg: true, webcodecs: false, mse: false, wasm: false, nativeVideo: false },
            }),
        });
        state = reduceSimulatorRelayStreamState(state, { type: 'frame', frame });
        const viewers = () => {
            const { lastFrameUrl: _lastFrameUrl, ...stream } = toSimulatorPreviewStreamState(state);
            return <>{['first', 'second'].map(viewerId => <SessionSimulatorPreviewPane
                key={viewerId} testID={viewerId} sessionId="session_1" serverId="srv_recording" machineId="machine_1"
                viewModel={{ ...viewModel, viewerId, stream }} actions={{}} />)}</>;
        };
        const screen = await renderScreen(viewers());
        const running = (viewerId: string) => screen.findByTestId(`${viewerId}-preview-toolbar-recording-status-recording`);
        await waitForHomeGovernance(() => expect(daemonMock.listForView.mock.calls.length).toBeGreaterThanOrEqual(2));
        expect(running('second')).toBeNull();

        let sequence = frame.sequence;
        async function deliverMetadata(message: Readonly<{ v: number; kind: string }>) {
            const payload = Buffer.from(JSON.stringify(message));
            const event = mapSimulatorRelayEnvelopeToIngestionEvent({
                streamId, sourceMachineId: 'machine_1', targetMachineId: 'viewer_machine',
                envelope: { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'viewer_machine',
                    message: { kind: 'frame', frame: { ...frame, sequence: ++sequence, payloadKind: 'metadata',
                        payloadBase64: payload.toString('base64'), payloadSizeBytes: payload.length } } },
            });
            if (event) state = reduceSimulatorRelayStreamState(state, event);
            await screen.update(viewers());
        }

        // An unknown metadata frame keeps the playing viewer open.
        await deliverMetadata({ v: 1, kind: 'futureMetadata' });
        expect(toSimulatorPreviewStreamState(state).phase).toBe('playing');
        await waitForHomeGovernance(() => expect(
            screen.findByTestId('first-preview-toolbar-recording-start'),
        ).not.toBeNull());
        await screen.pressByTestIdAsync('first-preview-toolbar-recording-start');
        await waitForHomeGovernance(() => expect(daemonMock.start).toHaveBeenCalledOnce());
        listed = [active];
        await deliverMetadata({ v: 1, kind: 'recordingChanged' });
        await waitForHomeGovernance(() => expect(running('second')).not.toBeNull());

        expect((await entered.promise).aborted).toBe(false);
        await act(async () => { started.resolve({ ok: true, result: { status: 'started', recording: active } }); });
        await waitForHomeGovernance(() => expect(running('first')).not.toBeNull());

        await screen.pressByTestIdAsync('first-preview-toolbar-recording-stop');
        await waitForHomeGovernance(() => expect(daemonMock.stop).toHaveBeenCalledOnce());
        await deliverMetadata({ v: 1, kind: 'recordingChanged' });
        await waitForHomeGovernance(() => expect(running('second')).toBeNull());

        listed = [agentRecording];
        await deliverMetadata({ v: 1, kind: 'recordingChanged' });
        await waitForHomeGovernance(() => expect(running('second')).not.toBeNull());
        const menu = screen.findAll(node => node.type === DropdownMenu)[0]!;
        await act(async () => { menu.props.onSelect('discard-recording'); });
        await waitForHomeGovernance(() => expect(daemonMock.cancel).toHaveBeenCalledOnce());
        await deliverMetadata({ v: 1, kind: 'recordingChanged' });
        await waitForHomeGovernance(() => expect(running('second')).toBeNull());
        expect(toSimulatorPreviewStreamState(state).phase).toBe('playing');
    });

    it.each(['recordingChanged', 'stream reopen'] as const)(
        'reports a previously active Simulator recording only in its own Session after %s',
        async (refresh) => {
            const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
            const active = simulatorRecording();
            const other = { ...active, browserSessionId: 'session_2', recordingId: 'recording_2' };
            const otherHistory = failedSimulatorRecording({ ...other, recordingId: 'earlier_recording' });
            let ownRecording = active;
            daemonMock.listForView.mockImplementation(async ({ browserSessionId }: { browserSessionId: string }) => ({
                ok: true, result: browserSessionId === active.browserSessionId ? [ownRecording] : [otherHistory, other],
            }));
            const viewModel = simulatorViewModel();
            const viewers = (stream = viewModel.stream) => <>
                <SessionSimulatorPreviewPane sessionId={active.browserSessionId} serverId="srv_recording" machineId="machine_1"
                    viewModel={{ ...viewModel, stream }} actions={{}} testID="own" />
                <SessionSimulatorPreviewPane sessionId={other.browserSessionId} serverId="srv_recording" machineId="machine_1"
                    viewModel={{ ...viewModel, stream }} actions={{}} testID="other" />
            </>;
            const screen = await renderScreen(viewers());
            const running = (viewer: string) => screen.findByTestId(`${viewer}-preview-toolbar-recording-status-recording`);
            await waitForHomeGovernance(() => {
                expect(running('own')).not.toBeNull();
                expect(running('other')).not.toBeNull();
            });

            expect(modalSpies.alert).not.toHaveBeenCalled();
            if (refresh === 'stream reopen') {
                await screen.update(viewers({ ...viewModel.stream, phase: 'idle' }));
            }
            ownRecording = failedSimulatorRecording(active);
            await screen.update(viewers(refresh === 'recordingChanged'
                ? { ...viewModel.stream, recordingChangeSequence: 2 }
                : viewModel.stream));
            await waitForHomeGovernance(() => expect(running('own')).toBeNull());
            expect(running('other')).not.toBeNull();
            await waitForHomeGovernance(() => expect(modalSpies.alert).toHaveBeenCalledOnce());
            expect(modalSpies.alert).toHaveBeenCalledWith(
                t('browserRecording.failure.notSavedTitle'), expect.any(String), expect.any(Array),
            );

            await screen.update(viewers({ ...viewModel.stream, recordingChangeSequence: 3 }));
            expect(modalSpies.alert).toHaveBeenCalledOnce();
        },
    );

    it.each(['recordingChanged', 'stream reopen'] as const)('presents the standalone Simulator recording failure after %s', async (refresh) => {
        const { BrowserShell } = await import('@/components/browser/BrowserShell');
        const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
        const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control/reducer');
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        const viewModel = simulatorViewModel();
        const active = simulatorRecording();
        const session = applyBrowserControlEvent(createBrowserControlState(), {
            eventId: 'session', kind: 'sessionCreated', browserSessionId: active.browserSessionId, profileId: active.profileId, occurredAt: 1,
        });
        const state = applyBrowserControlEvent(session, {
            eventId: 'view', kind: 'viewOpened', browserSessionId: active.browserSessionId, viewId: active.viewId,
            occurredAt: 2, platform: 'web',
            target: { kind: 'simulatorPreview', targetId: 'sim_1', deviceId: 'emulator-5554', sourceId: active.viewId },
            adapterKind: 'simulatorPreview', engineKind: 'streamedSurface',
            adapterCapabilities: buildBrowserAdapterCapabilities({
                adapterKind: 'simulatorPreview', supportedTargetKinds: ['simulatorPreview'],
                supportedRenderEngines: ['streamedSurface'],
            }),
        });
        function Standalone({ phase, sequence }: { phase?: 'idle'; sequence?: number }) {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true, sessionId: 'session_1', serverId: 'srv_recording', machineId: 'machine_1',
            });
            return <BrowserShell state={state} browserSessionId={active.browserSessionId} viewId={active.viewId}
                platform="web" onCommand={() => {}} browserRecording={runtime?.browserShellRecording}
                simulatorPreviewRuntime={{ viewModel: {
                    ...viewModel, stream: { ...viewModel.stream, phase: phase ?? viewModel.stream.phase, recordingChangeSequence: sequence },
                } }}
                testID="standalone" />;
        }
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [active] });
        const screen = await renderScreen(<Standalone />);
        const running = () => screen.findByTestId('standalone-recording-status-recording');
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('standalone-view-simulator-preview')).not.toBeNull();
            expect(running()).not.toBeNull();
        });

        if (refresh === 'stream reopen') {
            await screen.update(<Standalone phase="idle" />);
        }
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [failedSimulatorRecording(active)] });
        await screen.update(<Standalone sequence={refresh === 'recordingChanged' ? 2 : undefined} />);
        await waitForHomeGovernance(() => {
            expect(running()).toBeNull();
            expect(modalSpies.alert).toHaveBeenCalledOnce();
        });
    });

    it.each(['reload', 'Stop'] as const)('preserves the Simulator Stop answer when %s reports first', async (first) => {
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const active = simulatorRecording();
        const failed = failedSimulatorRecording(active);
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [active] });
        const stop = createDeferred<{
            ok: true;
            result: {
                status: 'failed';
                recording: BrowserRecordingSessionV1;
                reason: 'media_persistence_failed';
                saveFailure: 'transcript_attach_failed';
            };
        }>();
        daemonMock.stop.mockImplementation(() => stop.promise);
        const viewModel = simulatorViewModel();
        const viewers = (recordingChangeSequence?: number) => <>{['stopping', 'watching'].map(viewer => (
            <SessionSimulatorPreviewPane key={viewer} sessionId={active.browserSessionId}
                serverId="srv_recording" machineId="machine_1" viewModel={{
                    ...viewModel, stream: { ...viewModel.stream, recordingChangeSequence },
                }} actions={{}} testID={viewer} />
        ))}</>;
        const screen = await renderScreen(viewers());
        const running = (viewer: string) => screen.findByTestId(`${viewer}-preview-toolbar-recording-status-recording`);
        await waitForHomeGovernance(() => {
            expect(running('stopping')).not.toBeNull();
            expect(running('watching')).not.toBeNull();
        });

        await screen.pressByTestIdAsync('stopping-preview-toolbar-recording-stop');
        await waitForHomeGovernance(() => expect(daemonMock.stop).toHaveBeenCalledOnce());
        const finishStop = () => act(async () => stop.resolve({
            ok: true, result: { status: 'failed', recording: failed, reason: 'media_persistence_failed', saveFailure: 'transcript_attach_failed' },
        }));
        if (first === 'Stop') {
            await finishStop();
            await waitForHomeGovernance(() => {
                expect(running('stopping')).toBeNull();
                expect(running('watching')).not.toBeNull();
                expect(modalSpies.alert).toHaveBeenCalledOnce();
            });
        }

        daemonMock.listForView.mockResolvedValue({ ok: true, result: [failed] });
        await screen.update(viewers(2));
        await waitForHomeGovernance(() => {
            expect(running('stopping')).toBeNull();
            expect(running('watching')).toBeNull();
        });
        if (first === 'reload') {
            expect(modalSpies.alert).toHaveBeenCalledOnce();
            await finishStop();
        }
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [failed, { ...active, recordingId: 'next_recording' }] });
        await screen.update(viewers(3));
        await waitForHomeGovernance(() => {
            expect(running('stopping')).not.toBeNull();
            expect(running('watching')).not.toBeNull();
            expect(modalSpies.alert).toHaveBeenCalledTimes(2);
        });
        expect(modalSpies.alert).toHaveBeenCalledWith(
            t('browserRecording.failure.notSavedTitle'), t('browserRecording.failure.notSavedBody'), expect.any(Array),
        );
        expect(modalSpies.alert).toHaveBeenCalledWith(
            t('browserRecording.failure.notInConversationTitle'), t('browserRecording.failure.notSavedInFiles'), expect.any(Array),
        );
    });

    it.each(['Action failure', 'transport rejection'] as const)(
        'reports an observed Simulator save failure once when Stop ends with %s',
        async (failure) => {
            const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
            const active = simulatorRecording();
            const stop = createDeferred<{ ok: false; errorCode: 'rpc_unavailable'; error: 'rpc_unavailable' }>();
            daemonMock.listForView.mockResolvedValue({ ok: true, result: [active] });
            daemonMock.stop.mockImplementation(() => stop.promise);
            const viewModel = simulatorViewModel();
            const viewer = (recordingChangeSequence?: number) => (
                <SessionSimulatorPreviewPane sessionId={active.browserSessionId} serverId="srv_recording"
                    machineId="machine_1" viewModel={{
                        ...viewModel, stream: { ...viewModel.stream, recordingChangeSequence },
                    }} actions={{}} testID="phone" />
            );
            const screen = await renderScreen(viewer());
            const running = () => screen.findByTestId('phone-preview-toolbar-recording-status-recording');
            await waitForHomeGovernance(() => expect(running()).not.toBeNull());
            await screen.pressByTestIdAsync('phone-preview-toolbar-recording-stop');
            await waitForHomeGovernance(() => expect(daemonMock.stop).toHaveBeenCalledOnce());

            daemonMock.listForView.mockResolvedValue({ ok: true, result: [failedSimulatorRecording(active)] });
            await screen.update(viewer(2));
            await waitForHomeGovernance(() => expect(running()).toBeNull());
            expect(modalSpies.alert).not.toHaveBeenCalled();

            await act(async () => {
                if (failure === 'Action failure') {
                    stop.resolve({ ok: false, errorCode: 'rpc_unavailable', error: 'rpc_unavailable' });
                } else {
                    stop.reject(new Error('Connection interrupted'));
                }
            });
            await waitForHomeGovernance(() => expect(modalSpies.alert).toHaveBeenCalledWith(
                t('browserRecording.failure.notSavedTitle'), t('browserRecording.failure.notSavedBody'), expect.any(Array),
            ));
            await screen.update(viewer(3));
            expect(modalSpies.alert).toHaveBeenCalledOnce();
        },
    );

    it.each(['Action failure', 'transport rejection'] as const)(
        'reports a second Simulator Stop after an initial %s',
        async (firstFailure) => {
            const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
            const active = simulatorRecording();
            const rpcUnavailable = { ok: false, errorCode: 'rpc_unavailable', error: 'rpc_unavailable' } as const;
            daemonMock.listForView.mockResolvedValue({ ok: true, result: [active] });
            if (firstFailure === 'Action failure') {
                daemonMock.stop.mockResolvedValueOnce(rpcUnavailable).mockResolvedValueOnce({
                    ok: true,
                    result: {
                        status: 'failed', recording: failedSimulatorRecording(active), reason: 'media_persistence_failed',
                        saveFailure: 'transcript_attach_failed',
                    },
                });
            } else {
                daemonMock.stop.mockRejectedValueOnce(new Error('Connection interrupted')).mockResolvedValueOnce(rpcUnavailable);
            }
            const screen = await renderScreen(<SessionSimulatorPreviewPane sessionId={active.browserSessionId}
                serverId="srv_recording" machineId="machine_1" viewModel={simulatorViewModel()} actions={{}} testID="phone" />);
            const running = () => screen.findByTestId('phone-preview-toolbar-recording-status-recording');
            await waitForHomeGovernance(() => expect(running()).not.toBeNull());

            await screen.pressByTestIdAsync('phone-preview-toolbar-recording-stop');
            await waitForHomeGovernance(() => expect(modalSpies.alert).toHaveBeenCalledOnce());
            expect(modalSpies.alert.mock.calls[0]?.[0]).toBe(t('browserRecording.failure.stopTitle'));
            expect(running()).not.toBeNull();

            await screen.pressByTestIdAsync('phone-preview-toolbar-recording-stop');
            await waitForHomeGovernance(() => expect(modalSpies.alert).toHaveBeenCalledTimes(2));
            if (firstFailure === 'Action failure') {
                expect(modalSpies.alert.mock.calls[1]?.slice(0, 2)).toEqual([
                    t('browserRecording.failure.notInConversationTitle'), t('browserRecording.failure.notSavedInFiles'),
                ]);
                expect(running()).toBeNull();
            } else {
                expect(modalSpies.alert.mock.calls[1]?.[0]).toBe(t('browserRecording.failure.stopTitle'));
                expect(running()).not.toBeNull();
            }
        },
    );

    it('clears the active Simulator capsule when Session Stop saves its clip', async () => {
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        const active = recording({
            browserSessionId: 'session_1', targetKind: 'simulatorPreview', adapterKind: 'simulatorPreview',
            renderEngineKind: 'streamedSurface', captureKind: 'streamFrameCapture', fidelity: 'streamFrame', mimeType: 'video/mp4',
        });
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [active] });
        daemonMock.status.mockResolvedValue({
            ok: true, result: { ...active, status: 'finalized', outcomeReason: 'session_closed', stoppedAtMs: 12_000,
                mediaRef: { refKind: 'sessionMedia', mediaId: 'media_1', mediaKind: 'video', mimeType: 'video/mp4', sizeBytes: 2048 } },
        });
        const hook = await renderHook(({ stopped }: { stopped: boolean }) => {
            const options = {
                enabled: true, sessionId: 'session_1', machineId: 'machine_1', serverId: 'srv_recording',
                recordingCapabilities, simulatorSessionStopped: stopped,
            };
            const runtime = useSessionBrowserRecordingRuntime(options);
            const attach = runtime?.browserShellRecording.onViewAttached;
            React.useEffect(() => attach?.({ browserSessionId: 'session_1', viewId: 'view_1' }), [attach]);
            return runtime;
        }, { initialProps: { stopped: false } });
        await waitForHomeGovernance(() => expect(hook.getCurrent()?.state.activeRecordingIdByViewId.view_1).toBe(active.recordingId));
        expect(modalSpies.alert).not.toHaveBeenCalled();
        await hook.rerender({ stopped: true });
        await waitForHomeGovernance(() => expect(hook.getCurrent()?.state.sessionsById[active.recordingId]?.status).toBe('finalized'));
        expect(hook.getCurrent()?.state.activeRecordingIdByViewId.view_1).toBeUndefined();
        expect(modalSpies.alert).not.toHaveBeenCalled();
    });

    afterEach(async () => {
        standardCleanup();
        while (nativeCaptureDisposers.length > 0) {
            nativeCaptureDisposers.pop()?.();
        }
        daemonMock.start.mockReset();
        daemonMock.stop.mockReset();
        daemonMock.cancel.mockReset();
        daemonMock.listForView.mockReset();
        modalSpies.alert.mockReset();
        await homes.reset();
        storage.setState(initialStorage, true);
        resetMmkvStoresForTests();
    });

    it('hydrates an agent recording on view attach and settles Stop while its retained pane hides', async () => {
        const active = recording();
        const finalized = recording({ status: 'finalized', outcomeReason: 'user_stopped', stoppedAtMs: 12_000,
            mediaRef: { refKind: 'sessionMedia', mediaId: 'media_1', mediaKind: 'video', mimeType: 'video/webm', sizeBytes: 2048 } });
        daemonMock.listForView.mockResolvedValue({ ok: true, result: [active] });
        const entered = createDeferred<AbortSignal>();
        const stopped = createDeferred<{ ok: true; result: { status: 'finalized'; recording: BrowserRecordingSessionV1 } }>();
        daemonMock.stop.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
            entered.resolve(signal);
            return stopped.promise;
        });
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        const captured: { runtime: ReturnType<typeof useSessionBrowserRecordingRuntime> } = { runtime: null };
        function Probe() {
            const runtime = useSessionBrowserRecordingRuntime({ enabled: true, sessionId: 'session_1',
                machineId: 'machine_1', serverId: 'srv_recording', recordingCapabilities });
            captured.runtime = runtime;
            React.useEffect(() => runtime?.browserShellRecording.onViewAttached?.({
                browserSessionId: active.browserSessionId, viewId: active.viewId,
            }), [runtime?.browserShellRecording.onViewAttached]);
            return null;
        }
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><Probe /></PluginSurfaceFocusEligibilityProvider>);
        await waitForHomeGovernance(() => expect(captured.runtime?.state.activeRecordingIdByViewId.view_1).toBe(active.recordingId));
        expect(daemonMock.listForView).toHaveBeenCalledTimes(1);
        let pending: unknown;
        await act(async () => { pending = captured.runtime?.browserShellRecording.onStopRecording?.(active); await entered.promise; });
        await screen.update(<PluginSurfaceFocusEligibilityProvider active={false}><Probe /></PluginSurfaceFocusEligibilityProvider>);
        expect((await entered.promise).aborted).toBe(false);
        const refreshed = createDeferred<{ ok: true; result: BrowserRecordingSessionV1[] }>();
        daemonMock.listForView.mockReturnValueOnce(refreshed.promise);
        await act(async () => {
            stopped.resolve({ ok: true, result: { status: 'finalized', recording: finalized } });
            await pending;
        });
        await screen.update(<PluginSurfaceFocusEligibilityProvider active><Probe /></PluginSurfaceFocusEligibilityProvider>);
        await waitForHomeGovernance(() => expect(daemonMock.listForView).toHaveBeenCalledTimes(2));
        // The retained Stop result is visible before the next daemon snapshot can answer.
        expect(captured.runtime?.state.sessionsById.recording_1.status).toBe('finalized');
        await act(async () => { refreshed.resolve({ ok: true, result: [finalized] }); });
        await waitForHomeGovernance(() => expect(captured.runtime?.state.sessionsById.recording_1.status).toBe('finalized'));
    });

    it.each([true, false])('admits recording start through the real Action policy (enabled=%s)', async (enabled) => {
        await registerNativeCaptureHandler();
        if (!enabled) homes.answer(homeId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { 'browser.recording.start': { enabled: false } } },
        } }, version: 1 } });
        daemonMock.start.mockResolvedValueOnce({
            ok: true,
            result: { status: 'started', recording: recording() },
        });
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities,
            });
            return (
                <View>
                    <Text testID="recording-mounted">{runtime?.browserShellRecording ? 'yes' : 'no'}</Text>
                    <Text testID="active-recording-id">
                        {runtime?.state.activeRecordingIdByViewId.view_1 ?? 'none'}
                    </Text>
                    <Pressable
                        testID="start-recording"
                        disabled={!runtime}
                        onPress={() => runtime?.browserShellRecording.onStartRecording?.({
                            browserSessionId: 'browser_session_1',
                            viewId: 'view_1',
                            profileId: 'profile_1',
                            target: {
                                kind: 'externalUrl',
                                targetId: 'external_1',
                                url: 'https://example.com/',
                            },
                            targetKind: 'externalUrl',
                            adapterKind: 'externalUrl',
                            renderEngineKind: 'desktopWebView',
                            captureKind: 'nativeViewCapture',
                            fidelity: 'nativeCallback',
                            navigationGeneration: 2,
                            mimeType: 'image/png',
                            retentionClass: 'preSend',
                            policyState: 'allowed',
                        })}
                    />
                </View>
            );
        }

        const screen = await renderRecordingScreen(<Probe />);

        expect(screen.findByTestId('recording-mounted')?.props.children).toBe('yes');
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('none');

        await screen.pressByTestIdAsync('start-recording');

        if (!enabled) {
            expect(daemonMock.start).not.toHaveBeenCalled();
            expect(screen.findByTestId('active-recording-id')?.props.children).toBe('none');
            return;
        }
        expect(daemonMock.start).toHaveBeenCalledWith({
            machineId: 'machine_1',
            serverId: 'srv_recording',
            signal: expect.any(AbortSignal),
            input: expect.objectContaining({
                browserSessionId: 'browser_session_1',
                viewId: 'view_1',
                mediaTarget: {
                    sessionId: 'session_1',
                    messageLocalId: expect.any(String),
                },
            }),
        });
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('recording_1');
    });

    it('asks the daemon to start again despite a retained active snapshot', async () => {
        await registerNativeCaptureHandler();
        daemonMock.start
            .mockResolvedValueOnce({ ok: true, result: { status: 'started', recording: recording() } })
            .mockResolvedValueOnce({ ok: true, result: { status: 'started', recording: recording({ recordingId: 'recording_2' }) } });
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        const hook = await renderHook(() => useSessionBrowserRecordingRuntime({
            enabled: true, sessionId: 'session_1', machineId: 'machine_1', serverId: 'srv_recording',
            recordingCapabilities,
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent()).not.toBeNull());

        await act(async () => { await hook.getCurrent()?.browserShellRecording.onStartRecording?.(nativeRecordingRequest); });
        expect(hook.getCurrent()?.state.activeRecordingIdByViewId.view_1).toBe('recording_1');
        // The daemon may retire the recording independently while this projection remains retained.
        await act(async () => { await hook.getCurrent()?.browserShellRecording.onStartRecording?.(nativeRecordingRequest); });

        expect(daemonMock.start).toHaveBeenCalledTimes(2);
        expect(hook.getCurrent()?.state.activeRecordingIdByViewId.view_1).toBe('recording_2');
        expect(daemonMock.start.mock.calls[1]?.[0].input).not.toHaveProperty('recordingId');
        expect(daemonMock.start.mock.calls[1]?.[0].input.mediaTarget?.messageLocalId)
            .not.toBe(daemonMock.start.mock.calls[0]?.[0].input.mediaTarget?.messageLocalId);
    });

    it('deduplicates concurrent start requests for the same browser view', async () => {
        await registerNativeCaptureHandler();
        daemonMock.start.mockReturnValue(new Promise(() => undefined));
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities,
            });
            const request = {
                browserSessionId: 'browser_session_1',
                viewId: 'view_1',
                profileId: 'profile_1',
                target: {
                    kind: 'externalUrl',
                    targetId: 'external_1',
                    url: 'https://example.com/',
                },
                targetKind: 'externalUrl',
                adapterKind: 'externalUrl',
                renderEngineKind: 'desktopWebView',
                captureKind: 'nativeViewCapture',
                fidelity: 'nativeCallback',
                navigationGeneration: 2,
                mimeType: 'image/png',
                retentionClass: 'preSend',
                policyState: 'allowed',
            } as const;
            return (
                <Pressable
                    testID="start-recording"
                    disabled={!runtime}
                    onPress={() => runtime?.browserShellRecording.onStartRecording?.(request)}
                />
            );
        }

        const screen = await renderRecordingScreen(<Probe />);

        screen.pressByTestId('start-recording');
        screen.pressByTestId('start-recording');

        await waitForHomeGovernance(() => expect(daemonMock.start).toHaveBeenCalledTimes(1));
    });

    it.each(['transport', 'unavailable'] as const)('presents a failed %s start without creating an active recording', async (failure) => {
        await registerNativeCaptureHandler();
        daemonMock.start.mockResolvedValueOnce(failure === 'transport'
            ? { ok: false, reason: 'request_failed' }
            : { ok: true, result: { status: 'unavailable', reason: {
                code: 'browser_recording_capture_unavailable', message: 'Private capture adapter detail',
            } } });
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities,
            });
            return (
                <View>
                    <Text testID="active-recording-id">
                        {runtime?.state.activeRecordingIdByViewId.view_1 ?? 'none'}
                    </Text>
                    <Pressable
                        testID="start-recording"
                        disabled={!runtime}
                        onPress={() => runtime?.browserShellRecording.onStartRecording?.({
                            browserSessionId: 'browser_session_1',
                            viewId: 'view_1',
                            profileId: 'profile_1',
                            target: {
                                kind: 'externalUrl',
                                targetId: 'external_1',
                                url: 'https://example.com/',
                            },
                            targetKind: 'externalUrl',
                            adapterKind: 'externalUrl',
                            renderEngineKind: 'desktopWebView',
                            captureKind: 'nativeViewCapture',
                            fidelity: 'nativeCallback',
                            navigationGeneration: 2,
                            mimeType: 'image/png',
                            retentionClass: 'preSend',
                            policyState: 'allowed',
                        })}
                    />
                </View>
            );
        }

        const screen = await renderRecordingScreen(<Probe />);

        await screen.pressByTestIdAsync('start-recording');

        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('none');
        expect(modalSpies.alert).toHaveBeenCalledTimes(1);
        expect(String(modalSpies.alert.mock.calls[0]?.[1])).not.toContain('Private capture adapter detail');
    });

    it.each(['browser_recording_policy_denied', 'browser_recording_permission_denied'] as const)(
        'projects daemon %s through the canonical UI policy refusal', async (code) => {
            await registerNativeCaptureHandler();
            daemonMock.start.mockResolvedValueOnce({ ok: true, result: {
                status: 'unavailable', reason: { code, message: 'Private policy detail' },
            } });
            const onUnavailable = vi.fn();
            const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
            function Probe(): React.ReactElement {
                const runtime = useSessionBrowserRecordingRuntime({
                    enabled: true, sessionId: 'session_1', machineId: 'machine_1',
                    serverId: 'srv_recording', recordingCapabilities, onUnavailable,
                });
                return <Pressable testID="start-recording" disabled={!runtime}
                    onPress={() => runtime?.browserShellRecording.onStartRecording?.(nativeRecordingRequest)} />;
            }
            const screen = await renderRecordingScreen(<Probe />);
            await screen.pressByTestIdAsync('start-recording');
            expect(onUnavailable).toHaveBeenCalledWith({
                reasonCode: 'browser_recording_policy_denied', policyState: 'permissionDenied',
                message: 'Private policy detail',
            });
            expect(modalSpies.alert).not.toHaveBeenCalled();
        },
    );

    // Computer and Browser share the encoder and its typed refusal (daemon encoderFailure.ts); one sentence each.
    it.each([
        ['encoder_unavailable', 'browserRecording.failure.encoderUnavailable'],
        ['encoder_failed', 'browserRecording.failure.encoderFailed'],
        ['recording_session_not_owned', 'browserRecording.failure.sessionNotOwned'],
        ['recording_session_unavailable', 'browserRecording.failure.sessionUnavailable'],
        ['browser_recording_disabled', 'browserRecording.status.turnedOff'],
    ] as const)('shows the specific Start refusal returned by the Machine (%s)', async (code, bodyKey) => {
        await registerNativeCaptureHandler();
        daemonMock.start.mockResolvedValueOnce({ ok: true, result: {
            status: 'unavailable', reason: { code, message: code },
        } });
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true, sessionId: 'session_1', machineId: 'machine_1',
                serverId: 'srv_recording', recordingCapabilities,
            });
            return <Pressable testID="start-recording" disabled={!runtime}
                onPress={() => runtime?.browserShellRecording.onStartRecording?.(nativeRecordingRequest)} />;
        }
        const screen = await renderRecordingScreen(<Probe />);
        await screen.pressByTestIdAsync('start-recording');
        expect(modalSpies.alert).toHaveBeenCalledExactlyOnceWith(
            t('browserRecording.failure.startTitle'), t(bodyKey),
        );
    });

    it.each([
        ['browser_recording_policy_denied', 'browserRecording.status.notAllowed'],
        ['browser_recording_disabled', 'browserRecording.status.turnedOff'],
    ] as const)('presents shell-level %s without requiring daemon-only fields', async (reasonCode, bodyKey) => {
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true, sessionId: 'session_1', machineId: 'machine_1',
                serverId: 'srv_recording', recordingCapabilities,
            });
            return <Pressable testID="start-recording" disabled={!runtime}
                onPress={() => runtime?.browserShellRecording.onUnavailable?.({
                    reasonCode, message: 'Private policy detail',
                })} />;
        }
        const screen = await renderRecordingScreen(<Probe />);
        await screen.pressByTestIdAsync('start-recording');
        expect(modalSpies.alert).toHaveBeenCalledExactlyOnceWith(
            t('browserRecording.failure.startTitle'), t(bodyKey),
        );
        expect(daemonMock.start).not.toHaveBeenCalled();
    });

    it('projects the daemon refusal when no stream-frame capture source is resolvable', async () => {
        daemonMock.start.mockResolvedValueOnce({ ok: true, result: {
            status: 'unavailable',
            reason: { code: 'browser_recording_capture_unavailable', message: 'No capture source is available.' },
        } });
        const onUnavailable = vi.fn();
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities: streamRecordingCapabilities,
                onUnavailable,
            });
            return (
                <Pressable
                    testID="start-recording"
                    disabled={!runtime}
                    onPress={() => runtime?.browserShellRecording.onStartRecording?.({
                        browserSessionId: 'browser_session_1',
                        viewId: 'view_1',
                        profileId: 'profile_1',
                        target: {
                            kind: 'localServicePreview',
                            targetId: 'local_preview_1',
                            sessionId: 'session_1',
                            machineId: 'machine_1',
                        },
                        targetKind: 'localServicePreview',
                        adapterKind: 'localPreview',
                        renderEngineKind: 'webIframe',
                        captureKind: 'streamFrameCapture',
                        fidelity: 'streamFrame',
                        navigationGeneration: 2,
                        mimeType: 'video/webm',
                        retentionClass: 'preSend',
                        policyState: 'allowed',
                    })}
                />
            );
        }

        const screen = await renderRecordingScreen(<Probe />);

        await screen.pressByTestIdAsync('start-recording');

        expect(daemonMock.start).toHaveBeenCalledTimes(1);
        expect(daemonMock.start.mock.calls[0]?.[0].input.captureSource).toBeUndefined();
        expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: 'browser_recording_capture_unavailable',
        }));
    });

    it('projects the daemon refusal when no native reverse-capture handler is registered', async () => {
        daemonMock.start.mockResolvedValueOnce({ ok: true, result: {
            status: 'unavailable',
            reason: { code: 'browser_recording_capture_unavailable', message: 'No reverse capture handler is available.' },
        } });
        const onUnavailable = vi.fn();
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities,
                onUnavailable,
            });
            return (
                <Pressable
                    testID="start-recording"
                    disabled={!runtime}
                    onPress={() => runtime?.browserShellRecording.onStartRecording?.({
                        browserSessionId: 'browser_session_1',
                        viewId: 'view_1',
                        profileId: 'profile_1',
                        target: {
                            kind: 'externalUrl',
                            targetId: 'external_1',
                            url: 'https://example.com/',
                        },
                        targetKind: 'externalUrl',
                        adapterKind: 'externalUrl',
                        renderEngineKind: 'desktopWebView',
                        captureKind: 'nativeViewCapture',
                        fidelity: 'nativeCallback',
                        navigationGeneration: 2,
                        mimeType: 'image/png',
                        retentionClass: 'preSend',
                        policyState: 'allowed',
                    })}
                />
            );
        }

        const screen = await renderRecordingScreen(<Probe />);

        await screen.pressByTestIdAsync('start-recording');

        expect(daemonMock.start).toHaveBeenCalledTimes(1);
        expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: 'browser_recording_capture_unavailable',
        }));
    });

    it.each(['simulatorPreview', 'streamedBrowser'] as const)('uses %s producer source identity for stream-frame recording', async (targetKind) => {
        daemonMock.start.mockResolvedValueOnce({
            ok: true,
            result: {
                status: 'started',
                recording: recording({
                    targetKind,
                    adapterKind: targetKind === 'simulatorPreview' ? 'simulatorPreview' : 'streamedBrowserSurface',
                    renderEngineKind: 'streamedSurface',
                    captureKind: 'streamFrameCapture',
                    fidelity: 'streamFrame',
                    mimeType: 'video/webm',
                }),
            },
        });
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities: {
                    ...streamRecordingCapabilities,
                    supportedAdapterKinds: ['simulatorPreview', 'streamedBrowserSurface'],
                },
            });
            return (
                <Pressable
                    testID="start-recording"
                    disabled={!runtime}
                    onPress={() => runtime?.browserShellRecording.onStartRecording?.({
                        browserSessionId: 'browser_session_1',
                        viewId: 'view_1',
                        profileId: 'profile_1',
                        target: targetKind === 'simulatorPreview' ? {
                            kind: 'simulatorPreview',
                            targetId: 'simulator_1',
                            deviceId: 'emulator-5554',
                            sourceId: 'simulator:android:emulator-5554:screen',
                        } : { kind: 'streamedBrowser', targetId: 'daemon-view', streamId: 'viewer-specific-stream' },
                        targetKind,
                        adapterKind: targetKind === 'simulatorPreview' ? 'simulatorPreview' : 'streamedBrowserSurface',
                        renderEngineKind: 'streamedSurface',
                        captureKind: 'streamFrameCapture',
                        fidelity: 'streamFrame',
                        navigationGeneration: 2,
                        mimeType: 'video/webm',
                        retentionClass: 'preSend',
                        policyState: 'allowed',
                    })}
                />
            );
        }

        const screen = await renderRecordingScreen(<Probe />);

        await screen.pressByTestIdAsync('start-recording');

        expect(daemonMock.start).toHaveBeenCalledWith(expect.objectContaining({
            input: expect.objectContaining({
                captureSource: {
                    kind: 'machineLiveStream',
                    streamFamily: targetKind === 'simulatorPreview' ? 'simulator:android:emulator-5554:screen' : 'browser.streamed',
                    sourceId: targetKind === 'simulatorPreview' ? 'simulator:android:emulator-5554:screen'
                        : browserViewKey({ browserSessionId: 'browser_session_1', viewId: 'view_1' }),
                    targetMachineId: 'machine_1',
                },
            }),
        }));
    });

    it('surfaces daemon unavailable start responses instead of leaving the UI idle', async () => {
        await registerNativeCaptureHandler();
        daemonMock.start.mockResolvedValueOnce({
            ok: true,
            result: {
                status: 'unavailable',
                reason: {
                    code: 'browser_recording_capture_unavailable',
                    message: 'Browser recording capture requires a live stream source.',
                },
            },
        });
        const onUnavailable = vi.fn();
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities,
                onUnavailable,
            });
            return (
                <View>
                    <Text testID="active-recording-id">
                        {runtime?.state.activeRecordingIdByViewId.view_1 ?? 'none'}
                    </Text>
                    <Pressable
                        testID="start-recording"
                        disabled={!runtime}
                        onPress={() => runtime?.browserShellRecording.onStartRecording?.({
                            browserSessionId: 'browser_session_1',
                            viewId: 'view_1',
                            profileId: 'profile_1',
                            target: {
                                kind: 'externalUrl',
                                targetId: 'external_1',
                                url: 'https://example.com/',
                            },
                            targetKind: 'externalUrl',
                            adapterKind: 'externalUrl',
                            renderEngineKind: 'desktopWebView',
                            captureKind: 'nativeViewCapture',
                            fidelity: 'nativeCallback',
                            navigationGeneration: 2,
                            mimeType: 'image/png',
                            retentionClass: 'preSend',
                            policyState: 'allowed',
                        })}
                    />
                </View>
            );
        }

        const screen = await renderRecordingScreen(<Probe />);

        await screen.pressByTestIdAsync('start-recording');

        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('none');
        expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: 'browser_recording_capture_unavailable',
            message: 'Browser recording capture requires a live stream source.',
        }));
    });
    async function renderActiveRecordingProbe(): Promise<Awaited<ReturnType<typeof renderScreen>>> {
        await registerNativeCaptureHandler();
        daemonMock.start.mockResolvedValueOnce({
            ok: true,
            result: { status: 'started', recording: recording() },
        });
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');

        function Probe(): React.ReactElement {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true,
                scopeKey: 'session_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                serverId: 'srv_recording',
                recordingCapabilities,
            });
            const active = runtime?.state.sessionsById.recording_1 ?? null;
            return (
                <View>
                    <Text testID="active-recording-id">
                        {runtime?.state.activeRecordingIdByViewId.view_1 ?? 'none'}
                    </Text>
                    <Pressable
                        testID="start-recording"
                        disabled={!runtime}
                        onPress={() => runtime?.browserShellRecording.onStartRecording?.({
                            browserSessionId: 'browser_session_1',
                            viewId: 'view_1',
                            profileId: 'profile_1',
                            target: {
                                kind: 'externalUrl',
                                targetId: 'external_1',
                                url: 'https://example.com/',
                            },
                            targetKind: 'externalUrl',
                            adapterKind: 'externalUrl',
                            renderEngineKind: 'desktopWebView',
                            captureKind: 'nativeViewCapture',
                            fidelity: 'nativeCallback',
                            navigationGeneration: 2,
                            mimeType: 'image/png',
                            retentionClass: 'preSend',
                            policyState: 'allowed',
                        })}
                    />
                    <Pressable
                        testID="stop-recording"
                        onPress={() => active ? runtime?.browserShellRecording.onStopRecording?.(active) : undefined}
                    />
                    <Pressable
                        testID="cancel-recording"
                        onPress={() => active ? runtime?.browserShellRecording.onCancelRecording?.(active) : undefined}
                    />
                </View>
            );
        }

        const screen = await renderRecordingScreen(<Probe />);
        await screen.pressByTestIdAsync('start-recording');
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('recording_1');
        return screen;
    }

    it.each(['stop', 'cancel'] as const)('enforces Action policy when the user requests %s', async (operation) => {
        const screen = await renderActiveRecordingProbe();
        homes.answer(homeId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { [`browser.recording.${operation}`]: { enabled: false } } },
        } }, version: 2 } });
        daemonMock[operation].mockResolvedValueOnce({ ok: false, reason: 'request_failed' });

        await screen.pressByTestIdAsync(`${operation}-recording`);

        expect(daemonMock[operation]).not.toHaveBeenCalled();
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('recording_1');
        expect(modalSpies.alert).toHaveBeenCalledTimes(1);
    });

    it('retires the recording Action on session replacement and admits the next start', async () => {
        await registerNativeCaptureHandler();
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        const entered = createDeferred<AbortSignal>();
        const lateResponse = createDeferred<{ ok: true; result: { status: 'started'; recording: BrowserRecordingSessionV1 } }>();
        daemonMock.start.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
            entered.resolve(signal);
            return lateResponse.promise;
        });
        const hook = await renderHook(({ sessionId }) => useSessionBrowserRecordingRuntime({
            enabled: true, scopeKey: sessionId, sessionId, machineId: 'machine_1', serverId: 'srv_recording',
            recordingCapabilities,
        }), { initialProps: { sessionId: 'session_1' } });
        await waitForHomeGovernance(() => expect(hook.getCurrent()).not.toBeNull());
        let pending: unknown;
        await act(async () => {
            pending = hook.getCurrent()?.browserShellRecording.onStartRecording?.(nativeRecordingRequest);
            await entered.promise;
        });
        await hook.rerender({ sessionId: 'session_2' });
        // A start already sent keeps its own request; only its late answer must not reach the new Session.
        expect((await entered.promise).aborted).toBe(false);
        await act(async () => {
            lateResponse.resolve({ ok: true, result: { status: 'started', recording: recording() } });
            await pending;
        });
        expect(hook.getCurrent()?.state.activeRecordingIdByViewId.view_1).toBeUndefined();
        daemonMock.start.mockResolvedValueOnce({ ok: true, result: { status: 'started', recording: recording() } });
        await act(async () => { await hook.getCurrent()?.browserShellRecording.onStartRecording?.(nativeRecordingRequest); });
        expect(hook.getCurrent()?.state.activeRecordingIdByViewId.view_1).toBe('recording_1');
        expect(daemonMock.start).toHaveBeenLastCalledWith(expect.objectContaining({
            input: expect.objectContaining({ mediaTarget: expect.objectContaining({ sessionId: 'session_2' }) }),
        }));
    });

    it('presents Ask-first recording consent and starts only after its visible approval', async () => {
        await registerNativeCaptureHandler();
        await homes.requireUiApproval(homeId, 'browser.recording.start');
        daemonMock.start.mockResolvedValueOnce({ ok: true, result: { status: 'started', recording: recording() } });
        const { ModalProvider } = await import('@/modal');
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        function Probe() {
            const runtime = useSessionBrowserRecordingRuntime({
                enabled: true, sessionId: 'session_1', machineId: 'machine_1', serverId: 'srv_recording',
                recordingCapabilities,
            });
            return <View>
                <Text testID="active-recording-id">{runtime?.state.activeRecordingIdByViewId.view_1 ?? 'none'}</Text>
                <Pressable testID="start-recording" disabled={!runtime}
                    onPress={() => { void runtime?.browserShellRecording.onStartRecording?.(nativeRecordingRequest); }} />
            </View>;
        }
        const screen = await renderRecordingScreen(<ModalProvider><Probe /></ModalProvider>);
        await screen.pressByTestIdAsync('start-recording');
        await waitForHomeGovernance(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).toBeTruthy());
        expect(homes.artifacts(homeId).list()).toHaveLength(0);
        expect(daemonMock.start).not.toHaveBeenCalled();
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('none');
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await waitForHomeGovernance(() => expect(screen.findByTestId('active-recording-id')?.props.children).toBe('recording_1'));
        expect(screen.findByTestId('actions.confirmation-review')).toBeNull();
        expect(homes.artifacts(homeId).list()).toHaveLength(0);
    });

    it('retains an Ask-first start until approval settles or its mounted session retires', async () => {
        await registerNativeCaptureHandler();
        await homes.requireUiApproval(homeId, 'browser.recording.start');
        const { ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
        const { useSessionBrowserRecordingRuntime } = await import('./sessionBrowserRecordingRuntime');
        const hook = await renderHook(({ sessionId }) => useSessionBrowserRecordingRuntime({
            enabled: true, scopeKey: sessionId, sessionId, machineId: 'machine_1', serverId: 'srv_recording',
            recordingCapabilities,
        }), { initialProps: { sessionId: 'session_1' } });
        await waitForHomeGovernance(() => expect(hook.getCurrent()).not.toBeNull());
        let settled = false;
        let pending: unknown;
        await act(async () => {
            pending = hook.getCurrent()?.browserShellRecording.onStartRecording?.(nativeRecordingRequest);
            void Promise.resolve(pending).then(() => { settled = true; });
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).toBeTruthy());
        expect(homes.artifacts(homeId).list()).toHaveLength(0);
        expect(settled).toBe(false);
        expect(daemonMock.start).not.toHaveBeenCalled();
        expect(hook.getCurrent()?.state.activeRecordingIdByViewId.view_1).toBeUndefined();
        expect(modalSpies.alert).not.toHaveBeenCalled();
        await hook.rerender({ sessionId: 'session_2' });
        await pending;
        expect(settled).toBe(true);
        expect(daemonMock.start).not.toHaveBeenCalled();
        expect(screen.findByTestId('actions.confirmation-review')).toBeNull();
        expect(homes.artifacts(homeId).list()).toHaveLength(0);
    });

    it('tells the user when stopping a recording fails instead of failing silently (H-UX F-4)', async () => {
        const screen = await renderActiveRecordingProbe();
        daemonMock.stop.mockResolvedValueOnce({ ok: false, errorCode: 'rpc_unavailable', error: 'rpc_unavailable' });

        await screen.pressByTestIdAsync('stop-recording');

        const { t } = await import('@/text');
        expect(modalSpies.alert).toHaveBeenCalledTimes(1);
        expect(modalSpies.alert.mock.calls[0]?.[0]).toBe(t('browserRecording.failure.stopTitle'));
        // Nothing changed, so the recording is still the active one.
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('recording_1');
    });

    it.each(['stop', 'cancel'] as const)('preserves the Home’s typed %s refusal in recording Details', async (operation) => {
        const screen = await renderActiveRecordingProbe();
        daemonMock[operation].mockResolvedValueOnce({
            ok: false, errorCode: 'action_forbidden', error: 'Private transport detail',
            effectAttempted: false,
            failureCause: { phase: 'home.action.admission', errorClass: 'HttpStatusError', errorCode: 'forbidden', httpStatus: 403 },
            details: { reason: 'action_forbidden', path: '/private/recording' },
        });

        await screen.pressByTestIdAsync(`${operation}-recording`);

        expect(modalSpies.alert.mock.calls[0]?.[1]).toBe(t('errors.permissionDenied'));
        const details = modalSpies.alert.mock.calls[0]?.[2]?.find(
            (button: { text: string }) => button.text === t('approvals.technicalDetails'),
        );
        expect(details).toBeDefined();
        details.onPress();
        const disclosure = String(modalSpies.alert.mock.calls[1]?.[1]);
        expect(disclosure).toContain('action_forbidden');
        expect(disclosure).toContain('home.action.admission');
        expect(disclosure).toContain('false');
        expect(disclosure).not.toContain('/private/recording');
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('recording_1');
    });

    it.each(['stop', 'cancel'] as const)('presents the daemon refusal when another terminal action wins over %s', async (operation) => {
        const screen = await renderActiveRecordingProbe();
        daemonMock[operation].mockResolvedValueOnce({
            ok: true,
            result: {
                status: 'unavailable',
                reason: { code: 'browser_recording_not_active', message: 'Another terminal action owns this recording.' },
            },
        });

        await screen.pressByTestIdAsync(`${operation}-recording`);

        const details = modalSpies.alert.mock.calls[0]?.[2]?.find(
            (button: { text: string }) => button.text === t('approvals.technicalDetails'),
        );
        expect(details).toBeDefined();
        details.onPress();
        expect(modalSpies.alert.mock.calls[1]?.[1]).toContain('browser_recording_not_active');
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('recording_1');
    });

    it('says a stop whose save failed stopped and kept the file in the Session, not that it may still record', async () => {
        const screen = await renderActiveRecordingProbe();
        daemonMock.stop.mockResolvedValueOnce({
            ok: true,
            result: {
                status: 'failed', reason: 'media_persistence_failed', saveFailure: 'transcript_attach_failed',
                recording: recording({ status: 'failed', stoppedAtMs: 11_000, outcomeReason: 'media_persistence_failed' }),
            },
        });

        await screen.pressByTestIdAsync('stop-recording');

        const { t } = await import('@/text');
        expect(modalSpies.alert).toHaveBeenCalledTimes(1);
        expect(modalSpies.alert.mock.calls[0]?.slice(0, 2)).toEqual([
            t('browserRecording.failure.notInConversationTitle'), t('browserRecording.failure.notSavedInFiles'),
        ]);
        expect(screen.findByTestId('active-recording-id')?.props.children).toBe('none');
    });

    it('tells the user when discarding a recording is refused by the daemon', async () => {
        const screen = await renderActiveRecordingProbe();
        daemonMock.cancel.mockResolvedValueOnce({
            ok: true,
            result: {
                status: 'unavailable',
                reason: { code: 'browser_recording_capture_unavailable', message: 'capture adapter gone' },
            },
        });

        await screen.pressByTestIdAsync('cancel-recording');

        const { t } = await import('@/text');
        expect(modalSpies.alert).toHaveBeenCalledTimes(1);
        expect(modalSpies.alert.mock.calls[0]?.[0]).toBe(t('browserRecording.failure.discardTitle'));
        // The daemon's technical message is never shown raw.
        expect(String(modalSpies.alert.mock.calls[0]?.[1])).not.toContain('capture adapter gone');
    });

    it('stays quiet when stop succeeds: the recording state changing is the outcome', async () => {
        const screen = await renderActiveRecordingProbe();
        daemonMock.stop.mockResolvedValueOnce({
            ok: true,
            result: {
                status: 'finalized',
                recording: recording({
                    status: 'finalized',
                    outcomeReason: 'user_stopped',
                    stoppedAtMs: 12_000,
                    mediaRef: { refKind: 'sessionMedia', mediaId: 'media_1', mediaKind: 'video', mimeType: 'video/webm', sizeBytes: 2048 },
                }),
            },
        });

        await screen.pressByTestIdAsync('stop-recording');

        expect(modalSpies.alert).not.toHaveBeenCalled();
    });
});
