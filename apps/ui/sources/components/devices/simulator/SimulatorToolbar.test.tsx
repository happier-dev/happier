import * as React from 'react';
import { describe, expect, it, vi, type Mock } from 'vitest';

import { act } from 'react-test-renderer';
import { createDeferred, renderScreen } from '@/dev/testkit';
import type { ComponentProps } from 'react';
import type { SimulatorToolbar } from './SimulatorToolbar';
import type { SimulatorPreviewControls, SimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/types';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

const BASE_CONTROLS: SimulatorPreviewControls = {
    canWatch: true,
    canControl: false,
    canRequestKeyframe: false,
    canSetQuality: false,
    canSetFps: false,
    canSetScale: false,
    supportedInputKinds: ['tap'],
    hardwareButtons: ['home', 'back', 'recents'],
    deviceOperations: ['hardware', 'screenshot'],
};

function viewModel(controls: Partial<SimulatorPreviewControls>): SimulatorPreviewViewModel {
    return { selectedSimulatorId: 'sim_1', controls: { ...BASE_CONTROLS, ...controls } } as SimulatorPreviewViewModel;
}

async function renderRail(
    controls: Partial<SimulatorPreviewControls>,
    options: Readonly<{ actions?: Record<string, unknown>; sessionId?: string; run?: Mock; recording?: ComponentProps<typeof SimulatorToolbar>['recording'] }> = {},
) {
    const { SimulatorToolbar } = await import('./SimulatorToolbar');
    const run = options.run ?? vi.fn(async () => ({ ok: true }));
    const screen = await renderScreen(
        <SimulatorToolbar
            viewModel={viewModel(controls)}
            actions={options.actions ?? {}}
            operations={{ run }}
            sessionId={options.sessionId}
            recording={options.recording}
            testID="rail"
        />,
    );
    return { screen, run };
}

describe('SimulatorToolbar (device controls rail)', () => {
    it('presses the advertised hardware buttons through the hardware device operation, without needing input control', async () => {
        const { screen, run } = await renderRail({});

        await screen.pressByTestIdAsync('rail-button-home');
        await screen.pressByTestIdAsync('rail-button-recent');
        expect(run).toHaveBeenCalledWith('hardware:home', 'sim_1', { operation: 'hardware', button: 'home' });
        expect(run).toHaveBeenCalledWith('hardware:recents', 'sim_1', { operation: 'hardware', button: 'recents' });
    });

    it('shows only the buttons the producer advertises', async () => {
        const { screen } = await renderRail({ hardwareButtons: ['home'] });

        expect(screen.findByTestId('rail-button-home')).toBeTruthy();
        expect(screen.findByTestId('rail-button-back')).toBeNull();
        expect(screen.findByTestId('rail-button-recent')).toBeNull();
    });

    it('offers a screenshot only when the device takes it and there is a Session to land in', async () => {
        const withSession = await renderRail({}, { sessionId: 'session_1' });
        await withSession.screen.pressByTestIdAsync('rail-screenshot');
        expect(withSession.run).toHaveBeenCalledWith('screenshot', 'sim_1', { operation: 'screenshot', sessionId: 'session_1' });

        expect((await renderRail({})).screen.findByTestId('rail-screenshot')).toBeNull();
        expect((await renderRail({ deviceOperations: ['hardware'] }, { sessionId: 'session_1' })).screen.findByTestId('rail-screenshot')).toBeNull();
    });

    it('keeps an unsettled screenshot busy through a hardware operation', async () => {
        const { SimulatorToolbar } = await import('./SimulatorToolbar');
        const { useSimulatorDeviceOperation } = await import('./useSimulatorDeviceOperation');
        const screenshot = createDeferred<{ ok: true }>();
        const runDeviceOperation = vi.fn<NonNullable<Parameters<typeof useSimulatorDeviceOperation>[0]['runDeviceOperation']>>(
            async (_id, request) => request.operation === 'screenshot' ? screenshot.promise : { ok: true },
        );
        function Rail() {
            const operations = useSimulatorDeviceOperation({ runDeviceOperation });
            return <SimulatorToolbar viewModel={viewModel({})} actions={{}} operations={operations}
                sessionId="session_1" testID="rail" />;
        }
        const screen = await renderScreen(<Rail />);
        try {
            await act(async () => { screen.pressByTestId('rail-screenshot'); });
            await screen.pressByTestIdAsync('rail-button-home');
            expect(screen.findHostByTestId('rail-screenshot-spinner')).toBeTruthy();
            await act(async () => { screen.pressByTestId('rail-screenshot'); });
            const screenshots = () => runDeviceOperation.mock.calls.filter(([, operation]) => operation.operation === 'screenshot');
            expect(screenshots()).toHaveLength(1);
            await act(async () => { screenshot.resolve({ ok: true }); });
            await screen.pressByTestIdAsync('rail-screenshot');
            expect(screenshots()).toHaveLength(2);
        } finally { await screen.unmount(); }
    });

    it('refreshes the frame through the backed keyframe action and hides it when unbacked', async () => {
        const actions = { requestKeyframe: vi.fn() };
        const backed = await renderRail({ canRequestKeyframe: true }, { actions });
        await backed.screen.pressByTestIdAsync('rail-request-keyframe');
        expect(actions.requestKeyframe).toHaveBeenCalledTimes(1);

        expect((await renderRail({})).screen.findByTestId('rail-request-keyframe')).toBeNull();
    });

    it('offers Start recording when recording is the only available device action', async () => {
        const onStart = vi.fn();
        const { screen } = await renderRail({ hardwareButtons: [], deviceOperations: [] }, {
            recording: { onStart },
        });

        await screen.pressByTestIdAsync('rail-recording-start');
        expect(onStart).toHaveBeenCalledOnce();
    });

    it('renders nothing when the device offers no rail actions', async () => {
        const { screen } = await renderRail({ hardwareButtons: [], deviceOperations: [] });
        expect(screen.findAll((node) => typeof node.type === 'string' && node.props?.testID === 'rail')).toEqual([]);
    });
});
