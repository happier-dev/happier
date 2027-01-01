import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { z } from 'zod/mini';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import {
    DEFAULT_DEVICE_SIMULATOR_PREVIEW_CAPABILITIES} from '@happier-dev/protocol/features/payload/capabilities/deviceCapabilities';
import {
    DaemonMachineLiveStreamRelayStartRequestV1Schema,
    DaemonMachineLiveStreamRelayStartResponseV1Schema,
    DaemonMachineLiveStreamSourceAdmitResponseV1Schema,
} from '@happier-dev/protocol/machines/peer/mediation/stream/relayStartRpcV1';
import {
    MachineLiveStreamDecodedEnvelopeV1Schema,
    MachineLiveStreamRelayAuthorizationV1Schema,
    MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    MachineLiveStreamSourceAdmissionV1Schema,
    type MachineLiveStreamRelayEnvelopeV1,
} from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import {
    MachineLiveStreamCodecIdV1Schema} from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';
import {
    SimulatorDeviceResourceV1Schema} from '@happier-dev/protocol/devices/simulator/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonSimulatorPreviewActionRequestV1Schema } from '@happier-dev/protocol/devices/simulator/runtimeV1';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { DirectRouteGrantScopeV1Schema } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantScopesV1';
import { createMachineFixture, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { storage } from '@/sync/domains/state/storageStore';
import type { ServerScopedMachineLiveStreamRelaySocket } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { t } from '@/text';

vi.mock('react-native', async () => {
    const { createMeasuredImageMock, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Image: createMeasuredImageMock({ width: 390, height: 844 }) });
});

