import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import type { WorkItem } from './workProjection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The Run's Action client is the network boundary, as in the Run screen's tests.
const detailActions = vi.hoisted(() => ({ pauseCurrentRun: vi.fn(), resumeRun: vi.fn() }));
vi.mock('@/sync/domains/workflows/workflowRunDetailActions', () => ({ createWorkflowRunDetailActions: () => detailActions }));

installSessionSubagentCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        const lifetime = { scope: { serverId: 'server-1', accountId: 'account-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        return createStorageModuleStub({ useActiveServerAccountScopeLifetime: () => lifetime,
            getStorage: () => ({ getState: () => ({ workflowRunsById: {}, upsertWorkflowRuns: vi.fn() }) }) });
    },
});

const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
const { useWorkflowPauseControl } = await import('./WorkflowPauseLine');

const run = (action: 'pause' | 'resume'): WorkItem => ({
    key: 'run:1', kind: 'workflow_run', title: 'Catalogue', agentId: null, facts: [], parentKey: null, level: 0, progress: null,
    status: { state: 'running', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
    open: { kind: 'workflow_run', runId: 'run-1' },
    workflowPause: { action, runId: 'run-1', expectedRevision: 7, workingWithinCount: 2, workingBesideCount: 1 },
});
let control: ReturnType<typeof useWorkflowPauseControl>;
function Row({ item }: Readonly<{ item: WorkItem }>) {
    control = useWorkflowPauseControl(item);
    return <>{control.line}</>;
}

describe('useWorkflowPauseControl', () => {
    beforeEach(() => { detailActions.pauseCurrentRun.mockReset(); detailActions.resumeRun.mockReset(); });

    it('offers the pause only in the menu of a running Workflow, for the revision that was seen', async () => {
        detailActions.pauseCurrentRun.mockResolvedValue({ run: { id: 'run-1' } });
        const screen = await renderScreen(<Row item={run('pause')} />);
        expect(control.actions.map(action => action.id)).toEqual(['pause-new']);
        expect(screen.findByTestId('session-work-allow:run:1')).toBeNull();
        control.actions[0]!.onSelect();
        expect(detailActions.pauseCurrentRun).toHaveBeenCalledWith({ runId: 'run-1', expectedRevision: 7 }, expect.any(Function));
    });

    it('keeps Allow new work on a paused row after a refusal and says why', async () => {
        detailActions.resumeRun.mockRejectedValue(new WorkflowActionError({ message: 'forbidden', rawCode: 'forbidden' }));
        const screen = await renderScreen(<Row item={run('resume')} />);
        expect(control.actions).toEqual([]);
        const before = screen.getTextContent();
        await screen.pressByTestIdAsync('session-work-allow:run:1');
        expect(detailActions.resumeRun).toHaveBeenCalledWith({ runId: 'run-1', expectedRevision: 7, mode: 'boundary' });
        expect(screen.getTextContent()).not.toBe(before);
        expect(screen.findByTestId('session-work-allow:run:1')).not.toBeNull();
    });
});
