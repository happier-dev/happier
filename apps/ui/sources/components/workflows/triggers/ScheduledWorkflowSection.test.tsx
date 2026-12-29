import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { ScheduledWorkflowSectionView } from './ScheduledWorkflowSection';
import { projectScheduledWorkflowRows } from './scheduledWorkflowRows';

// Native Markdown SDK boundary, not schedule projection or presentation logic.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
afterEach(async () => { await standardCleanup(); vi.useRealTimers(); });

describe('Scheduled Work rows', () => {
    it('refreshes the occurrence at its rounded display boundary without a data update', async () => {
        vi.useFakeTimers();
        const now = new Date(2026, 9, 10, 10).getTime();
        vi.setSystemTime(now);
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'habit', revision: 1, enabled: true, health: 'available',
            target: { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'step', id: 'review',
                document: { text: 'Review code', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } },
            triggers: [{ id: 'timer', revision: 1, enabled: true, kind: 'schedule', nextRunAt: now + 120_000,
                createdAt: now, updatedAt: now, triggerDefinitionEnvelope: null,
                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } }] });
        const rows = projectScheduledWorkflowRows([set]);
        const screen = await renderScreen(<ScheduledWorkflowSectionView rows={rows} onOpen={() => {}} sessionId="session-one" />);
        expect(screen.getTextContent()).toContain('nextMinutes(count=2)');
        await act(async () => { vi.advanceTimersByTime(30_001); });
        expect(screen.getTextContent()).toContain('nextMinutes(count=1)');
        expect(vi.getTimerCount()).toBe(1);
        await act(async () => { vi.advanceTimersByTime(90_000); });
        // The occurrence time stays visible and has a full spoken label.
        expect(screen.getTextContent()).toContain('workflows.triggers.row.nextPending');
        expect(screen.findByTestId('scheduled-workflow:habit:timer')?.props.accessibilityLabel).toContain('automations.list.nextRunPending');
        expect(screen.findByTestId('scheduled-workflow:habit:timer')?.props.accessibilityLabel).not.toContain('workflows.triggers.row.nextRun(');
        expect(vi.getTimerCount()).toBe(0);
    });
    it('keeps the occurrence next run separate from step context in Writes-here rows', async () => {
        // Lab lane12-final `b-habit T`: the quiet line says which step writes here; when is the row's meta.
        const now = new Date(2026, 9, 10, 10).getTime();
        vi.useFakeTimers();
        vi.setSystemTime(now);
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'habit', revision: 1, enabled: true, health: 'available',
            target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [{ kind: 'step', id: 'notes', name: 'Weekly release notes',
                document: { text: 'Draft', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } },
            destinations: { targetSessionIds: ['session-one'], usesOriginSession: false, unresolvedWorkflowRefs: [],
                leaves: [{ sourceKey: '$root', blockId: 'notes', sessionIds: ['session-one'], ordinal: 2, name: 'Draft the notes' }] },
            triggers: [{ id: 'timer', revision: 1, enabled: true, kind: 'schedule', nextRunAt: now + 3 * 3_600_000,
                createdAt: now, updatedAt: now, triggerDefinitionEnvelope: null,
                schedule: { kind: 'interval', everyMs: 86_400_000, scheduleExpr: null, timezone: null } }] });
        const rows = projectScheduledWorkflowRows([set]);
        const screen = await renderScreen(<ScheduledWorkflowSectionView rows={rows} onOpen={() => {}} sessionId="session-one" />);
        // In a Session's Writes here the next run is the title line's meta, not the trailing column.
        expect(screen.findByTestId('scheduled-workflow:habit:timer-next')).toBeNull();
        expect(screen.getTextContent().split('nextHours(count=3)').length - 1).toBe(1);
        const subtitle = screen.findByTestId('scheduled-workflow:habit:timer-subtitle');
        expect(JSON.stringify(subtitle?.props.children)).toContain('sessionWork.scheduled.step(ordinal=2,title=Draft the notes)');
        expect(JSON.stringify(subtitle?.props.children)).not.toContain('nextHours');
    });
    // R11 M8: in Writes here a hold is a state sentence; it moves beneath the title so the title keeps its words.
    it('moves a due hold beneath the title in a Session section and keeps a time beside it', async () => {
        const now = new Date(2026, 9, 10, 10).getTime();
        vi.useFakeTimers();
        vi.setSystemTime(now);
        const trigger = { id: 'timer', revision: 1, enabled: true, kind: 'schedule', nextRunAt: now - 60_000,
            createdAt: now, updatedAt: now, triggerDefinitionEnvelope: null,
            schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } };
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'held', revision: 1, enabled: true, health: 'available',
            destinations: { targetSessionIds: ['session-one'], usesOriginSession: false, unresolvedWorkflowRefs: [], leaves: [] },
            scheduleHolds: [{ triggerId: 'timer', reason: 'open_occurrence', runId: 'run-held', runState: 'running' }],
            triggers: [trigger] });
        const screen = await renderScreen(<ScheduledWorkflowSectionView rows={projectScheduledWorkflowRows([set])}
            onOpen={() => {}} sessionId="session-one" />);
        const subtitle = JSON.stringify(screen.findByTestId('scheduled-workflow:held:timer-subtitle')?.props.children);
        expect(subtitle).toContain('workflows.triggers.row.heldShort');
        expect(screen.getTextContent().split('workflows.triggers.row.heldShort').length - 1).toBe(1);
    });

    it('lists only the past one-time schedule that still has a scheduler cursor', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const now = 60_000;
        vi.setSystemTime(now);
        const set = WorkflowTriggerSetV1Schema.parse({
            automationId: 'habit', revision: 1, enabled: true, health: 'available',
            destinations: { targetSessionIds: ['session-one'], usesOriginSession: false, unresolvedWorkflowRefs: [], leaves: [] },
            triggers: [null, now - 1].map((nextRunAt, index) => ({
                id: index === 0 ? 'expired' : 'due', revision: 1, enabled: true,
                kind: 'schedule', schedule: { kind: 'once', scheduledAt: now - 1 },
                nextRunAt, remainingOccurrences: 1, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
            })),
        });
        const screen = await renderScreen(<ScheduledWorkflowSectionView
            rows={projectScheduledWorkflowRows([set], 'session-one')} onOpen={() => {}} sessionId="session-one" />);
        expect(screen.findByTestId('scheduled-workflow:habit:due')).not.toBeNull();
        expect(screen.findByTestId('scheduled-workflow:habit:expired')).toBeNull();
    });

    it('opens the scheduled workflow from Writes here, retaining authored step context', async () => {
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'habit', revision: 1, enabled: true, health: 'available',
            target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [{ kind: 'step', id: 'review', name: 'Release review',
                document: { text: 'Review code', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } },
            destinations: { targetSessionIds: ['session-one'], usesOriginSession: false, unresolvedWorkflowRefs: [],
                leaves: [{ sourceKey: '$root', blockId: 'review', sessionIds: ['session-one'], ordinal: 1, name: 'Review' }] },
            triggers: [{ id: 'timer', revision: 1, enabled: true, kind: 'schedule', nextRunAt: 1234,
                createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } }] });
        const rows = projectScheduledWorkflowRows([set]);
        const open = vi.fn();
        const screen = await renderScreen(<ScheduledWorkflowSectionView rows={rows} onOpen={open} sessionId="session-one" />);
        expect(screen.getTextContent()).toContain('Release review');
        expect(screen.getTextContent()).toContain('sessionWork.scheduled.step(ordinal=1,title=Review)');
        screen.pressByTestId('scheduled-workflow:habit:timer');
        expect(open).toHaveBeenCalledWith(rows[0]);
        // An authored name is already the row title; repeating it as a step hides the next occurrence.
        const sameTitle = { ...set, destinations: { ...set.destinations!, leaves: [{ ...set.destinations!.leaves[0]!, name: 'Release review' }] } };
        await screen.update(<ScheduledWorkflowSectionView rows={projectScheduledWorkflowRows([sameTitle])} onOpen={open} sessionId="session-one" />);
        expect(screen.getTextContent()).not.toContain('sessionWork.scheduled.step');
    });
});