const network = await installSessionOpsNetworkBoundary();
const home = await network.addHome('https://simulator-stream.test', 'account-a');
await import('@/sync/domains/machines/peer/mediation/stream/productionRoute');
await import('@/sync/domains/machines/peer/mediation/stream/relayStartRpc');
afterAll(async () => { await network.dispose(); });
const STREAM_ID = 'stream_x';
const availableResource = SimulatorDeviceResourceV1Schema.parse({
    v: 1, simulatorId: 'sim_1', platform: 'ios', deviceId: 'device_1', displayName: 'iPhone 16',
    capture: { status: 'available', sourceId: 'source_1', supportedCodecs: ['image.mjpeg'], inputMode: 'exclusive' },
});
const grantRequests: Array<{ viewerSocketId: string; streamId: string }> = [];
const daemonStarts: Array<ReturnType<typeof DaemonMachineLiveStreamRelayStartRequestV1Schema.parse>> = [];
const features = () => {
    const base = createRootLayoutFeaturesResponse();
    return createRootLayoutFeaturesResponse({
        features: {
            devices: { enabled: true, simulatorPreview: { enabled: true } },
            browser: { enabled: true, viewTargets: { enabled: true } },
            machines: { enabled: true, liveStream: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: true } } },
        },
        capabilities: { machines: { ...base.capabilities.machines,
            liveStream: { serverRouted: { caps: {}, disabledReason: null } } }, devices: { simulatorPreview: {
            ...DEFAULT_DEVICE_SIMULATOR_PREVIEW_CAPABILITIES,
            enabled: true, available: true, availableDevices: [availableResource],
        } } },
    });
};
beforeEach(async () => {
    network.resetRequests();
    await network.addHome(home.serverUrl, home.accountId);
    network.setHttpResponder(async (url, init) => {
        if (new URL(String(url)).pathname === '/v1/features') return Response.json(features());
        if (new URL(String(url)).pathname !== '/v1/machines/peer/mediation/route-grants') return null;
        const input = z.looseObject({
            machineId: z.string(), targetMachineId: z.string(), viewerSocketId: z.string(),
            maxFramesPerSecond: z.optional(z.number()), maxFrameBytes: z.optional(z.number()),
            codecId: z.optional(MachineLiveStreamCodecIdV1Schema),
            viewerCodecs: z.optional(z.array(MachineLiveStreamCodecIdV1Schema)),
            sourceAdmission: z.optional(MachineLiveStreamSourceAdmissionV1Schema),
            scope: DirectRouteGrantScopeV1Schema,
        }).parse(JSON.parse(String(init?.body)));
        if (input.scope.kind !== 'live_stream') throw new Error('Expected a live-stream grant');
        expect(input.machineId).toBe('daemon_1');
        expect(input.targetMachineId).toBe('daemon_1');
        grantRequests.push({ viewerSocketId: input.viewerSocketId, streamId: input.scope.streamId });
        const iat = Date.now();
        return new Response(JSON.stringify({ ok: true, relayAuthorization: MachineLiveStreamRelayAuthorizationV1Schema.parse({
            payload: { v: input.sourceAdmission ? 2 : 1, grantId: 'relay_grant_stream_x', accountId: 'account-a',
                sourceMachineId: input.machineId, targetMachineId: input.targetMachineId,
                ...(input.sourceAdmission ? { viewerAccountId: home.accountId,
                    sourceMachineInstallationId: input.sourceAdmission.payload.installationId,
                    personalSourceAdmission: input.sourceAdmission.payload.liveStreamSourceAdmission } : {}),
                viewerSocketId: input.viewerSocketId, flowKind: 'live_stream', routeKind: 'server_relay',
                streamId: input.scope.streamId, streamFamily: input.scope.streamFamily,
                ...(input.scope.sourceId ? { sourceId: input.scope.sourceId } : {}),
                maxBitrateBps: input.scope.maxBitrateBps, maxFramesPerSecond: input.maxFramesPerSecond,
                maxFrameBytes: input.maxFrameBytes, maxDurationMs: input.scope.maxDurationMs,
                ...(input.codecId ? { codecId: input.codecId } : {}),
                ...(input.viewerCodecs ? { viewerCodecs: input.viewerCodecs } : {}),
                ...(input.scope.maxTotalBytes === undefined ? {} : { maxTotalBytes: input.scope.maxTotalBytes }),
                iat, exp: iat + DIRECT_ROUTE_GRANT_TTL_MS.serverRelayedLiveStream, aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1 },
            signature: { keyId: 'relay_key_1', alg: 'ml-dsa-65', valueBase64Url: 'AbCdEf012_-' },
        }) }));
    });
    network.setRpcResponder(async request => {
        if (request.method !== RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START) throw new Error(`Unexpected relay RPC: ${request.method}`);
        const input = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(request.payload);
        daemonStarts.push(input);
        return DaemonMachineLiveStreamRelayStartResponseV1Schema.parse({
            protocolVersion: 1, result: { ok: true, streamId: input.startRequest.streamId },
        });
    });
    grantRequests.length = 0; daemonStarts.length = 0;
    storage.getState().applySettingsLocal({ experiments: true });
    storage.getState().applyMachines([createMachineFixture({ id: 'daemon_1', storageMode: 'plain', activeAt: Date.now() })]);
});
function imageFrameEnvelope(streamId: string, sequence = 1, viewerSocketId = 'viewer-socket-1'): MachineLiveStreamRelayEnvelopeV1 {
    return MachineLiveStreamDecodedEnvelopeV1Schema.parse({
        v: 1, sourceMachineId: 'daemon_1', targetMachineId: 'daemon_1', viewerSocketId,
        message: { kind: 'frame', frame: { v: 1, streamId, sequence, timestampMs: 1_000 + sequence,
            payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3 } },
    });
}
function createSocket(initialSocketId = 'viewer-socket-1') {
    let socketId = initialSocketId;
    const sent: MachineLiveStreamRelayEnvelopeV1[] = [];
    const listeners = new Set<(envelope: MachineLiveStreamRelayEnvelopeV1) => void>();
    const socket: ServerScopedMachineLiveStreamRelaySocket = {
        scopeUserId: 'account-a', machineId: 'daemon_1', viewerId: 'viewer_1', get socketId() { return socketId; },
        onSocketIdChange: () => () => {},
        sendEnvelope: envelope => { sent.push(envelope); },
        onEnvelope: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        disconnect: async () => {},
    };
    return { socket, sent, setSocketId: (next: string) => { socketId = next; }, listenerCount: () => listeners.size,
        deliver: (envelope: unknown) => {
            const parsed = MachineLiveStreamDecodedEnvelopeV1Schema.parse(envelope);
            for (const listener of listeners) listener(parsed);
        } };
}
const nowMs = () => 1_000;
const createStreamId = () => STREAM_ID;
const resources = [availableResource];
async function mount(socket?: ServerScopedMachineLiveStreamRelaySocket) {
    const { useSimulatorPreviewLiveSurface } = await import('./useSimulatorPreviewLiveSurface');
    return renderHook(() => useSimulatorPreviewLiveSurface({
        runtime: { serverId: home.id, viewerId: 'viewer_1', selectedSimulatorId: 'sim_1', resources, nowMs },
        ...(socket ? { relay: { socket, createStreamId } } : {}),
    }), { flushOptions: { cycles: 30 } });
}
describe('Simulator preview inventory', () => {
    it.each(['initial-disabled', 'later-disabled', 'enabled'] as const)('applies %s UI Action settings to discovery and lease intents', async mode => {
        const originalSettings = storage.getState().settings.actionsSettingsV1;
        const { useSimulatorPreviewSessionSurfaceRuntime } = await import('@/sync/domains/devices/simulator/useSimulatorPreviewRuntime');
        const seen: string[] = [];
        network.setRpcResponder(async ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT) {
                seen.push(method);
                return { protocolVersion: 1, snapshot: { v: 1, machineId: 'daemon_1', generatedAt: Date.now(),
                    refreshState: 'idle', resources: [availableResource], diagnostics: [] } };
            }
            expect(method).toBe(RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION);
            const { event } = DaemonSimulatorPreviewActionRequestV1Schema.parse(payload);
            seen.push(event.type);
            return { protocolVersion: 1, result: { v: 1, eventType: event.type, status: 'accepted', diagnostics: [],
                ...(event.type === 'simulator.lease.acquire' || event.type === 'simulator.lease.renew' ? { lease: { v: 1, streamId: STREAM_ID,
                    sourceId: 'source_1', leaseId: 'lease_1', holderId: 'viewer_1', expiresAtMs: Date.now() + 30_000,
                    acquiredAtMs: Date.now(), mode: 'exclusive' } } : {}) } };
        });
        const disabled = { disabledSurfaces: ['ui' as const] };
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: mode === 'initial-disabled' ? {
            'devices.simulator.list': disabled,
            'devices.simulator.lease.acquire': disabled,
        } : mode === 'later-disabled' ? {
            'devices.simulator.lease.renew': disabled,
            'devices.simulator.lease.release': disabled,
        } : {} });
        storage.getState().applySettingsLocal({ actionsSettingsV1 });
        network.setHttpResponder(async url => {
            switch (new URL(String(url)).pathname) {
                case '/v1/features': return Response.json(features());
                case '/v2/account/settings': return Response.json({ content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 });
                default: return null;
            }
        });
        const playerStatesBySimulatorId = { sim_1: { phase: 'playing', streamId: STREAM_ID,
            selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } as const;
        const hook = await renderHook(() => useSimulatorPreviewSessionSurfaceRuntime({
            machineId: 'daemon_1', serverId: home.id, viewerId: 'viewer_1', selectedSimulatorId: 'sim_1',
            ...(mode === 'initial-disabled' ? { resources: [availableResource] } : {}), playerStatesBySimulatorId,
        }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().viewModel?.resource).toEqual(availableResource));
            if (mode === 'initial-disabled') {
                await act(async () => { await hook.getCurrent().actions?.refreshDevices?.(); });
                await expect(hook.getCurrent().actions?.acquireLease?.()).rejects.toMatchObject({ code: 'action_disabled' });
                expect(seen).toEqual([]);
            } else {
                await act(async () => { await hook.getCurrent().actions?.acquireLease?.(); });
                expect(hook.getCurrent().viewModel?.lease.state).toBe('held-by-me');
                if (mode === 'later-disabled') {
                    await expect(hook.getCurrent().actions?.releaseLease?.()).rejects.toMatchObject({ code: 'action_disabled' });
                    expect(seen).toEqual([RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT, 'simulator.lease.acquire']);
                } else {
                    await act(async () => { await hook.getCurrent().actions?.releaseLease?.(); });
                    expect(hook.getCurrent().viewModel?.lease.state).toBe('available');
                    expect(seen).toEqual([RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT, 'simulator.lease.acquire',
                        'simulator.lease.release']);
                }
            }
        } finally {
            await hook.unmount();
            storage.getState().applySettingsLocal({ actionsSettingsV1: originalSettings });
        }
    });

    it.each(['first load', 'after a device is listed'] as const)('exposes the Machine refusal on %s', async phase => {
        const refusal = { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Private inventory diagnostic',
            requestId: 'simulator-inventory', effectAttempted: false,
            failureCause: { phase: 'action.owner', errorClass: 'HttpStatusError', errorCode: 'forbidden', httpStatus: 403 },
        } as const;
        let inventoryDenied = phase === 'first load';
        network.setRpcResponder(async ({ method }) => {
            expect(method).toBe(RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT);
            return inventoryDenied ? refusal : { protocolVersion: 1, snapshot: {
                v: 1, machineId: 'daemon_1', generatedAt: Date.now(), refreshState: 'idle',
                resources: [availableResource], diagnostics: [],
            } };
        });
        const { useSimulatorPreviewSessionSurfaceRuntime } = await import('@/sync/domains/devices/simulator/useSimulatorPreviewRuntime');
        const hook = await renderHook(() => useSimulatorPreviewSessionSurfaceRuntime({
            machineId: 'daemon_1', serverId: home.id, viewerId: 'viewer_1', selectedSimulatorId: 'sim_1',
        }));
        try {
            if (phase === 'after a device is listed') {
                await vi.waitFor(() => expect(hook.getCurrent().viewModel?.resource).toEqual(availableResource));
                inventoryDenied = true;
                await act(async () => { await hook.getCurrent().actions?.refreshDevices?.(); });
            }
            await vi.waitFor(() => expect(hook.getCurrent().viewModel?.snapshotRefreshState).toBe('error'));
            if (phase === 'after a device is listed') expect(hook.getCurrent().viewModel?.resource).toEqual(availableResource);
            const { viewModel, actions } = hook.getCurrent();
            expect(viewModel).toMatchObject({ snapshotFailure: { ...refusal, error: refusal.errorCode } });
            if (!viewModel || !actions) throw new Error('Expected the Simulator viewer after the refused inventory refresh');
            const { SimulatorPreviewPane } = await import('../SimulatorPreviewPane');
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const screen = await renderScreen(<SimulatorPreviewPane viewModel={viewModel} actions={actions} testID="simulator-inventory" />);
            try {
                const cardTestID = phase === 'first load' ? 'simulator-inventory-picker-unavailable' : 'simulator-inventory-inventory-error';
                const card = screen.findAllByType(SurfaceStateCard as never).find(node => node.props.testID === cardTestID);
                expect(card?.props.diagnosticCode).toBe(refusal.errorCode);
                expect(card?.props.diagnosticDetail).toContain(refusal.requestId);
                expect(card?.props.diagnosticDetail).not.toContain(refusal.error);
            } finally {
                await screen.unmount();
            }
        } finally {
            await hook.unmount();
        }
    });
});

