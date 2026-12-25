import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { renderHook, standardCleanup } from '@/dev/testkit';

const addWorkflowTriggerMock = vi.hoisted(() => vi.fn());
const removeWorkflowTriggerMock = vi.hoisted(() => vi.fn());
const writeAccountTriggerEnabledMock = vi.hoisted(() => vi.fn());
const listWorkflowTriggerSetsMock = vi.hoisted(() => vi.fn());
const reviewWorkflowTriggerSetMock = vi.hoisted(() => vi.fn());
const captureActiveScopeMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/domains/workflows/workflowTriggerActions', () => ({
    addWorkflowTrigger: addWorkflowTriggerMock,
    removeWorkflowTrigger: removeWorkflowTriggerMock,
    writeAccountTriggerEnabled: writeAccountTriggerEnabledMock,
    listWorkflowTriggerSets: listWorkflowTriggerSetsMock,
    reviewWorkflowTriggerSet: reviewWorkflowTriggerSetMock,
}));

vi.mock('@/sync/domains/scope/activeServerAccountScope', () => ({
    captureActiveServerAccountScopeLifetime: captureActiveScopeMock,
}));

vi.mock('./useTriggerThenOptions', () => ({
    useTriggerThenOptions: () => ({
        workflowOptions: [],
        resolveWorkflowTitle: () => null,
        isWorkflowTitlePending: () => false,
    }),
}));

vi.mock('./useOpenTriggerAsWorkflow', () => ({
    useOpenTriggerAsWorkflow: () => () => {},
}));

const { useAccountWorkflowEditor } = await import('./useAccountWorkflowEditor');

const TRIGGER_ID = AutomationTriggerIdSchema.parse('trig-1');

function createTriggerSet(revision = 1, enabled = true): WorkflowTriggerSetV1 {
    return {
        automationId: 'auto-1',
        revision,
        enabled,
        health: 'available',
        triggers: [{
            id: TRIGGER_ID,
            revision,
            enabled,
            kind: 'schedule',
            schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: 'UTC' },
            nextRunAt: null,
        }],
        target: { kind: 'workflow', ref: 'wf-1' },
    } as unknown as WorkflowTriggerSetV1;
}

describe('useAccountWorkflowEditor write-receipt cost contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        captureActiveScopeMock.mockReturnValue({
            scope: { serverId: 'srv-1', accountId: 'acct-1' },
            isCurrent: () => true,
        });
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('issues 0 full-catalog refresh() refetches across add and toggle writes on a focused Account list, while preserving refresh on whole-set remove', async () => {
        const initialSet = createTriggerSet(1, true);
        const updatedSet = createTriggerSet(2, false);
        addWorkflowTriggerMock.mockResolvedValue({ set: initialSet });
        writeAccountTriggerEnabledMock.mockResolvedValue({ set: updatedSet });
        removeWorkflowTriggerMock.mockResolvedValue({ deleted: true, automationId: 'auto-1', removedRevision: 3 });

        const retry = vi.fn();
        const acknowledge = vi.fn();

        const hook = await renderHook(() => useAccountWorkflowEditor({
            read: { sets: [initialSet], retry, attachedPage: undefined, acknowledge },
            titlesEnabled: false,
        }));

        await act(async () => {
            await hook.getCurrent().add({} as never, undefined);
            for (let i = 0; i < 9; i += 1) {
                await hook.getCurrent().toggle({ automationId: 'auto-1', triggerId: TRIGGER_ID }, i % 2 === 0);
            }
        });

        // Before fix: 10 add/toggle writes unconditionally invoked retry() -> 10 full-catalog refetches!
        // After fix: focused Account writes already applied their canonical receipt to the store -> 0 refetches.
        expect(retry).toHaveBeenCalledTimes(0);

        await act(async () => {
            await hook.getCurrent().remove({ automationId: 'auto-1', triggerId: TRIGGER_ID });
        });
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('acknowledges writes in place on an addressed non-focused Account without calling retry()', async () => {
        const initialSet = createTriggerSet(1, true);
        const updatedSet = createTriggerSet(2, false);
        writeAccountTriggerEnabledMock.mockResolvedValue({ set: updatedSet });

        const retry = vi.fn();
        const acknowledge = vi.fn();
        const otherLifetime = {
            scope: { serverId: 'srv-other', accountId: 'acct-other' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };

        const hook = await renderHook(() => useAccountWorkflowEditor({
            accountLifetime: otherLifetime as never,
            read: { sets: [initialSet], retry, attachedPage: undefined, acknowledge },
            titlesEnabled: false,
        }));

        await act(async () => {
            await hook.getCurrent().toggle({ automationId: 'auto-1', triggerId: TRIGGER_ID }, false);
        });

        expect(acknowledge).toHaveBeenCalledTimes(1);
        expect(acknowledge).toHaveBeenCalledWith(updatedSet);
        expect(retry).toHaveBeenCalledTimes(0);
    });

    it('still calls retry() when attachedPage is present because server attachment membership must reconcile', async () => {
        const initialSet = createTriggerSet(1, true);
        const updatedSet = createTriggerSet(2, false);
        writeAccountTriggerEnabledMock.mockResolvedValue({ set: updatedSet });

        const retry = vi.fn();
        const acknowledge = vi.fn();

        const hook = await renderHook(() => useAccountWorkflowEditor({
            read: {
                sets: [initialSet],
                retry,
                attachedPage: { attached: [], nextCursor: null, skippedNotSharedCount: 0 },
                acknowledge,
            },
            titlesEnabled: false,
        }));

        await act(async () => {
            await hook.getCurrent().toggle({ automationId: 'auto-1', triggerId: TRIGGER_ID }, false);
        });

        expect(retry).toHaveBeenCalledTimes(1);
    });
});
