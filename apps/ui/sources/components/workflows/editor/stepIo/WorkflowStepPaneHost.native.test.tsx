import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { PopoverScrollSourceProvider } from '@/components/ui/popover/PopoverScrollSource';
import { installNativeHostDom } from '@/dev/testkit/mocks/nativeHostDom';
import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit/render/renderScreen';
import { WorkflowStepIoFrame } from './WorkflowStepIoOverlay';
import { WorkflowOpenStepAnchor, WorkflowStepPaneHost } from './WorkflowStepPaneHost';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: process.env.HAPPIER_UI_TEST_NATIVE_PLATFORM === 'ios' ? 'ios' : 'android' });
});

vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

vi.mock('@/registries/readDesignIllustrationsAsset', () => ({
    readDesignIllustrationsCatalogText: async () => '[]',
}));

afterEach(() => vi.unstubAllGlobals());

it('reveals the open workflow step when a native tablet pane covers the bottom of the editor', async () => {
    const createNativeHost = installNativeHostDom();
    const scrollTo = vi.fn();
    const scrollContent = createNativeHost();
    const scrollSourceRef = { current: { scrollTo, getInnerViewRef: () => scrollContent } };
    const screen = await renderScreen(
        <PopoverScrollSourceProvider scrollSourceRef={scrollSourceRef}>
            <WorkflowStepPaneHost>
                <WorkflowOpenStepAnchor />
                <WorkflowStepIoFrame
                    testID="workflow-step" label="Check result" initialTab="settings" compact={false}
                    anchorRef={{ current: null }} onClose={() => {}}
                    inputPane={null} outputPane={null} settings={null}
                />
            </WorkflowStepPaneHost>
        </PopoverScrollSourceProvider>,
        { createNodeMock: () => Object.assign(createNativeHost(), {
            measureLayout: (relativeTo: unknown, onSuccess: (x: number, y: number) => void) => {
                if (relativeTo === scrollContent) onSuccess(0, 360);
            },
        }) },
    );
    try {
        expect(scrollTo).not.toHaveBeenCalled();
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('workflow-step'), 'onLayout',
                { nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 720 } } });
        });
        expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 240 }));
    } finally {
        await screen.unmount();
    }
});
