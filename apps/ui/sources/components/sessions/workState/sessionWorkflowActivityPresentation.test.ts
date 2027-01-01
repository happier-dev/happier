import { describe, expect, it } from 'vitest';

import type { SessionWorkflowRunSnapshotV1 } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowRunSnapshotV1';
import {
    makeSessionWorkflowActivityHeadline,
    makeSessionWorkflowRunHeadline,
    makeSessionWorkflowRunSnapshot,
} from '@/dev/testkit';

import {
    buildWorkflowActivityRows,
    computeWorkflowPhaseRollup,
    computeWorkflowRunRollup,
    formatWorkflowAgentFraction,
    groupWorkflowAgentsByPhase,
    projectWorkflowRunDetail,
    readSessionWorkflowActivityHeadlineFromMetadata,
    resolveActiveWorkflowPhasePosition,
    resolveActiveWorkflowRunHeadlines,
} from './sessionWorkflowActivityPresentation';
import {
    resolveWorkflowMeterTone,
    resolveWorkflowProgressFraction,
    resolveWorkflowRunTone,
} from '@/components/workflows/presentation/workflowPresentation';

const headlineRun = makeSessionWorkflowRunHeadline;
const headline = makeSessionWorkflowActivityHeadline;

describe('workflow record failure presentation', () => {
    it('retains last-known detail offline but retires it on access denial or mode mismatch', () => {
        const snapshot = makeSessionWorkflowRunSnapshot({ runId: 'run-one' });
        const loaded = projectWorkflowRunDetail('run-one', { status: 'ready', value: snapshot, freshness: 'fresh', lastError: null });
        expect(projectWorkflowRunDetail('run-one', { status: 'offline' }, loaded)).toMatchObject({ state: 'loaded', snapshot, stale: true, lastError: 'offline' });
        expect(projectWorkflowRunDetail('run-one', { status: 'forbidden' }, loaded)).toEqual({ state: 'missing', runId: 'run-one', reason: 'forbidden' });
        expect(projectWorkflowRunDetail('run-one', { status: 'mode_mismatch' }, loaded)).toEqual({ state: 'missing', runId: 'run-one', reason: 'mode_mismatch' });
        expect(projectWorkflowRunDetail('different-run', { status: 'offline' }, loaded)).toEqual({ state: 'missing', runId: 'different-run', reason: 'offline' });
    });
});

describe('readSessionWorkflowActivityHeadlineFromMetadata', () => {
    it('reads a valid headline from metadata.sessionWorkflowActivityHeadlineV1', () => {
        const h = headline([headlineRun({ runId: 'a', totalAgents: 3, completedAgents: 1 })]);
        const result = readSessionWorkflowActivityHeadlineFromMetadata({ sessionWorkflowActivityHeadlineV1: h });
        expect(result?.activeRuns).toHaveLength(1);
        expect(result?.activeRuns[0]?.runId).toBe('a');
    });

    it('ignores malformed headline metadata', () => {
        expect(readSessionWorkflowActivityHeadlineFromMetadata({ sessionWorkflowActivityHeadlineV1: { v: 2 } })).toBeNull();
        expect(readSessionWorkflowActivityHeadlineFromMetadata({ sessionWorkflowActivityHeadlineV1: 'nope' })).toBeNull();
        expect(readSessionWorkflowActivityHeadlineFromMetadata(null)).toBeNull();
        expect(readSessionWorkflowActivityHeadlineFromMetadata({})).toBeNull();
    });
});

