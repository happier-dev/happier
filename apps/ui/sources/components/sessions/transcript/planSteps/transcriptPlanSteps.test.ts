import { describe, expect, it } from 'vitest';

import type { SessionWorkStateSnapshot } from '@/sync/domains/session/workState/sessionWorkStateTypes';

import { projectTranscriptPlanSteps, resolveTranscriptPlanStepIdForSeq } from './transcriptPlanSteps';

function snapshot(items: SessionWorkStateSnapshot['items']): SessionWorkStateSnapshot {
    return { v: 1, backendId: 'claude', updatedAt: 1, items };
}

describe('transcript plan steps', () => {
    const plan = snapshot([
        { id: 'goal', kind: 'goal', origin: 'vendor', status: 'active', title: 'Ship it', updatedAt: 1, startedSeq: 1 },
        { id: 's1', kind: 'todo', origin: 'vendor', status: 'complete', title: 'Reproduce', updatedAt: 1, startedSeq: 3, completedSeq: 6 },
        { id: 's2', kind: 'todo', origin: 'vendor', status: 'active', title: 'Fix', updatedAt: 1, startedSeq: 6 },
        { id: 's3', kind: 'todo', origin: 'vendor', status: 'pending', title: 'Verify', updatedAt: 1 },
    ]);

    it('keeps started task/todo items with their place in the plan and drops goals and unstarted steps', () => {
        const steps = projectTranscriptPlanSteps(plan);
        expect(steps?.steps.map((step) => [step.id, step.position, step.total, step.completedSeq])).toEqual([
            ['s1', 1, 3, 6],
            ['s2', 2, 3, null],
        ]);
        expect(projectTranscriptPlanSteps(snapshot([plan.items[3]!]))).toBeNull();
    });

    it('assigns a row after the start up to and including the completion; an open step takes everything after its start', () => {
        const steps = projectTranscriptPlanSteps(plan);
        expect([3, 4, 6, 7, 100].map((seq) => resolveTranscriptPlanStepIdForSeq(steps, seq))).toEqual([null, 's1', 's1', 's2', 's2']);
        expect(resolveTranscriptPlanStepIdForSeq(steps, null)).toBeNull();
    });

    it('gives an overlapping row to the most recently started step', () => {
        const steps = projectTranscriptPlanSteps(snapshot([
            { id: 'a', kind: 'task', origin: 'vendor', status: 'active', title: 'A', updatedAt: 1, startedSeq: 2 },
            { id: 'b', kind: 'task', origin: 'vendor', status: 'complete', title: 'B', updatedAt: 1, startedSeq: 4, completedSeq: 6 },
        ]));
        expect([3, 5, 7].map((seq) => resolveTranscriptPlanStepIdForSeq(steps, seq))).toEqual(['a', 'b', 'a']);
    });

    it('keeps one projection for an equal plan', () => {
        const first = projectTranscriptPlanSteps(plan);
        expect(projectTranscriptPlanSteps(snapshot([...plan.items]), first)).toBe(first);
    });
});
