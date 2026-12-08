import { describe, expect, it, vi } from 'vitest';
import {
    AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID,
    buildAutomationRunSummaryChangeEntityIdV1,
} from '@happier-dev/protocol/changes';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { planSyncActionsFromChanges } from './changesPlanner';
import { applyPlannedChangeActions } from './changesApplier';

const credentials: AuthCredentials = { token: 'token-1', secret: 'secret-1' };

function buildChange(overrides: Partial<ApiChangeEntry> & Pick<ApiChangeEntry, 'cursor' | 'kind' | 'entityId'>): ApiChangeEntry {
    return {
        changedAt: 1_700_000_000_000,
        hint: null,
        ...overrides,
    };
}

describe('W26-A changesApplier automation run-summary narrowing cost contract', () => {
    it('narrows single-automation run-summary changes to runsOnly + automationId instead of full definition catalog refresh', async () => {
        const invalidateAutomations = vi.fn(async () => {});
        const changes: ApiChangeEntry[] = [
            buildChange({
                cursor: 11,
                kind: 'automation',
                entityId: buildAutomationRunSummaryChangeEntityIdV1('auto-1', 'run-1'),
            }),
            buildChange({
                cursor: 12,
                kind: 'automation',
                entityId: buildAutomationRunSummaryChangeEntityIdV1('auto-1', 'run-2'),
            }),
        ];

        const result = await applyPlannedChangeActions({
            planned: planSyncActionsFromChanges(changes),
            credentials,
            isSessionMessagesLoaded: () => false,
            invalidate: { automations: invalidateAutomations },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            applyTodoSocketUpdates: async () => {},
            kvBulkGet: async () => ({ values: [] }),
        });

        expect(result.status).toBe('complete');
        expect(invalidateAutomations).toHaveBeenCalledTimes(1);
        // RED (before W26-A): called with { maxCursor: 12 } (full definition list + decryption + all run windows!).
        // GREEN (after W26-A): narrowed to { runsOnly: true, automationId: 'auto-1', maxCursor: 12 }.
        expect(invalidateAutomations).toHaveBeenCalledWith({
            runsOnly: true,
            automationId: 'auto-1',
            maxCursor: 12,
        });
    });

    it('narrows multi-automation run-summary changes to runsOnly + sorted unique automationIds', async () => {
        const invalidateAutomations = vi.fn(async () => {});
        const changes: ApiChangeEntry[] = [
            buildChange({
                cursor: 21,
                kind: 'automation',
                entityId: buildAutomationRunSummaryChangeEntityIdV1('auto-b', 'run-1'),
            }),
            buildChange({
                cursor: 22,
                kind: 'automation',
                entityId: buildAutomationRunSummaryChangeEntityIdV1('auto-a', 'run-2'),
            }),
            buildChange({
                cursor: 23,
                kind: 'automation',
                entityId: buildAutomationRunSummaryChangeEntityIdV1('auto-b', 'run-3'),
            }),
        ];

        await applyPlannedChangeActions({
            planned: planSyncActionsFromChanges(changes),
            credentials,
            isSessionMessagesLoaded: () => false,
            invalidate: { automations: invalidateAutomations },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            applyTodoSocketUpdates: async () => {},
            kvBulkGet: async () => ({ values: [] }),
        });

        expect(invalidateAutomations).toHaveBeenCalledTimes(1);
        expect(invalidateAutomations).toHaveBeenCalledWith({
            runsOnly: true,
            automationIds: ['auto-a', 'auto-b'],
            maxCursor: 23,
        });
    });

    it('preserves full catalog refresh when a page mixes definition changes or source-status changes with run summaries', async () => {
        const invalidateAutomations = vi.fn(async () => {});
        const mixedChanges: ApiChangeEntry[] = [
            buildChange({
                cursor: 31,
                kind: 'automation',
                entityId: buildAutomationRunSummaryChangeEntityIdV1('auto-1', 'run-1'),
            }),
            buildChange({
                cursor: 32,
                kind: 'automation',
                entityId: 'auto-1',
            }),
        ];

        await applyPlannedChangeActions({
            planned: planSyncActionsFromChanges(mixedChanges),
            credentials,
            isSessionMessagesLoaded: () => false,
            invalidate: { automations: invalidateAutomations },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            applyTodoSocketUpdates: async () => {},
            kvBulkGet: async () => ({ values: [] }),
        });

        expect(invalidateAutomations).toHaveBeenCalledTimes(1);
        expect(invalidateAutomations).toHaveBeenCalledWith({ maxCursor: 32 });

        invalidateAutomations.mockClear();
        const statusOnlyChanges: ApiChangeEntry[] = [
            buildChange({
                cursor: 33,
                kind: 'automation',
                entityId: AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID,
            }),
        ];

        await applyPlannedChangeActions({
            planned: planSyncActionsFromChanges(statusOnlyChanges),
            credentials,
            isSessionMessagesLoaded: () => false,
            invalidate: { automations: invalidateAutomations },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            applyTodoSocketUpdates: async () => {},
            kvBulkGet: async () => ({ values: [] }),
        });

        expect(invalidateAutomations).toHaveBeenCalledTimes(1);
        expect(invalidateAutomations).toHaveBeenCalledWith({ summariesOnly: true, maxCursor: 33 });
    });
});