describe('resolveActiveWorkflowRunHeadlines', () => {
    it('keeps interrupted active work visible and excludes stopped work', () => {
        const h = headline([], { activeRuns: [
            headlineRun({ runId: 'a', status: 'active', statusReason: 'interrupted', updatedAt: 5 }),
            headlineRun({ runId: 'b', status: 'blocked', updatedAt: 1 }),
            headlineRun({ runId: 'c', status: 'stopped', statusReason: 'interrupted', updatedAt: 10 }),
        ] });
        const active = resolveActiveWorkflowRunHeadlines(h);
        expect(active.map((r) => r.runId)).toEqual(['b', 'a']);
    });

    it('returns no runs when there are no active runs', () => {
        expect(resolveActiveWorkflowRunHeadlines(null)).toEqual([]);
        const terminalOnly = headline([], { activeRuns: [headlineRun({ runId: 'x', status: 'complete' })] });
        expect(resolveActiveWorkflowRunHeadlines(terminalOnly)).toEqual([]);
    });
});

describe('formatWorkflowAgentFraction', () => {
    it('formats completed/total', () => {
        expect(formatWorkflowAgentFraction({ completedAgents: 2, totalAgents: 5 })).toBe('2/5');
    });
    it('returns null when there are no agents', () => {
        expect(formatWorkflowAgentFraction({ completedAgents: 0, totalAgents: 0 })).toBeNull();
    });
});

function snapshot(over: Partial<SessionWorkflowRunSnapshotV1>): SessionWorkflowRunSnapshotV1 {
    return makeSessionWorkflowRunSnapshot({ runId: 'run1', title: 'Implement', ...over });
}

describe('computeWorkflowPhaseRollup', () => {
    it('counts agents by status', () => {
        const rollup = computeWorkflowPhaseRollup([
            { rowId: '1', runId: 'r', agentId: 'a', title: 'A', status: 'complete' },
            { rowId: '2', runId: 'r', agentId: 'b', title: 'B', status: 'active' },
            { rowId: '3', runId: 'r', agentId: 'c', title: 'C', status: 'failed' },
            { rowId: '4', runId: 'r', agentId: 'd', title: 'D', status: 'blocked' },
            { rowId: '5', runId: 'r', agentId: 'e', title: 'E', status: 'pending' },
        ]);
        expect(rollup).toMatchObject({ total: 5, complete: 1, active: 1, failed: 1, blocked: 1, pending: 1 });
    });
});

describe('groupWorkflowAgentsByPhase', () => {
    it('uses explicit phase membership when an agent retains a different phase index', () => {
        const snap = snapshot({
            phases: [
                { id: 'previous', order: 0, agentIds: [] },
                { id: 'current', order: 1, agentIds: ['working'] },
            ],
            agents: [{ id: 'working', title: 'Working', status: 'active', phaseIndex: 0, updatedAt: 1 }],
        });

        expect(groupWorkflowAgentsByPhase(snap).map((phase) => phase.agents.map((agent) => agent.agentId)))
            .toEqual([[], ['working']]);
    });

    it('groups agents into ordered phases by membership', () => {
        const snap = snapshot({
            phases: [
                { id: 'p2', title: 'Implementation', order: 2, agentIds: ['ag2'] },
                { id: 'p1', title: 'Research', order: 1, agentIds: ['ag1'] },
            ],
            agents: [
                { id: 'ag1', title: 'web_search', status: 'complete', updatedAt: 1 },
                { id: 'ag2', title: 'editor', status: 'active', updatedAt: 1 },
            ],
            totalAgents: 2,
            completedAgents: 1,
        });
        const groups = groupWorkflowAgentsByPhase(snap);
        expect(groups.map((g) => g.title)).toEqual(['Research', 'Implementation']);
        expect(groups[0]?.agents.map((a) => a.agentId)).toEqual(['ag1']);
        expect(groups[0]?.rollup.complete).toBe(1);
        expect(groups[1]?.agents[0]?.rowId).toBe('run1:agent:ag2');
    });

    it('returns no groups when there are no phases', () => {
        const snap = snapshot({ agents: [{ id: 'x', title: 'X', status: 'active', updatedAt: 1 }] });
        expect(groupWorkflowAgentsByPhase(snap)).toEqual([]);
    });
});

