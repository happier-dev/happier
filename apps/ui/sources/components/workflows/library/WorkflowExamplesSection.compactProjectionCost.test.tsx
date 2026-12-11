import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';

import { renderScreen, standardCleanup, type RenderScreenResult } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useRouter: () => ({ push: vi.fn() }),
}));

const flowProjectionModule = await import('../flow/workflowFlowProjection');
const projectWorkflowFlowSpy = vi.spyOn(flowProjectionModule, 'projectWorkflowFlow');
const { WorkflowExamplesSection } = await import('./WorkflowExamplesSection');

/** The catalog arrives through the `workflow.starters.list` Action; its cards render once it settles. */
async function waitForExampleCards(screen: RenderScreenResult) {
    await vi.waitFor(() => expect(screen.findHostByTestId('workflow-examples:cards')).not.toBeNull());
}

afterEach(() => {
    projectWorkflowFlowSpy.mockClear();
    standardCleanup();
});

describe('WorkflowExamplesSection compact card projection cost', () => {
    it('does not run projectWorkflowFlow when rendering compact example cards (picker and strip)', async () => {
        const pickerScreen = await renderScreen(<WorkflowExamplesSection />);
        try {
            await waitForExampleCards(pickerScreen);
            // Compact picker renders NO WorkflowFlowView maps, so 0 full DAG projections should run
            expect(projectWorkflowFlowSpy).toHaveBeenCalledTimes(0);
        } finally {
            await pickerScreen.unmount();
        }

        const stripScreen = await renderScreen(<WorkflowExamplesSection presentation="strip" />);
        try {
            await waitForExampleCards(stripScreen);
            expect(projectWorkflowFlowSpy).toHaveBeenCalledTimes(0);
        } finally {
            await stripScreen.unmount();
        }
    });

    it('still projects flow maps for featured non-compact cards', async () => {
        const featuredScreen = await renderScreen(<WorkflowExamplesSection presentation="featured" />);
        try {
            await waitForExampleCards(featuredScreen);
            expect(projectWorkflowFlowSpy).toHaveBeenCalledTimes(Math.min(4, WORKFLOW_STARTER_EXAMPLES_V1.length));
        } finally {
            await featuredScreen.unmount();
        }
    });
});
