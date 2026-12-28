import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { PhoneFloatingChromeFixture } from '@/dev/testkit/fixtures/phoneFloatingChromeFixture';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import type { SimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/types';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';

import { SimulatorPreviewPane } from './SimulatorPreviewPane';

// The web build's own renderer: the platform file the bundler picks in a browser.
vi.mock('@/components/stream/renderers/AvccWebCodecsRenderer', () => import('@/components/stream/renderers/AvccWebCodecsRenderer.web'));
vi.mock('react-native', async () => {
    const { createMeasuredImageMock, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Image: createMeasuredImageMock({ width: 1440, height: 720 }) });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => {
        if (params && typeof params === 'object' && 'reasonCode' in params) {
            return `${key}:${String(params.reasonCode)}`;
        }
        return key;
    } });
});

function typeName(type: unknown): string {
    if (typeof type === 'string') return type;
    if (typeof type === 'function') {
        const named = type as { displayName?: string; name?: string };
        return named.displayName ?? named.name ?? '';
    }
    return '';
}

function selectedViewModel(overrides: Partial<SimulatorPreviewViewModel> = {}): SimulatorPreviewViewModel {
    return {
        kind: 'selected',
        viewerId: 'viewer_1',
        devices: [
            { simulatorId: 'sim_1', label: 'iPhone 16', platformLabel: 'iOS', selected: true, state: 'running', canBoot: false, availability: { state: 'available' } },
            { simulatorId: 'sim_2', label: 'Pixel 9', platformLabel: 'Android', selected: false, state: 'running', canBoot: false, availability: { state: 'available' } },
            { simulatorId: 'avd_3', label: 'Pixel Tablet', platformLabel: 'Android', selected: false, state: 'stopped', canBoot: true, availability: { state: 'unavailable' } },
        ],
        selectedSimulatorId: 'sim_1',
        resource: {
            v: 1,
            simulatorId: 'sim_1',
            platform: 'ios',
            deviceId: 'device_1',
            displayName: 'iPhone 16',
            capture: { status: 'available', sourceId: 'source_1', supportedCodecs: ['image.mjpeg'], inputMode: 'exclusive' },
        },
        stream: {
            phase: 'playing',
            selectedCodec: 'image.mjpeg',
            activeRenderer: 'mjpeg',
            lastFrameUrl: 'data:image/jpeg;base64,AQID',
            decodedFrames: 1,
            droppedFrames: 0,
            bufferedBytes: 0,
        },
        codec: { selected: 'image.mjpeg' },
        lease: { state: 'held-by-me', leaseId: 'lease_1' },
        activeLease: null,
        controls: {
            canWatch: true,
            canControl: true,
            canRequestKeyframe: false,
            canSetQuality: false,
            canSetFps: false,
            canSetScale: false,
            supportedInputKinds: ['tap', 'hardware_button'],
            hardwareButtons: ['home'],
            deviceOperations: ['screenshot', 'hardware', 'power_off'],
        },
        sidebands: {},
        diagnostics: [],
        availability: { state: 'available' },
        ...overrides,
    };
}

async function renderPane(viewModel: SimulatorPreviewViewModel, actions: Record<string, unknown> = {}, sessionId?: string) {
    return renderScreen(<SimulatorPreviewPane viewModel={viewModel} actions={actions} sessionId={sessionId} testID="simulator-preview" />);
}