describe('buildWorkflowActivityRows', () => {
    it('emits phase-primary rows (header + agents) with stable run-scoped ids', () => {
        const snap = snapshot({
            phases: [
                { id: 'p1', title: 'Research', order: 1, agentIds: ['ag1'] },
                { id: 'p2', title: 'Implementation', order: 2, agentIds: ['ag2'] },
            ],
            agents: [
                { id: 'ag1', title: 'web_search', status: 'complete', updatedAt: 1 },
                { id: 'ag2', title: 'editor', status: 'active', updatedAt: 1 },
            ],
        });
        const rows = buildWorkflowActivityRows(snap);
        expect(rows.map((r) => `${r.kind}:${r.rowId}`)).toEqual([
            'phaseHeader:run1:phase:p1',
            'agent:run1:agent:ag1',
            'phaseHeader:run1:phase:p2',
            'agent:run1:agent:ag2',
        ]);
    });

    it('emits bare agent rows (no phase header) when there are no phases', () => {
        const snap = snapshot({
            agents: [
                { id: 'a', title: 'A', status: 'active', updatedAt: 1 },
                { id: 'b', title: 'B', status: 'pending', updatedAt: 1 },
            ],
        });
        const rows = buildWorkflowActivityRows(snap);
        expect(rows.every((r) => r.kind === 'agent')).toBe(true);
        expect(rows.map((r) => r.rowId)).toEqual(['run1:agent:a', 'run1:agent:b']);
    });

    it('puts unphased agents in an explicit fallback group instead of under the last phase', () => {
        const snap = snapshot({
            phases: [
                { id: 'p1', title: 'Research', order: 1, agentIds: ['ag1'] },
                { id: 'p2', title: 'Assess', order: 2, agentIds: [] },
            ],
            agents: [
                { id: 'ag1', title: 'in phase', status: 'active', updatedAt: 1 },
                { id: 'orphan', title: 'no phase', status: 'pending', updatedAt: 1 },
            ],
        });
        const rows = buildWorkflowActivityRows(snap);
        expect(rows.map((r) => r.rowId)).toEqual([
            'run1:phase:p1',
            'run1:agent:ag1',
            'run1:phase:p2',
            'run1:phase:unassigned',
            'run1:agent:orphan',
        ]);
        expect(rows[3]).toMatchObject({
            kind: 'phaseHeader',
            phaseId: 'unassigned',
            fallback: 'activity',
        });
    });

    it('renders a declared-but-unfillable plan flat instead of as empty phase sections', () => {
        // Phase TITLES are scraped from the workflow script, but agent -> phase attribution is not
        // available on the journal path. Drawing the headers anyway put empty phase sections above a
        // separate `activity` bucket holding every agent in the run — which reads as "these phases
        // ran and produced nothing". Declaring phases is not the same as explaining where the work
        // is, and only the second may drive phase-shaped presentation.
        const snap = snapshot({
            phases: [
                { id: 'p1', title: 'Research', order: 1, agentIds: [] },
                { id: 'p2', title: 'Implementation', order: 2, agentIds: [] },
            ],
            agents: [
                { id: 'a', title: 'A', status: 'active', updatedAt: 1 },
                { id: 'b', title: 'B', status: 'pending', updatedAt: 1 },
            ],
        });

        const rows = buildWorkflowActivityRows(snap);
        expect(rows.every((r) => r.kind === 'agent')).toBe(true);
        expect(rows.map((r) => r.rowId)).toEqual(['run1:agent:a', 'run1:agent:b']);
    });
});

