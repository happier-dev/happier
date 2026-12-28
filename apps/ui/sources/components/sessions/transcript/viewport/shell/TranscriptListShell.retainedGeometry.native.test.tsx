import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import {
    createRetainedPresentationSlotsStore,
    RetainedPresentationSlotBinder,
    RetainedPresentationSlotsProvider,
} from '@/components/ui/presentation/retainedPresentationSlots';
import { TranscriptListShell } from './TranscriptListShell';
import { resolveMainTranscriptListShellFrame } from './transcriptListShellCapabilities';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});

// Legend's physical list and native host measurements are the only substituted boundaries.
vi.mock('@legendapp/list/react-native', () => ({
    LegendList: React.forwardRef<unknown, Readonly<{
        data: readonly { id: string }[];
        renderItem: (info: { item: { id: string }; index: number }) => React.ReactNode;
    }>>((props, ref) => {
        React.useImperativeHandle(ref, () => ({
            getState: () => ({ contentLength: 200, scrollLength: 200, scroll: 0,
                isAtEnd: true, isNearEnd: true, isWithinMaintainScrollAtEndThreshold: true,
                listen: () => () => {} }),
            scrollToEnd: () => {}, scrollToIndex: () => {}, scrollToOffset: () => {},
        }), []);
        return React.createElement('LegendList', props, props.data.map((item, index) => (
            <React.Fragment key={item.id}>{props.renderItem({ item, index })}</React.Fragment>
        )));
    }),
}));

describe('native transcript retained presentation geometry', () => {
    it('clips the retained source to its viewport and follows native scrolling without remounting', async () => {
        const store = createRetainedPresentationSlotsStore();
        const viewport = { x: 10, y: 50, width: 300, height: 200 };
        let bodyY = 100;
        let mounts = 0;
        let bodyMeasurements = 0;
        let unrelatedMeasurements = 0;
        function Source() {
            React.useEffect(() => { mounts += 1; }, []);
            return React.createElement('PhysicalSource');
        }
        const observation = createWebDomScrollObservation();
        const render = (visibility: 'absent' | 'shown' | 'parked') => (
            <RetainedPresentationSlotsProvider store={store}>
                <TranscriptListShell
                    data={[{ id: 'visual' }]} dataKey="native-visual"
                    keyExtractor={item => item.id}
                    webDomObservation={observation}
                    frame={resolveMainTranscriptListShellFrame({ platformOS: 'ios' })}
                    renderItem={() => visibility === 'absent' ? null : (
                        <RetainedPresentationSlotBinder slotId="native-visual" enabled visible={visibility === 'shown'}>
                            <Source />
                        </RetainedPresentationSlotBinder>
                    )}
                />
                <RetainedPresentationSlotBinder slotId="unrelated" enabled>
                    <React.Fragment />
                </RetainedPresentationSlotBinder>
            </RetainedPresentationSlotsProvider>
        );
        const screen = await renderScreen(render('absent'), {
            createNodeMock: element => ({ measureInWindow: (publish: (x: number, y: number, width: number, height: number) => void) => {
                if (element.props.testID === 'browser-keepalive-placeholder-native-visual') {
                    bodyMeasurements += 1;
                    publish(10, bodyY, 300, 300);
                } else {
                    if (element.props.testID === 'browser-keepalive-placeholder-unrelated') unrelatedMeasurements += 1;
                    publish(viewport.x, viewport.y, viewport.width, viewport.height);
                }
            } }),
        });
        const scroll = (offset: number) => act(async () => {
            invokeTestInstanceHandler(screen.findByType('LegendList'), 'onScroll', { nativeEvent: {
                contentOffset: { x: 0, y: offset }, contentSize: { width: 300, height: 600 },
                layoutMeasurement: { width: 300, height: 200 },
            } });
        });
        const inlineSlot = () => store.getPortalSnapshot().find(entry => entry.slotId === 'native-visual');
        try {
            await scroll(20);
            expect(bodyMeasurements).toBe(0);
            expect(unrelatedMeasurements).toBe(0);
            expect(mounts).toBe(0);

            await screen.update(render('shown'));
            await act(async () => {
                invokeTestInstanceHandler(screen.findByTestId('browser-keepalive-placeholder-native-visual'), 'onLayout', {});
            });
            expect(inlineSlot()?.geometry?.y).toBe(100);
            expect(inlineSlot()?.clipGeometry).toEqual(viewport);
            const initialMeasurements = bodyMeasurements;
            bodyY = -100;
            await scroll(220);
            expect(inlineSlot()?.geometry?.y).toBe(-100);
            expect(inlineSlot()?.clipGeometry).toEqual(viewport);
            expect(bodyMeasurements).toBe(initialMeasurements + 1);

            await screen.update(render('parked'));
            expect(inlineSlot()?.visible).toBe(false);
            bodyY = -120;
            await scroll(240);
            expect(bodyMeasurements).toBe(initialMeasurements + 1);
            expect(unrelatedMeasurements).toBe(0);
            expect(mounts).toBe(1);
        } finally { await screen.unmount(); }
    });
});
