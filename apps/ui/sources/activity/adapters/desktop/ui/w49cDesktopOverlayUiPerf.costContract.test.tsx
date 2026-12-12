// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { DesktopActivityOverlayUiModel } from './shared/desktopActivityOverlayUiModel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reducedMotion = vi.hoisted(() => ({ value: true }));
vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => reducedMotion.value);
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/components/ui/text/Text', async () => {
    const { createUiTextModuleMock } = await import('@/dev/testkit/mocks/uiText');
    return createUiTextModuleMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon', () => ({
    SessionAgentCatalogIdentityIcon: (props: Record<string, unknown>) =>
        React.createElement('SessionAgentCatalogIdentityIcon', props),
}));

const virtualizedListCaptures = vi.hoisted(() => ({
    keyExtractors: [] as unknown[],
    renderItems: [] as unknown[],
}));

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({
        onCommit: (props) => {
            virtualizedListCaptures.keyExtractors.push(props.keyExtractor);
            virtualizedListCaptures.renderItems.push(props.renderItem);
        },
    });
});

import { View } from 'react-native';
import { NotchShape } from './notch/NotchShape';
import { DesktopActivityOverlayExpandedCards } from './cards/DesktopActivityOverlayExpandedCards';

function buildExpandedModel(tick: number): Pick<DesktopActivityOverlayUiModel, 'expanded'> {
    const rows = Array.from({ length: 12 }, (_, index) => ({
        sessionId: `sess_${index}`,
        serverId: 'srv_1',
        title: `Session ${index}`,
        subtitle: `Repo ${index} (tick ${tick})`,
        statusText: 'Running',
        previewText: null,
        tone: 'active' as const,
        agentId: 'claude',
        machineId: 'machine_1',
        botFace: null,
        executionRun: null,
        askSinceMs: null,
    }));
    return {
        expanded: {
            title: 'Sessions',
            rows,
            cards: [
                {
                    id: 'completion:sess_0',
                    kind: 'completion_state',
                    sessionId: 'sess_0',
                    serverId: 'srv_1',
                    title: 'Done',
                    subtitle: `Finished turn (${tick})`,
                    tone: 'complete',
                    autoDismissMs: 8000,
                } as any,
                {
                    id: 'multi-session-list',
                    kind: 'multi_session_list',
                    title: 'Sessions',
                    rows,
                } as any,
            ],
            items: [],
        } as any,
    };
}

describe('W49-C Desktop activity overlay UI cost contracts', () => {
    beforeEach(() => {
        reducedMotion.value = true;
        virtualizedListCaptures.keyExtractors.length = 0;
        virtualizedListCaptures.renderItems.length = 0;
    });

    afterEach(() => {
        standardCleanup();
    });

    it('does not mount the expanded open layer while resting collapsed, mounts on open, and unmounts on settle', async () => {
        let renderOpenCalls = 0;
        const onPresent = vi.fn();

        const makeProps = (form: 'tip' | 'standard' | 'open', tick: number) => ({
            form,
            dock: 'top' as const,
            growth: { x: null, y: 'down' as const },
            anchorOffset: { x: 0, y: 0 },
            camera: null,
            onTipPress: () => {},
            tipAccessibilityLabel: 'Activity',
            onPresent,
            testID: 'notch-test',
            renderStandard: () => React.createElement(View, { testID: `standard-content-${tick}` }),
            renderOpen: () => {
                renderOpenCalls += 1;
                return React.createElement(View, { testID: 'open-panel-content' });
            },
        });

        const screen = await renderScreen(<NotchShape {...makeProps('standard', 0)} />);
        expect(renderOpenCalls).toBe(0);
        expect(screen.findByTestId('open-panel-content')).toBeNull();

        // 20 collapsed re-renders (e.g. status/list updates while resting) must never invoke renderOpen.
        for (let tick = 1; tick <= 20; tick += 1) {
            await screen.update(<NotchShape {...makeProps('standard', tick)} />);
        }
        expect(renderOpenCalls).toBe(0);
        expect(screen.findByTestId('open-panel-content')).toBeNull();

        // Real-change control: opening immediately mounts open content.
        await screen.update(<NotchShape {...makeProps('open', 21)} />);
        expect(renderOpenCalls).toBeGreaterThanOrEqual(1);
        expect(screen.findByTestId('open-panel-content')).toBeTruthy();

        // Closing and settling unmounts the open content again.
        await screen.update(<NotchShape {...makeProps('standard', 22)} />);
        await vi.waitFor(() => {
            expect(screen.findByTestId('open-panel-content')).toBeNull();
        });
        const callsAfterClose = renderOpenCalls;

        // Subsequent collapsed updates invoke renderOpen 0 additional times.
        for (let tick = 23; tick <= 27; tick += 1) {
            await screen.update(<NotchShape {...makeProps('standard', tick)} />);
        }
        expect(renderOpenCalls).toBe(callsAfterClose);

        await act(async () => screen.tree.unmount());
    });

    it('passes referentially stable keyExtractor and renderItem props to VirtualizedList across expanded updates', async () => {
        const onOpenSession = vi.fn();
        const scroll = { maxHeight: 320 };

        const screen = await renderScreen(
            <DesktopActivityOverlayExpandedCards
                model={buildExpandedModel(0)}
                visualMode="floating_overlay"
                onOpenSession={onOpenSession}
                scroll={scroll}
            />,
        );

        for (let tick = 1; tick <= 10; tick += 1) {
            await screen.update(
                <DesktopActivityOverlayExpandedCards
                    model={buildExpandedModel(tick)}
                    visualMode="floating_overlay"
                    onOpenSession={onOpenSession}
                    scroll={scroll}
                />,
            );
        }

        expect(virtualizedListCaptures.keyExtractors.length).toBeGreaterThanOrEqual(11);
        expect(new Set(virtualizedListCaptures.keyExtractors).size).toBe(1);
        expect(new Set(virtualizedListCaptures.renderItems).size).toBe(1);

        // Real-change control: session rows render inside the virtualized list.
        expect(screen.findByTestId('desktop-activity-overlay-session-row-sess_0')).toBeTruthy();

        await act(async () => screen.tree.unmount());
    });
});
