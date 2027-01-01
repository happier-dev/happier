import { describe, expect, it } from 'vitest';
import { WorkflowDefinitionListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { projectWorkflowLibraryRecords } from '@/components/workflows/library/workflowLibraryCollection';

import { describeDiscussionSavedWorkflow } from './useDiscussionSavedWorkflows';

const NOW = Date.UTC(2026, 11, 31, 12);
const HOUR = 3_600_000;
const definitionId = '10000000-0000-4000-8000-000000000012';
const hourly = { kind: 'schedule', enabled: true, remainingOccurrences: null,
    schedule: { kind: 'interval', scheduleExpr: null, everyMs: HOUR, timezone: null } };
const turnEnds = { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'] };

/** One line of the row, from what the Home lists for the method and for the viewer's own trigger of it. */
function line(listed: Readonly<{ triggers: readonly object[]; nextRunAt: number | null }>, own?: object, off?: boolean) {
    const { definitions } = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{ kind: 'workflow-definition.v1', definitionId,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Weekly summary' }, ownerAccountId: 'account-a', access: 'owner',
        contentStatus: 'available', stepCount: 1, ...listed }] });
    const sets = own ? [WorkflowTriggerSetV1Schema.parse({ automationId: 'weekly', revision: 1, enabled: true, health: 'available',
        target: { kind: 'workflow', ref: definitionId }, triggers: [{ ...hourly, id: 'timer', revision: 1, createdAt: 1, updatedAt: 1,
            triggerDefinitionEnvelope: null, nextRunAt: listed.nextRunAt }], ...own })] : [];
    const [record] = projectWorkflowLibraryRecords({ definitions: { library: definitions, sharedWithYou: [] }, accountTriggers: sets,
        summaries: null, automationSummaries: null });
    return describeDiscussionSavedWorkflow({ record: record!, sets, off }, NOW).replace(/\s/gu, ' ');
}

describe('a saved method in the Details of its Discussion', () => {
    it('says how it starts and when that is next', () => {
        expect(line({ triggers: [], nextRunAt: null })).toBe('Manual');
        expect(line({ triggers: [hourly], nextRunAt: NOW + 2 * HOUR })).toBe('Every hour · Next run: in 2 h');
        expect(line({ triggers: [turnEnds], nextRunAt: null })).toBe('When a turn ends · Runs when it happens');
    });

    it('says why a schedule that is due does not start, and only while it is on', () => {
        const held = { scheduleHolds: [{ triggerId: 'timer', reason: 'signed_out' }] };
        const listed = { triggers: [hourly], nextRunAt: NOW - 1 };
        expect(line(listed, held)).toBe('Signed out · Every hour');
        expect(line(listed, { ...held, enabled: false }, true)).toBe('Off');
    });

    it('follows its switch at once and says Off a single time', () => {
        const off = { triggers: [{ ...hourly, enabled: false }], nextRunAt: null };
        expect(line(off, undefined, true)).toBe('Off · Every hour');
        // A colleague's method that is off for everybody has no switch here.
        expect(line(off)).toBe('Off · Every hour');
        // Just turned on; the list still has to read that again.
        expect(line(off, undefined, false)).toBe('Every hour');
    });
});