describe('tone + progress helpers', () => {
    it('run tone comes from the one work-status owner: healthy is neutral, only a failure is trouble (INT T4)', () => {
        for (const status of ['active', 'complete', 'cancelled', 'unknown'] as const) {
            expect(resolveWorkflowRunTone(status)).toBe('neutral');
        }
        // A phase waiting on a dependency, or a run stopped with its process, is not alarm.
        expect(resolveWorkflowRunTone('blocked')).toBe('neutral');
        expect(resolveWorkflowRunTone('stopped')).toBe('neutral');
        expect(resolveWorkflowRunTone('failed')).toBe('danger');
    });

    it('meter stays neutral while healthy and turns danger on a failed agent', () => {
        const rollup = (over: Partial<ReturnType<typeof computeWorkflowPhaseRollup>>) => ({
            total: 0, complete: 0, failed: 0, blocked: 0, active: 0, pending: 0, cancelled: 0, unknown: 0, ...over,
        });
        expect(resolveWorkflowMeterTone(rollup({ total: 2, failed: 1 }))).toBe('danger');
        expect(resolveWorkflowMeterTone(rollup({ total: 2, active: 1 }))).toBe('neutral');
        expect(resolveWorkflowMeterTone(rollup({ total: 2, complete: 2 }))).toBe('neutral');
    });

    it('progress fraction clamps to 0..1', () => {
        expect(resolveWorkflowProgressFraction({ completedAgents: 0, totalAgents: 0 })).toBe(0);
        expect(resolveWorkflowProgressFraction({ completedAgents: 2, totalAgents: 4 })).toBe(0.5);
        expect(resolveWorkflowProgressFraction({ completedAgents: 9, totalAgents: 4 })).toBe(1);
    });

    it('computeWorkflowRunRollup totals all agents in the run', () => {
        const snap = snapshot({
            agents: [
                { id: 'a', title: 'A', status: 'complete', updatedAt: 1 },
                { id: 'b', title: 'B', status: 'active', updatedAt: 1 },
                { id: 'c', title: 'C', status: 'failed', updatedAt: 1 },
            ],
        });
        expect(computeWorkflowRunRollup(snap)).toMatchObject({ total: 3, complete: 1, active: 1, failed: 1 });
    });
});

describe('resolveActiveWorkflowPhasePosition', () => {
    it('returns the first phase with a non-complete agent (1-based)', () => {
        const snap = snapshot({
            phases: [
                { id: 'p1', title: 'Research', order: 1, agentIds: ['a'] },
                { id: 'p2', title: 'Implement', order: 2, agentIds: ['b'] },
                { id: 'p3', title: 'Review', order: 3, agentIds: ['c'] },
            ],
            agents: [
                { id: 'a', title: 'A', status: 'complete', updatedAt: 1 },
                { id: 'b', title: 'B', status: 'active', updatedAt: 1 },
                { id: 'c', title: 'C', status: 'pending', updatedAt: 1 },
            ],
        });
        expect(resolveActiveWorkflowPhasePosition(snap)).toEqual({ index: 2, total: 3, title: 'Implement' });
    });

    it('falls back to the last phase when every phase is complete', () => {
        const snap = snapshot({
            phases: [
                { id: 'p1', title: 'Research', order: 1, agentIds: ['a'] },
                { id: 'p2', title: 'Implement', order: 2, agentIds: ['b'] },
            ],
            agents: [
                { id: 'a', title: 'A', status: 'complete', updatedAt: 1 },
                { id: 'b', title: 'B', status: 'complete', updatedAt: 1 },
            ],
        });
        expect(resolveActiveWorkflowPhasePosition(snap)).toEqual({ index: 2, total: 2, title: 'Implement' });
    });

    it('returns null when there are no phases', () => {
        const snap = snapshot({ agents: [{ id: 'a', title: 'A', status: 'active', updatedAt: 1 }] });
        expect(resolveActiveWorkflowPhasePosition(snap)).toBeNull();
    });

    it('returns null when the phase plan holds no agents at all', () => {
        // `Phase 2 of 2` manufactured from a plan nothing was attributed to is a claim the evidence
        // does not support — and it contradicted the flat list rendered beside it.
        const snap = snapshot({
            phases: [
                { id: 'p1', title: 'Research', order: 1, agentIds: [] },
                { id: 'p2', title: 'Implement', order: 2, agentIds: [] },
            ],
            agents: [{ id: 'a', title: 'A', status: 'active', updatedAt: 1 }],
        });
        expect(resolveActiveWorkflowPhasePosition(snap)).toBeNull();
    });
});
