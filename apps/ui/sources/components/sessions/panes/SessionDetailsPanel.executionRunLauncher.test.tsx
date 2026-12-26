import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';

installSessionDetailsPanelCommonModuleMocks();
const runtime = installSessionPaneRuntimeTestHarness();
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
const { SessionScmReviewDetailsViewForPanel } = await import('./SessionDetailsPanelDetailViews');
const { SessionInteractiveExecutionRunDraftView } = await import('@/components/sessions/runs/launcher/SessionInteractiveExecutionRunDraftView');


describe('SessionDetailsPanel (execution run launcher resource)', () => {
    it('commits the Review composer immediately without a Details loading fallback', async () => {
        const { SessionParticipantComposer } = await import('@/components/sessions/participants/composer/SessionParticipantComposer');
        const { createExecutionRunLauncherDetailsTab } = await import('@/components/sessions/runs/launcher/executionRunLauncherModel');
        const { ActivitySpinner } = await import('@/components/ui/feedback/ActivitySpinner');
        const screen = await renderScreen(<runtime.Wrapper />);
        await act(async () => runtime.pane.openDetailsTab(createExecutionRunLauncherDetailsTab('review'), { intent: 'preview' }));
        // Synchronous commit distinguishes the eager composer destination from a lazy fallback.
        act(() => screen.tree.update(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
        </runtime.Wrapper>));
        const drafts = screen.tree.findAllByType(SessionInteractiveExecutionRunDraftView);
        expect(drafts).toHaveLength(1);
        expect(drafts[0].props).toMatchObject({ sessionId: 's1', serverId: runtime.serverId, intent: 'review' });
        const composers = screen.tree.findAllByType(SessionParticipantComposer);
        expect(composers).toHaveLength(1);
        expect(composers[0].props).toMatchObject({ sessionId: 's1', serverId: runtime.serverId, recipient: null });
        const reviewComposerSpinners = new Set(drafts[0].findAllByType(ActivitySpinner));
        expect(screen.tree.findAllByType(ActivitySpinner).filter(spinner => !reviewComposerSpinners.has(spinner))).toHaveLength(0);
        expect(screen.findHostByTestId('execution-run-start-lead')).not.toBeNull();
    });

    it('opens the comparison Review draft from a hosted Details destination', async () => {
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { createSessionPaneScopeId } = await import('./sessionPaneScopeId');
        const { createSessionPaneDetailsTab } = await import('./url/sessionPaneUrlState');
        const { createComparisonReviewExecutionRunDraftDetailsTab } = await import('@/components/sessions/runs/launcher/executionRunLauncherModel');
        const scopeId = createSessionPaneScopeId('s1', runtime.serverId, 'hosted-comparison');
        const comparison = { kind: 'session' as const, comparisonId: 'b'.repeat(64) };
        const destinationTab = createSessionPaneDetailsTab({ kind: 'scmReview', comparison, view: 'files' });
        if (!destinationTab) throw new Error('Test comparison destination was unavailable');
        const route = vi.fn();
        let scope: ReturnType<typeof useAppPaneScope> | undefined;
        function ObserveHostedPane() {
            scope = useAppPaneScope(scopeId);
            return null;
        }
        const screen = await renderScreen(<runtime.Wrapper />);
        act(() => screen.tree.update(<runtime.Wrapper>
            <ObserveHostedPane />
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId={scopeId} presentation="screen"
                destinationTab={destinationTab} onOpenDestinationTab={route} />
        </runtime.Wrapper>));
        const source = screen.tree.findByType(SessionScmReviewDetailsViewForPanel);
        expect(source.props.target?.comparison).toMatchObject(comparison);
        const open = source.props.onOpenDetailsTab;
        if (!open) throw new Error('Hosted comparison opener was unavailable');
        const draft = createComparisonReviewExecutionRunDraftDetailsTab({
            cwd: '/Users/tester/project', comparison, scopeLabel: 'This session', defaultWalkthrough: true,
            origin: { scopeId, tab: destinationTab },
        });
        act(() => open(draft, { intent: 'preview', start: true }));
        expect(scope?.scopeState?.details.tabs.find(tab => tab.key === draft.key)).toMatchObject(draft);
        expect(route).not.toHaveBeenCalled();
    });

});