describe('SimulatorPreviewPane', () => {
    it('ends above the Voice bar that floats over the phone tab bar', async () => {
        const screen = await renderScreen(<PhoneFloatingChromeFixture bar={56} voice={70}>
            <SimulatorPreviewPane viewModel={selectedViewModel()} actions={{}} testID="simulator-preview" />
        </PhoneFloatingChromeFixture>);
        expect(StyleSheet.flatten(screen.findHostByTestId('simulator-preview')!.props.style).paddingBottom).toBe(126);
    });

    it('qualifies retained devices after a failed inventory read without replacing the playing stream', async () => {
        const { selectSimulatorPreviewViewModel } = await import('@/sync/domains/devices/simulator/selectors');
        const { createSimulatorPreviewDaemonState, applySimulatorPreviewDaemonSnapshot } = await import('@/sync/domains/devices/simulator/runtimeState');
        const healthy = selectedViewModel();
        const loaded = applySimulatorPreviewDaemonSnapshot(createSimulatorPreviewDaemonState(), {
            v: 1, machineId: 'machine_1', generatedAt: 1, refreshState: 'idle',
            resources: [healthy.resource!], diagnostics: [],
        });
        const select = (state: typeof loaded) => selectSimulatorPreviewViewModel({
            resources: state.resources ?? [], snapshotState: state, viewerId: 'viewer_1',
            selectedSimulatorId: 'sim_1', playerStatesBySimulatorId: { sim_1: healthy.stream }, nowMs: 1,
        });
        const screen = await renderPane(select(loaded));
        const player = screen.findByTestId('simulator-preview-stream-player');
        expect(player).toBeTruthy();
        expect(screen.findHostByTestId('simulator-preview-inventory-error')).toBeNull();

        const failed = applySimulatorPreviewDaemonSnapshot(loaded, {
            v: 1, machineId: 'machine_1', generatedAt: 2, refreshState: 'error',
            resources: [], diagnostics: [],
        });
        await screen.update(<SimulatorPreviewPane viewModel={select(failed)} actions={{}} testID="simulator-preview" />);
        expect(screen.findHostByTestId('simulator-preview-inventory-error')).toBeTruthy();
        expect(screen.findByTestId('simulator-preview-stream-player')).toBe(player);
        expect(screen.findByTestId('simulator-preview-stream-player-frame')?.props.source).toEqual({ uri: healthy.stream.lastFrameUrl });

        const recovered = applySimulatorPreviewDaemonSnapshot(failed, {
            v: 1, machineId: 'machine_1', generatedAt: 3, refreshState: 'idle',
            resources: [healthy.resource!], diagnostics: [],
        });
        await screen.update(<SimulatorPreviewPane viewModel={select(recovered)} actions={{}} testID="simulator-preview" />);
        expect(screen.findHostByTestId('simulator-preview-inventory-error')).toBeNull();
        expect(screen.findByTestId('simulator-preview-stream-player')).toBe(player);
    });

    it('stays detect→launch: no free-URL, address or arbitrary-target input anywhere in the pane', async () => {
        const screen = await renderPane(selectedViewModel(), { selectDevice: vi.fn() });

        // Targets come only from detected devices (standing detect→launch design constraint, D4).
        expect(screen.findAll((node) => /TextInput/i.test(typeName(node.type)))).toEqual([]);
        expect(screen.findAll((node) => {
            const props = node.props ?? {};
            const role = typeof props.accessibilityRole === 'string' ? props.accessibilityRole : '';
            const id = typeof props.testID === 'string' ? props.testID : '';
            return role === 'search' || /address|url|location-bar/i.test(id);
        })).toEqual([]);
    });

    it('explains an empty Machine with one cause instead of a blank pane', async () => {
        const screen = await renderPane({
            ...selectedViewModel(),
            kind: 'empty',
            devices: [],
            selectedSimulatorId: null,
            resource: null,
            availability: { state: 'unavailable', reasonCode: 'no_simulator_devices' },
        });

        expect(screen.findByTestId('simulator-preview-picker-empty')).toBeTruthy();
        expect(screen.findByTestId('simulator-preview-bar')).toBeNull();
    });

    it('lists running devices with their platform and opens the one pressed', async () => {
        const selectDevice = vi.fn();
        const screen = await renderPane({
            ...selectedViewModel(),
            kind: 'empty',
            selectedSimulatorId: null,
            resource: null,
        }, { selectDevice });

        await screen.pressByTestIdAsync('simulator-preview-picker-device:sim_2');
        expect(selectDevice).toHaveBeenCalledWith('sim_2');
    });

    it('names the device in the bar, keeps the last picture while reconnecting, and keeps tools on demand', async () => {
        const requestSideband = vi.fn();
        const screen = await renderPane(selectedViewModel({
            stream: {
                phase: 'reconnecting',
                selectedCodec: 'image.mjpeg',
                activeRenderer: 'mjpeg',
                lastFrameUrl: 'data:image/jpeg;base64,AQID',
                decodedFrames: 1,
                droppedFrames: 0,
                bufferedBytes: 0,
                diagnostic: { reasonCode: 'socket_reconnect' },
            },
            sidebands: {
                logs: { v: 1, simulatorId: 'sim_1', emittedAtMs: 1_100, kind: 'logs', level: 'info', message: 'booted' },
            },
            diagnostics: [{ severity: 'info', reasonCode: 'socket_reconnect' }],
        }), { requestSideband, sendControl: vi.fn() });

        expect(screen.findByTestId('simulator-preview-bar-title')?.props.children).toBe('iPhone 16');
        // The reconnect is said once, over the held picture; the bar adds no second copy and no Take control.
        expect(screen.findByTestId('simulator-preview-bar-status')).toBeNull();
        expect(screen.findByTestId('simulator-preview-stream-player-frame')?.props.source).toEqual({ uri: 'data:image/jpeg;base64,AQID' });
        expect(screen.findByTestId('simulator-preview-stream-held-scrim')).toBeTruthy();
        expect(screen.findByTestId('simulator-preview-input-capture')).toBeTruthy();
        expect(screen.findByTestId('simulator-preview-toolbar-button-home')).toBeTruthy();
        expect(screen.findByTestId('simulator-preview-sidebands')).toBeNull();

        await screen.pressByTestIdAsync('simulator-preview-bar-tools');
        expect(screen.findByTestId('simulator-preview-sidebands-capture_health')).toBeTruthy();
        expect(screen.findByTestId('simulator-preview-sidebands-logs')).toBeTruthy();
        await screen.pressByTestIdAsync('simulator-preview-sidebands-refresh:capture_health');
        expect(requestSideband).toHaveBeenCalledWith('capture_health');
        await screen.pressByTestIdAsync('simulator-preview-sidebands-close');
        expect(screen.findByTestId('simulator-preview-sidebands')).toBeNull();
    });

    it('keeps one owner per control: control in the bar, device actions on the rail, presets in Tools', async () => {
        const actions = { requestKeyframe: vi.fn(), lowerQuality: vi.fn(), releaseLease: vi.fn() };
        const screen = await renderPane(selectedViewModel({
            controls: { ...selectedViewModel().controls, canRequestKeyframe: true, canSetQuality: true },
        }), actions);

        expect(screen.findAll((node) => (
            typeof node.type === 'string' && node.props?.children === 'streamPlayer.controls.controlling'
        ))).toHaveLength(1);
        await screen.pressByTestIdAsync('simulator-preview-bar-release-lease');
        expect(actions.releaseLease).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('simulator-preview-toolbar-request-keyframe');
        expect(actions.requestKeyframe).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('simulator-preview-sidebands-lower-quality')).toBeNull();
        await screen.pressByTestIdAsync('simulator-preview-bar-tools');
        await screen.pressByTestIdAsync('simulator-preview-sidebands-lower-quality');
        expect(actions.lowerQuality).toHaveBeenCalledTimes(1);
    });

    it('shows one permission refusal when the viewer repeats a refused quality change', async () => {
        const { Modal } = await import('@/modal');
        const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        let dismiss = () => {};
        const alert = vi.spyOn(Modal, 'alertAsync').mockImplementation(() => new Promise(resolve => { dismiss = resolve; }));
        const lowerQuality = vi.fn(async () => {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
        });
        try {
            const screen = await renderPane(selectedViewModel({
                controls: { ...selectedViewModel().controls, canSetQuality: true },
            }), { lowerQuality });
            await screen.pressByTestIdAsync('simulator-preview-bar-tools');
            await screen.pressByTestIdAsync('simulator-preview-sidebands-lower-quality');
            await screen.pressByTestIdAsync('simulator-preview-sidebands-lower-quality');
            expect(lowerQuality).toHaveBeenCalledTimes(2);
            expect(alert).toHaveBeenCalledTimes(1);
            expect(alert.mock.calls[0]?.[1]).toBe('errors.permissionDenied');
            await act(async () => { dismiss(); });
            await screen.pressByTestIdAsync('simulator-preview-sidebands-lower-quality');
            expect(alert).toHaveBeenCalledTimes(2);
        } finally {
            dismiss();
            alert.mockRestore();
        }
    });

    it('offers a retry on a failed stream and none on a capture setup problem', async () => {
        const openStream = vi.fn();
        const failed = await renderPane(selectedViewModel({
            stream: {
                phase: 'error',
                selectedCodec: 'image.mjpeg',
                activeRenderer: null,
                decodedFrames: 0,
                droppedFrames: 0,
                bufferedBytes: 0,
                diagnostic: { reasonCode: 'stream_failed' },
            },
        }), { openStream });
        expect(failed.findByTestId('simulator-preview-stream-unavailable')).toBeTruthy();
        expect(failed.findByTestId('simulator-preview-stream-player-frame')).toBeNull();
        await failed.pressByTestIdAsync('simulator-preview-stream-unavailable-action');
        expect(openStream).toHaveBeenCalledTimes(1);

        const setup = await renderPane(selectedViewModel({
            resource: {
                ...selectedViewModel().resource!,
                capture: { status: 'unavailable', sourceId: 'source_1', reasonCode: 'capture_unavailable' },
            },
            controls: { ...selectedViewModel().controls, canWatch: false, canControl: false },
        }), { openStream });
        expect(setup.findByTestId('simulator-preview-stream-unavailable')).toBeTruthy();
        expect(setup.findByTestId('simulator-preview-stream-unavailable-action')).toBeNull();
        // A device that cannot be watched never reads as live and offers no control to take.
        expect(setup.findByTestId('simulator-preview-bar-status')).toBeNull();
        expect(setup.findByTestId('simulator-preview-bar-acquire-lease')).toBeNull();
    });
    it('starts a stopped device from discovery and opens it once it boots', async () => {
        const runDeviceOperation = vi.fn(async () => ({ ok: true as const, device: { ...selectedViewModel().resource!, simulatorId: 'emulator-5554' } }));
        const selectDevice = vi.fn();
        const refreshDevices = vi.fn(async () => {});
        const screen = await renderPane({ ...selectedViewModel(), kind: 'empty', selectedSimulatorId: null, resource: null },
            { runDeviceOperation, selectDevice, refreshDevices });

        await screen.pressByTestIdAsync('simulator-preview-picker-start:avd_3');
        expect(runDeviceOperation).toHaveBeenCalledWith('avd_3', { operation: 'boot' });
        expect(selectDevice).toHaveBeenCalledWith('emulator-5554');
        expect(refreshDevices).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['android_emulator_acceleration_unavailable', 'simulatorPreview.device.emulatorAccelerationUnavailable'],
        ['android_emulator_exited', 'simulatorPreview.device.emulatorExited'],
    ])('says what to do when Start ends with %s', async (errorCode, body) => {
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
        try {
            const selectDevice = vi.fn();
            const screen = await renderPane({ ...selectedViewModel(), kind: 'empty', selectedSimulatorId: null, resource: null },
                { runDeviceOperation: vi.fn(async () => ({ ok: false as const, errorCode, step: 'boot' })), selectDevice });
            await screen.pressByTestIdAsync('simulator-preview-picker-start:avd_3');
            expect(alert.mock.calls[0]?.[1]).toBe(body);
            expect(selectDevice).not.toHaveBeenCalled();
        } finally {
            alert.mockRestore();
        }
    });

    it('shows the native Launch reason and exposes its operation and exit code', async () => {
        const { Modal } = await import('@/modal');
        const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
        try {
            const base = selectedViewModel();
            const failure = { ok: false as const, errorCode: 'simulator_tool_failed', step: 'app_launch',
                exitCode: 14, nativeErrorText: 'The application is not installed.' };
            const screen = await renderPane({
                ...base,
                resource: { ...base.resource!, appId: 'example.app' },
                controls: { ...base.controls, deviceOperations: ['app_launch'] },
            }, { runDeviceOperation: async () => {
                throw createActionExecuteFailureError({ ...failure, error: failure.errorCode, details: failure });
            } });
            await screen.pressByTestIdAsync('simulator-preview-bar-tools');
            await screen.pressByTestIdAsync('simulator-preview-sidebands-app-launch');
            expect(alert.mock.calls[0]?.[1]).toBe(failure.nativeErrorText);
            await alert.mock.calls[0]?.[2]?.find(button => button.text === 'approvals.technicalDetails')?.onPress?.();
            expect(alert.mock.calls[1]?.[1]).toContain('app_launch');
            expect(alert.mock.calls[1]?.[1]).toContain('14');
        } finally {
            alert.mockRestore();
        }
    });

    it('keeps the stopped device chosen when switching it off gives it another id', async () => {
        const { useSimulatorPreview } = await import('@/sync/domains/devices/simulator/useSimulatorPreview');
        const base = selectedViewModel().resource!;
        const android = (id: string, name: string, state: 'running' | 'stopped') => ({
            ...base, platform: 'android' as const, simulatorId: id, deviceId: id, displayName: name, state,
            supportedDeviceOperations: [state === 'running' ? 'power_off' as const : 'boot' as const],
        });
        const other = android('emulator-5554', 'Pixel 9', 'running');
        const running = android('emulator-5556', 'Pixel Tablet', 'running');
        const stopped = android('avd:tablet', 'Pixel Tablet', 'stopped');
        const shown: (string | null)[] = [];
        function Harness() {
            const [resources, setResources] = React.useState([other, running]);
            const { viewModel, actions } = useSimulatorPreview({
                resources, selectedSimulatorId: 'emulator-5556', viewerId: 'viewer_1',
                previewStatesBySimulatorId: {}, playerStatesBySimulatorId: {},
                api: {
                    listDevices: async () => setResources([other, stopped]),
                    executeDeviceOperation: async () => ({ ok: true as const, device: stopped }),
                },
            });
            shown.push(viewModel.selectedSimulatorId);
            return <SimulatorPreviewPane viewModel={viewModel} actions={actions} testID="simulator-preview" />;
        }
        const screen = await renderScreen(<Harness />);
        const menu = screen.findAll(node => node.type === DropdownMenu)[0]!;
        await act(async () => { menu.props.onSelect('power-off'); });
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(shown.at(-1)).toBe('avd:tablet');
        expect(shown).not.toContain('emulator-5554');
    });

    it('offers Start on the device that is open and switched off, and opens it once it boots', async () => {
        const selectDevice = vi.fn();
        const runDeviceOperation = vi.fn(async () => ({ ok: true as const, device: { ...selectedViewModel().resource!, simulatorId: 'sim_3' } }));
        const base = selectedViewModel();
        const screen = await renderPane(selectedViewModel({
            devices: [base.devices[2]!], selectedSimulatorId: 'avd_3',
            resource: { ...base.resource!, simulatorId: 'avd_3', state: 'stopped', supportedDeviceOperations: ['boot'],
                capture: { status: 'unavailable', sourceId: 'source_1', reasonCode: 'android_emulator_unavailable' } },
            controls: { ...base.controls, canWatch: false, canControl: false },
        }), { selectDevice, runDeviceOperation });
        expect(screen.findByTestId('simulator-preview-stream-unavailable')).toBeNull();
        await screen.pressByTestIdAsync('simulator-preview-stream-off-action');
        expect(runDeviceOperation).toHaveBeenCalledWith('avd_3', { operation: 'boot' });
        expect(selectDevice).toHaveBeenCalledWith('sim_3');
    });

    it('shows a typed screenshot refusal without displaying native diagnostic text', async () => {
        const { Modal, ModalProvider } = await import('@/modal');
        const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { createSimulatorPreviewApi } = await import('@/sync/domains/devices/simulator/api');
        const { useSimulatorPreview } = await import('@/sync/domains/devices/simulator/useSimulatorPreview');
        const model = selectedViewModel();
        const resources = [{ ...model.resource!, supportedDeviceOperations: ['screenshot' as const] }];
        const api = createSimulatorPreviewApi({ dispatch: async () => {}, executeDeviceOperationAction: async () => {
            throw createActionExecuteFailureError({
                ok: false, errorCode: 'action_forbidden', error: 'Private simulator path /private/sim-data',
                requestId: 'simulator-screenshot-refused', effectAttempted: false,
                failureCause: { phase: 'home.action.admission', errorClass: 'HttpStatusError', errorCode: 'forbidden', httpStatus: 403 },
            });
        } });
        function Probe() {
            const { actions } = useSimulatorPreview({ resources, viewerId: 'viewer_1', selectedSimulatorId: 'sim_1', api });
            return <SimulatorPreviewPane viewModel={model} actions={actions} sessionId="session_1" testID="simulator-preview" />;
        }
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
        try {
            const screen = await renderScreen(<ModalProvider><Probe /></ModalProvider>);
            await screen.pressByTestIdAsync('simulator-preview-toolbar-screenshot');
            expect(alert.mock.calls[0]?.[1]).toBe('errors.permissionDenied');
            const details = alert.mock.calls[0]?.[2]?.find(button => button.text === 'approvals.technicalDetails');
            expect(details).toBeDefined();
            details?.onPress?.();
            expect(alert.mock.calls[1]?.[1]).toContain('simulator-screenshot-refused');
            expect(alert.mock.calls[1]?.[1]).toContain('false');
            expect(alert.mock.calls[1]?.[1]).not.toContain('/private/sim-data');
        } finally {
            alert.mockRestore();
        }
    });

    it('takes a screenshot into the Session from the rail, and offers none without a Session', async () => {
        const runDeviceOperation = vi.fn(async () => ({ ok: true as const }));
        const withSession = await renderPane(selectedViewModel(), { runDeviceOperation }, 'session_1');
        await withSession.pressByTestIdAsync('simulator-preview-toolbar-screenshot');
        expect(runDeviceOperation).toHaveBeenCalledWith('sim_1', { operation: 'screenshot', sessionId: 'session_1' });

        const withoutSession = await renderPane(selectedViewModel(), { runDeviceOperation });
        expect(withoutSession.findByTestId('simulator-preview-toolbar-screenshot')).toBeNull();
    });

    it('keeps the device\'s own shape and takes touches on exactly that picture, also after it turns', async () => {
        type Frame = { displayWidth: number; displayHeight: number };
        let output: (frame: Frame) => void = () => { throw new Error('expected decoder output callback'); };
        vi.stubGlobal('VideoDecoder', class {
            constructor(init: { output: (frame: Frame) => void }) { output = init.output; }
            configure(): void {}
            decode(): void {}
            close(): void {}
        });
        vi.stubGlobal('EncodedVideoChunk', class {});
        try {
            const screen = await renderPane(selectedViewModel({
                stream: { ...selectedViewModel().stream, selectedCodec: 'h264.avcc', activeRenderer: 'webcodecs', lastFrameUrl: undefined,
                    // One decoder description, length-prefixed as the stream carries it.
                    avccChunks: [new Uint8Array([0, 0, 0, 5, 1, 1, 0x64, 0, 0x28])] },
            }));
            await act(async () => { screen.findByTestId('simulator-preview-stage')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 600, height: 500 } } }); });
            await flushHookEffects({ cycles: 2, turns: 2 });
            const boxes = () => ['simulator-preview-stream-picture', 'simulator-preview-input-picture'].map((id) => {
                const { left, top, width, height } = StyleSheet.flatten(screen.findByTestId(id)!.props.style);
                return { left, top, width, height };
            });
            await act(async () => output({ displayWidth: 720, displayHeight: 1440 }));
            expect(boxes()).toEqual([{ left: 175, top: 0, width: 250, height: 500 }, { left: 175, top: 0, width: 250, height: 500 }]);
            await act(async () => output({ displayWidth: 1440, displayHeight: 720 }));
            expect(boxes()).toEqual([{ left: 0, top: 100, width: 600, height: 300 }, { left: 0, top: 100, width: 600, height: 300 }]);
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it('fits the displayed picture and its touch area when a held landscape frame gives way to portrait', async () => {
        const landscape = selectedViewModel();
        const screen = await renderPane(landscape);
        const box = (id: string) => {
            const { left, top, width, height } = StyleSheet.flatten(screen.findByTestId(id)!.props.style);
            return { left, top, width, height };
        };
        const expectPictureAndTouchBoxes = (expected: ReturnType<typeof box>) => {
            expect(box('simulator-preview-stream-picture')).toEqual(expected);
            expect(box('simulator-preview-input-picture')).toEqual(expected);
        };
        const displayFrame = async (width: number, height: number) => {
            await act(async () => {
                screen.findHostByTestId('simulator-preview-stream-player-frame')!.props.onLoad?.({
                    nativeEvent: { source: { width, height } },
                });
            });
        };
        const update = (stream: SimulatorPreviewViewModel['stream']) => screen.update(
            <SimulatorPreviewPane viewModel={selectedViewModel({ stream })} actions={{}} testID="simulator-preview" />,
        );
        try {
            await act(async () => {
                screen.findByTestId('simulator-preview-stage')!.props.onLayout({
                    nativeEvent: { layout: { x: 0, y: 0, width: 600, height: 500 } },
                });
            });
            await displayFrame(1440, 720);
            const landscapeBox = { left: 0, top: 100, width: 600, height: 300 };
            expectPictureAndTouchBoxes(landscapeBox);
            await update({ ...landscape.stream, phase: 'reconnecting' });
            expect(screen.findByTestId('simulator-preview-stream-held')).toBeTruthy();
            expectPictureAndTouchBoxes(landscapeBox);
            await update({ ...landscape.stream, lastFrameUrl: 'data:image/jpeg;base64,BAUG' });
            await displayFrame(720, 1440);
            expectPictureAndTouchBoxes({ left: 175, top: 0, width: 250, height: 500 });
        } finally {
            await screen.unmount();
        }
    });

    it('says once, on the stage, when this browser cannot play the device video, with no retry that cannot help', async () => {
        vi.stubGlobal('VideoDecoder', undefined);
        try {
            const screen = await renderPane(selectedViewModel({
                stream: { ...selectedViewModel().stream, selectedCodec: 'h264.avcc', lastFrameUrl: undefined, avccChunks: [new Uint8Array([0, 0, 0, 1])] },
            }), { openStream: vi.fn() });
            // One cause, one place: the stage card names it; the bar carries no second copy.
            expect(screen.findByTestId('simulator-preview-bar-status')).toBeNull();
            expect(screen.findByTestId('simulator-preview-stream-unavailable')).toBeTruthy();
            expect(screen.findByTestId('simulator-preview-stream-unavailable-action')).toBeNull();
            expect(screen.findByTestId('simulator-preview-bar-acquire-lease')).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
