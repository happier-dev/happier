import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// What the line tells its reader is the point, so the words themselves are read here.
vi.mock('@/text', async () => vi.importActual<typeof import('@/text')>('@/text'));
const { WorkflowInvocationDetail } = await import('./WorkflowInvocationDetail');

afterEach(standardCleanup);

it('says in whose folder the step works, not as an order to the reader', async () => {
    const screen = await renderScreen(<WorkflowInvocationDetail progress={null} lifecycle="completed" testIDPrefix="workflow-run"
        workspaceSourceLabel="Prepare the folder" continuationText={undefined} onChangeContinuationText={() => {}}
        replacementText={undefined} onChangeReplacementText={() => {}} recovery={{
            canInspectExecution: false, canReattach: false, canRetrySameConversation: false, canRetryFreshAgent: false, canRetry: false,
            retryCausalInvocationIds: [], unavailableReasons: { reattach: null, retry: null, continueSameConversation: null, continueFreshAgent: null },
            canContinuePrepared: false, canRestoreWorkspace: false, canStartReviewedNewRun: false, canRunWithAnotherAgent: false,
            preparedRecovery: null, requiresUncertaintyAcknowledgement: false, waitingForStop: false, remainingNotStartedSiblingCount: null,
            workspaceUnavailable: false, workspace: { directory: '/work/shop', displayDirectory: '~/shop', checkoutRootPath: '/work/shop',
                displayCheckoutRootPath: '~/shop', branchName: null, workspaceRefId: null, sourceBlockId: 'prepare' },
        }} />);
    const line = screen.getTextContent(screen.findHostByTestId('workflow-run-workspace-source')!);
    expect(line).toContain('Prepare the folder');
    expect(line).toMatch(/^The folder where/);
    await screen.unmount();
});
