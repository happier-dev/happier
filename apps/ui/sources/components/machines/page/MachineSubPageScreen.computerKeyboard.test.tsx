// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { MachineLiveStreamRelayEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const probe = vi.hoisted(() => ({
    rpc: vi.fn(), width: 390, height: 844, finger: true,
    streams: [] as string[], sent: [] as unknown[], deliver: new Set<(envelope: unknown) => void>(),
}));
vi.hoisted(() => Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: /coarse|hover: none/.test(query) ? probe.finger : /fine|hover: hover/.test(query) ? !probe.finger : false,
    media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
}) }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => ({ id: 'keyboard-machine', serverId: 'srv_machine_keyboard', page: 'computer' }),
}).module);
vi.mock('react-native', async () => {
    const ReactModule = await import('react');
    const { createMeasuredImageMock, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const size = () => ({ width: probe.width, height: probe.height, scale: 1, fontScale: 1 });
    return createReactNativeWebMock({
        useWindowDimensions: size,
        Dimensions: { get: size, addEventListener: () => ({ remove: () => {} }) },
        Image: createMeasuredImageMock({ width: 800, height: 600 }),
        // The browser's own focus: focusing or blurring the host input tells it so.
        TextInput: ReactModule.forwardRef<unknown, Record<string, unknown>>(function HostTextInput(props, ref) {
            const latest = ReactModule.useRef(props);
            latest.current = props;
            ReactModule.useImperativeHandle(ref, () => ({
                focus: () => (latest.current.onFocus as (() => void) | undefined)?.(),
                blur: () => (latest.current.onBlur as (() => void) | undefined)?.(),
                setNativeProps: () => {},
            }), []);
            return ReactModule.createElement('TextInput', props);
        }),
    });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(probe.rpc));
// The relay's network socket and its admission at the Home; the stream, player and viewer above them stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket', () => ({
    resolveServerScopedMachineLiveStreamRelaySocket: async ({ machineId }: { machineId: string }) => ({
        scopeUserId: 'owner', viewerId: 'owner', machineId, socketId: 'viewer', onSocketIdChange: () => () => {},
        sendEnvelope: (envelope: unknown) => { probe.sent.push(envelope); },
        onEnvelope: (listener: (envelope: unknown) => void) => { probe.deliver.add(listener); return () => { probe.deliver.delete(listener); }; },
        disconnect: async () => {},
    }),
}));
vi.mock('@/sync/domains/machines/peer/mediation/stream/relayClient', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/machines/peer/mediation/stream/relayClient')>(),
    openMachineLiveStreamRelayClient: async ({ streamId }: { streamId: string }) => { probe.streams.push(streamId); return { ok: true, streamId }; },
}));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { MachineSubPageScreen } = await import('./MachineSubPageScreen');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');

afterEach(() => {
    standardCleanup();
    probe.rpc.mockReset();
    probe.streams.length = 0;
    probe.sent.length = 0;
    probe.deliver.clear();
});

/** The Machine's own Computer page, its shared window playing while the person has control of it. */
async function openControlledComputer() {
    const serverId = 'srv_machine_keyboard';
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-keyboard.example.test', serverIdentityId: serverId, accountId: 'owner' });
    onTestFinished(() => connection.dispose());
    const machine = createMachineFixture({ id: 'keyboard-machine', active: true, activeAt: Date.now(), storageMode: 'plain' });
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, machines: { [machine.id]: machine },
        machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    await publishMachineInventoryForTest({ serverId: connection.serverId, accountId: 'owner' }, [machine]);
    const target = { kind: 'window', displayId: ':77', pid: 123, windowId: 456 } as const;
    const grants = { capture: 'granted', input: 'granted' };
    let controller: 'human' | 'agent' = 'human';
    probe.rpc.mockImplementation(async ({ payload }) => {
        const answer = (result: unknown) => ({ protocolVersion: 1, result });
        switch (payload?.actionId) {
            case 'computer.target.get': return answer({ consentGranted: true, access: 'use', selectedTarget: target, sourceId: 'computer:1',
                approvalDisplay: { machineDisplayName: 'Studio', requiresTargetSelection: false, target: { kind: 'window', title: 'Editor' } } });
            case 'computer.control.status': return answer({ target, sourceId: 'computer:1', controller,
                controlEpoch: controller === 'human' ? 1 : 2, stopping: false, uncertain: false, grants });
            case 'computer.control.handBack': controller = 'agent'; return answer({ status: 'dispatched', target, sourceId: 'computer:1' });
            default: return new Promise(() => {});
        }
    });
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}><MachineSubPageScreen /></AuthProvider>);
    onTestFinished(() => screen.unmount());
    await act(async () => { await vi.waitFor(() => expect(probe.streams).toHaveLength(1)); });
    const frame: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: machine.id, targetMachineId: machine.id, viewerSocketId: 'viewer',
        message: { kind: 'frame', frame: { v: 1, streamId: probe.streams[0]!, sequence: 1, timestampMs: 1000, codecId: 'image.frame.v1',
            payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3 } } };
    await act(async () => { for (const listener of probe.deliver) listener(frame); });
    await act(async () => { await vi.waitFor(() => expect(screen.findHostByTestId('machine-computer-screen-picture')).not.toBeNull()); });
    let stage = screen.findHostByTestId('machine-computer-screen-picture')?.parent ?? null;
    while (stage && (typeof stage.type !== 'string' || typeof stage.props.onLayout !== 'function')) stage = stage.parent;
    await act(async () => stage!.props.onLayout({ nativeEvent: { layout: { width: probe.width - 32, height: 260 } } }));
    return screen;
}

it('lets the person in control type into the Machine’s computer from a phone, until they hand back', async () => {
    Object.assign(probe, { width: 390, height: 844, finger: true });
    const screen = await openControlledComputer();
    const bar = 'machine-computer-screen-input-controls';
    expect(screen.findByTestId(`${bar}-surface-hand-back`)).not.toBeNull();
    const button = () => screen.findByTestId(`${bar}-keyboard`);
    expect(button()?.props.accessibilityLabel).toBe('browserPresence.interaction.showKeyboard');

    await screen.pressByTestIdAsync(`${bar}-keyboard`);
    expect(button()?.props.accessibilityLabel).toBe('browserPresence.remoteControls.hideKeyboard');
    await act(async () => screen.findByTestId('machine-computer-screen-input-keyboard-sentinel')!.props.onChangeText('\u200bhi'));
    expect(probe.sent).toContainEqual(expect.objectContaining({ message: { kind: 'sideband_control',
        control: expect.objectContaining({ sourceId: 'computer:1', kind: 'keyboard_text', text: 'hi' }) } }));
    await screen.pressByTestIdAsync(`${bar}-keyboard`);
    expect(button()?.props.accessibilityLabel).toBe('browserPresence.interaction.showKeyboard');

    await screen.pressByTestIdAsync(`${bar}-surface-hand-back`);
    await act(async () => { await vi.waitFor(() => expect(button()).toBeNull()); });
});

it.each([
    { device: 'a desktop with a mouse', width: 1440, height: 900, finger: false },
    { device: 'a tablet', width: 1024, height: 1366, finger: true },
])('keeps the Machine’s computer without a keyboard button on $device', async ({ width, height, finger }) => {
    Object.assign(probe, { width, height, finger });
    const screen = await openControlledComputer();
    expect(screen.findByTestId('machine-computer-screen-input')).not.toBeNull();
    expect(screen.findHostByTestId('machine-computer-screen-input-controls') != null).toBe(finger);
    expect(screen.findByTestId('machine-computer-screen-input-controls-keyboard')).toBeNull();
});