describe('useSimulatorPreviewLiveSurface', () => {
    it('shows a refused connection and reopens the picture on one press of Retry', async () => {
        const { useSimulatorPreviewLiveSurface } = await import('./useSimulatorPreviewLiveSurface');
        const { useMachineLiveStreamRelaySocket } = await import('@/components/stream/useMachineLiveStreamRelaySocket');
        const { SimulatorPreviewPane } = await import('../SimulatorPreviewPane');
        const fake = createSocket();
        const resolveSocket = vi.fn()
            .mockRejectedValueOnce(new Error('Connection refused'))
            .mockResolvedValueOnce(fake.socket);
        function Pane() {
            const relay = useMachineLiveStreamRelaySocket({ machineId: 'daemon_1', serverId: home.id,
                resolveSocket, disconnectTag: 'simulator-test' });
            const runtime = useSimulatorPreviewLiveSurface({
                runtime: { serverId: home.id, machineId: 'daemon_1', viewerId: 'viewer_1',
                    selectedSimulatorId: 'sim_1', resources, nowMs },
                relay: { ...relay, createStreamId },
            });
            return runtime.viewModel && <SimulatorPreviewPane viewModel={runtime.viewModel} actions={runtime.actions ?? {}} testID="simulator-retry" />;
        }
        const screen = await renderScreen(<Pane />);
        try {
            expect(screen.findByTestId('simulator-retry-stream-unavailable')).toBeTruthy();
            expect(screen.getTextContent()).toContain(t('errors.networkError'));
            await screen.pressByTestIdAsync('simulator-retry-stream-unavailable-action');
            await vi.waitFor(() => expect(daemonStarts).toHaveLength(1));
            await act(async () => fake.deliver(imageFrameEnvelope(daemonStarts[0]!.startRequest.streamId)));
            expect(screen.findByTestId('simulator-retry-stream-player-frame')).toBeTruthy();
            expect(resolveSocket).toHaveBeenCalledTimes(2);
        } finally {
            await screen.unmount();
        }
    });
    it('keeps an admitted pool viewer attached across empty discovery and a replacement socket', async () => {
        const fake = createSocket();
        const { useSimulatorPreviewLiveSurface } = await import('./useSimulatorPreviewLiveSurface');
        const { qualifyPooledSimulatorResourceIdV1 } = await import('@happier-dev/protocol/devices/simulator/v1');
        const { simulatorId, deviceId } = availableResource;
        const poolId = (id: string) => qualifyPooledSimulatorResourceIdV1(JSON.stringify(['install-1', 'fixture/pool', id]));
        const sourceId = poolId('source_1');
        const pooled = SimulatorDeviceResourceV1Schema.parse({ ...availableResource,
            simulatorId: poolId(simulatorId), deviceId: poolId(deviceId), capture: { ...availableResource.capture,
                sourceId }, pool: { displayName: 'Fixture Pool' },
        });
        let inventory = [pooled];
        let discoveryCount = 0;
        const leaseIntents: string[] = [];
        network.setRpcResponder(async ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT) {
                discoveryCount += 1;
                return { protocolVersion: 1, snapshot: { v: 1, machineId: 'daemon_1', generatedAt: Date.now(),
                    refreshState: 'idle', resources: inventory, diagnostics: [] } };
            }
            if (method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
                return DaemonMachineLiveStreamSourceAdmitResponseV1Schema.parse({ protocolVersion: 1, result: {
                    ok: true, sourceAdmission: { payload: { version: 1, machineId: 'daemon_1', installationId: 'install-1',
                        accountId: home.accountId, liveStreamSourceAdmission: { homeServerIdentityId: 'fixture-home',
                            actorAccountId: home.accountId, streamFamily: sourceId, sourceId, sourceOccurrenceId: 'fixture-occurrence' } },
                        proof: { version: 1, algorithm: 'ml-dsa-65', signature: 'A'.repeat(4412) } },
                } });
            }
            if (method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION) {
                const { event } = DaemonSimulatorPreviewActionRequestV1Schema.parse(payload);
                if (event.type !== 'simulator.lease.acquire' && event.type !== 'simulator.lease.release') throw new Error('Expected a user lease intent');
                expect(event).toMatchObject({ simulatorId: pooled.simulatorId, streamId: daemonStarts[0]?.startRequest.streamId, sourceId });
                leaseIntents.push(event.type);
                const now = Date.now();
                return { protocolVersion: 1, result: { v: 1, eventType: event.type, status: 'accepted', diagnostics: [],
                    ...(event.type === 'simulator.lease.acquire' ? { lease: { v: 1, streamId: event.streamId, sourceId,
                        leaseId: 'pool-input', holderId: event.viewerId, expiresAtMs: now + 30_000, acquiredAtMs: now,
                        mode: 'exclusive' } } : {}) } };
            }
            expect(method).toBe(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START);
            const start = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(payload);
            expect(start.startRequest.authorization?.payload).toMatchObject({ v: 2, viewerAccountId: home.accountId });
            daemonStarts.push(start);
            return { protocolVersion: 1, result: { ok: true, streamId: start.startRequest.streamId } };
        });
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const hook = await renderHook(({ selectedSimulatorId }) => useSimulatorPreviewLiveSurface({
            runtime: { machineId: 'daemon_1', serverId: home.id, viewerId: 'viewer_1', selectedSimulatorId },
            relay: { socket: fake.socket, createStreamId },
        }), { initialProps: { selectedSimulatorId: pooled.simulatorId } });
        try {
            await vi.waitFor(() => expect(daemonStarts).toHaveLength(1));
            const streamId = daemonStarts[0]!.startRequest.streamId;
            await act(async () => fake.deliver(imageFrameEnvelope(streamId)));
            expect(hook.getCurrent().viewModel?.stream.phase).toBe('playing');
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(discoveryCount).toBe(1);
            inventory = [];
            await act(async () => { await hook.getCurrent().actions?.refreshDevices?.(); });
            expect(discoveryCount).toBe(2);
            expect(hook.getCurrent().viewModel).toMatchObject({ resource: pooled, devices: [], stream: { phase: 'playing', streamId } });
            expect(daemonStarts).toHaveLength(1);
            expect(fake.sent.some(envelope => envelope.message.kind === 'control' && envelope.message.control.kind === 'stop')).toBe(false);
            await act(async () => { await hook.getCurrent().actions?.acquireLease?.(); });
            expect(hook.getCurrent().viewModel?.controls.canControl).toBe(true);
            await act(async () => { await hook.getCurrent().actions?.releaseLease?.(); });
            expect(hook.getCurrent().viewModel?.controls.canControl).toBe(false);
            expect(leaseIntents).toEqual(['simulator.lease.acquire', 'simulator.lease.release']);
            expect(discoveryCount).toBe(2);
            fake.setSocketId('');
            await hook.rerender({ selectedSimulatorId: pooled.simulatorId });
            expect(hook.getCurrent().viewModel).toMatchObject({
                resource: pooled, devices: [], stream: { phase: 'reconnecting', lastFrameUrl: 'data:image/jpeg;base64,AQID' },
            });
            expect(daemonStarts).toHaveLength(1);
            fake.setSocketId('replacement-viewer-socket');
            await hook.rerender({ selectedSimulatorId: pooled.simulatorId });
            await vi.waitFor(() => expect(daemonStarts).toHaveLength(2));
            const replacement = daemonStarts[1]!.startRequest;
            expect(replacement.viewerSocketId).toBe('replacement-viewer-socket');
            await act(async () => fake.deliver(imageFrameEnvelope(replacement.streamId, 2, 'replacement-viewer-socket')));
            expect(hook.getCurrent().viewModel).toMatchObject({ resource: pooled, stream: { phase: 'playing' } });
            await hook.rerender({ selectedSimulatorId: 'different-simulator' });
            expect(hook.getCurrent().viewModel).toMatchObject({ resource: null, devices: [] });
            expect(fake.sent).toContainEqual(expect.objectContaining({
                viewerSocketId: 'replacement-viewer-socket',
                message: { kind: 'control', control: expect.objectContaining({ kind: 'stop', streamId: replacement.streamId }) },
            }));
        } finally {
            await hook.unmount();
            vi.useRealTimers();
        }
    });

    it('lets go of control and shows that the device is off when it is switched off while the person uses it', async () => {
        const fake = createSocket();
        const { useSimulatorPreviewLiveSurface } = await import('./useSimulatorPreviewLiveSurface');
        const off = SimulatorDeviceResourceV1Schema.parse({ ...availableResource, state: 'stopped',
            supportedDeviceOperations: ['boot'], capture: { status: 'unavailable', reasonCode: 'device_stopped' } });
        let inventory = [availableResource];
        network.setRpcResponder(async ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT) return { protocolVersion: 1, snapshot: { v: 1,
                machineId: 'daemon_1', generatedAt: Date.now(), refreshState: 'idle', resources: inventory, diagnostics: [] } };
            if (method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION) {
                const { event } = DaemonSimulatorPreviewActionRequestV1Schema.parse(payload);
                if (event.type !== 'simulator.lease.acquire') throw new Error('Expected taking control');
                const now = Date.now();
                return { protocolVersion: 1, result: { v: 1, eventType: event.type, status: 'accepted', diagnostics: [],
                    lease: { v: 1, streamId: event.streamId, sourceId: 'source_1', leaseId: 'lease_1', holderId: event.viewerId,
                        expiresAtMs: now + 30_000, acquiredAtMs: now, mode: 'exclusive' } } };
            }
            const start = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(payload);
            daemonStarts.push(start);
            return { protocolVersion: 1, result: { ok: true, streamId: start.startRequest.streamId } };
        });
        const hook = await renderHook(() => useSimulatorPreviewLiveSurface({
            runtime: { machineId: 'daemon_1', serverId: home.id, viewerId: 'viewer_1', selectedSimulatorId: 'sim_1' },
            relay: { socket: fake.socket, createStreamId },
        }));
        try {
            await vi.waitFor(() => expect(daemonStarts).toHaveLength(1));
            const streamId = daemonStarts[0]!.startRequest.streamId;
            await act(async () => fake.deliver(imageFrameEnvelope(streamId)));
            await act(async () => { await hook.getCurrent().actions?.acquireLease?.(); });
            expect(hook.getCurrent().viewModel?.controls.canControl).toBe(true);
            inventory = [off];
            await act(async () => fake.deliver({ v: 1, sourceMachineId: 'daemon_1', targetMachineId: 'daemon_1',
                viewerSocketId: 'viewer-socket-1', message: { kind: 'control', control: { v: 1, streamId, kind: 'stop',
                    reasonCode: 'capture_stopped' } } }));
            expect(hook.getCurrent().viewModel).toMatchObject({ controls: { canControl: false }, lease: { state: expect.not.stringMatching('held-by-me') } });
            await vi.waitFor(() => expect(hook.getCurrent().viewModel?.devices).toEqual([
                expect.objectContaining({ simulatorId: 'sim_1', state: 'stopped', canBoot: true })]));
            expect(daemonStarts).toHaveLength(1);
        } finally { await hook.unmount(); }
    });

    it('ingests MJPEG frames and retains the same relay authorization across rerenders and subsequent frames', async () => {
        const fake = createSocket();
        const hook = await mount(fake.socket);
        expect(hook.getCurrent().selectedSimulatorId).toBe('sim_1');
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(daemonStarts, JSON.stringify({ player: hook.getCurrent().viewModel?.stream,
                grants: grantRequests, rpc: network.requests.map(request => request.method) })).toHaveLength(1);
        });
        const streamId = daemonStarts[0].startRequest.streamId;
        expect(grantRequests).toEqual([{ viewerSocketId: 'viewer-socket-1', streamId }]);
        expect(daemonStarts[0].startRequest.viewerSocketId).toBe('viewer-socket-1');
        expect(fake.listenerCount()).toBe(1);
        await act(async () => fake.deliver(imageFrameEnvelope(streamId)));
        expect(hook.getCurrent().viewModel?.stream).toMatchObject({ phase: 'playing', lastFrameUrl: 'data:image/jpeg;base64,AQID' });
        await hook.rerender();
        await act(async () => fake.deliver(imageFrameEnvelope(streamId, 2)));
        await flushHookEffects();
        expect(hook.getCurrent().viewModel?.stream.phase).toBe('playing');
        expect(grantRequests).toHaveLength(1);
        expect(daemonStarts).toHaveLength(1);
        expect(fake.listenerCount()).toBe(1);
        await hook.unmount();
        expect(fake.listenerCount()).toBe(0);
        expect(fake.sent.some(envelope => envelope.message.kind === 'control' && envelope.message.control.kind === 'stop')).toBe(true);
    });
    it('reopens the relay stream when the person asks to retry the preview', async () => {
        const fake = createSocket();
        const hook = await mount(fake.socket);
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(daemonStarts).toHaveLength(1);
        });
        await act(async () => { await hook.getCurrent().actions?.openStream?.(); });
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(daemonStarts).toHaveLength(2);
        });
        await hook.unmount();
    });
    it('offers only the visible Retry command and sends agent and pressed recovery through the relay owner', async () => {
        await loadSyncSingletonForTests();
        const fixture = await createPlainArtifactHomeFixture(home.serverUrl, {
            accountId: home.accountId, currentAccount: true, serverFeatures: features(),
            handleRequest: async (path, init) => await network.request(new URL(path, home.serverUrl), init) ?? null,
        });
        storage.getState().applyMachines([createMachineFixture({ id: 'daemon_1', storageMode: 'plain', activeAt: Date.now() })]);
        try {
            const fake = createSocket();
            const { useSimulatorPreviewLiveSurface } = await import('./useSimulatorPreviewLiveSurface');
            const { SimulatorPreviewPane } = await import('../SimulatorPreviewPane');
            const { SimulatorStreamView } = await import('../SimulatorStreamView');
            function Stream() {
                const preview = useSimulatorPreviewLiveSurface({
                    runtime: { serverId: home.id, viewerId: 'viewer_1', selectedSimulatorId: 'sim_1', resources, nowMs },
                    relay: { socket: fake.socket, createStreamId },
                });
                const model = preview.viewModel;
                return model && preview.actions ? <SimulatorPreviewPane viewModel={model}
                    actions={preview.actions} testID="command-preview" /> : null;
            }
            const screen = await renderMountedCurrentUiContext(<Stream />);
            try {
                const executor = createDefaultActionExecutor();
                const context = { surface: 'agent', authority: 'present_user' } as const;
                const commands = async () => {
                    const result = await executor.execute('ui.current_context.read', {}, context);
                    if (!result.ok) throw new Error('Current context unavailable');
                    return CurrentUiContextSnapshotV1Schema.parse(result.result).commands;
                };
                const stop = async () => act(async () => fake.deliver({
                    v: 1, sourceMachineId: 'daemon_1', targetMachineId: 'daemon_1', viewerSocketId: 'viewer-socket-1',
                    message: { kind: 'control', control: { v: 1, streamId: daemonStarts.at(-1)!.startRequest.streamId,
                        kind: 'stop', reasonCode: 'capture_stopped' } },
                }));
                const baseTitles = [t('simulatorPreview.viewer.tools'), t('simulatorPreview.viewer.more'),
                    `${t('simulatorPreview.viewer.switchDevice')}: iPhone 16`];
                const inventory = async (...titles: string[]) => expect((await commands()).map(command => command.title).sort())
                    .toEqual([...baseTitles, ...titles].sort());
                await vi.waitFor(() => expect(daemonStarts).toHaveLength(1));
                expect((await commands()).map(command => command.title).sort()).toEqual([
                    t('simulatorPreview.viewer.tools'), `${t('simulatorPreview.viewer.switchDevice')}: iPhone 16`,
                ].sort());
                await act(async () => screen.findHostByTestId('command-preview')!.props.onLayout({
                    nativeEvent: { layout: { width: 350, height: 700, x: 0, y: 0 } },
                }));
                await inventory();
                await stop();
                await vi.waitFor(() => {
                    const stream = screen.findAllByType(SimulatorStreamView)[0];
                    expect(screen.findHostByTestId('command-preview-stream-stopped-action'), JSON.stringify({
                        phase: stream?.props.playerState.phase, capture: stream?.props.resource.capture.status,
                        canWatch: stream?.props.controls.canWatch, onRetry: typeof stream?.props.onRetry,
                        toolsCovered: screen.findHostByTestId('command-preview-sidebands') !== null,
                    })).toBeTruthy();
                });
                await inventory(t('common.retry'));
                const retry = (await commands()).find(command => command.title === t('common.retry'))!;
                await screen.pressByTestIdAsync('command-preview-bar-tools');
                expect((await commands()).map(command => command.title).sort()).toEqual([
                    t('simulatorPreview.viewer.closeTools'), t('simulatorPreview.viewer.more'),
                    `${t('simulatorPreview.viewer.switchDevice')}: iPhone 16`,
                ].sort());
                await act(async () => { expect(await executor.execute('ui.current_context.command.invoke', { commandId: retry.id }, context))
                    .toMatchObject({ ok: false }); });
                expect(daemonStarts).toHaveLength(1);
                await screen.pressByTestIdAsync('command-preview-sidebands-close');
                await inventory(t('common.retry'));
                const visibleRetry = (await commands()).find(command => command.title === t('common.retry'))!;
                await act(async () => { expect(await executor.execute('ui.current_context.command.invoke', { commandId: visibleRetry.id }, context)).toMatchObject({ ok: true }); });
                await vi.waitFor(() => expect(daemonStarts).toHaveLength(2));
                await inventory();
                await act(async () => { expect(await executor.execute('ui.current_context.command.invoke', { commandId: visibleRetry.id }, context))
                    .toMatchObject({ ok: false }); });
                expect(daemonStarts).toHaveLength(2);
                await stop();
                await screen.pressByTestIdAsync('command-preview-stream-stopped-action');
                await vi.waitFor(() => expect(daemonStarts).toHaveLength(3));
                await inventory();
            } finally { await screen.unmount(); }
        } finally { await fixture.dispose(); }
    });
    it('keeps the runtime additive without a relay socket', async () => {
        const hook = await mount();
        expect(hook.getCurrent().selectedSimulatorId).toBe('sim_1');
        expect(hook.getCurrent().viewModel?.stream.lastFrameUrl).toBeUndefined();
        expect(grantRequests).toEqual([]);
        expect(daemonStarts).toEqual([]);
    });
    it('fails closed visibly before granting or subscribing when the viewer socket id is empty', async () => {
        const fake = createSocket('');
        const hook = await mount(fake.socket);
        expect(fake.listenerCount()).toBe(0);
        expect(grantRequests).toEqual([]);
        expect(daemonStarts).toEqual([]);
        expect(hook.getCurrent().viewModel?.stream).toMatchObject({ phase: 'error', diagnostic: { reasonCode: 'viewer_unreachable' } });
        expect(hook.getCurrent().viewModel?.availability).toEqual({ state: 'unavailable', reasonCode: 'viewer_unreachable' });
        expect(hook.getCurrent().viewModel?.controls.canWatch).toBe(false);
    });
});
