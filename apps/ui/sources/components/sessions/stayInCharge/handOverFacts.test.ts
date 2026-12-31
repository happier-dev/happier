import { expect, it } from 'vitest';

import type { WorkPiece } from '@/components/sessions/work/workPieces';
import { projectWork } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { describeHandOverSummary, readHandOverHelpers, type HandOverFacts } from './handOverFacts';

const piece = (title: string) => ({ title }) as WorkPiece;
const facts = (parts: Partial<HandOverFacts>): HandOverFacts => ({ helpers: [], goal: null, back: [], todo: [], paused: [], asking: [], question: null, asker: null, ...parts });
const summary = (parts: Partial<HandOverFacts>) => describeHandOverSummary({ facts: facts(parts), title: 'Summer window', names: 'Awnings' }).split('\n').slice(1);

it('takes the lead’s helpers along and leaves the steps of a Workflow with their run', () => {
    const helpers = ['Awnings', 'Flower boxes', 'Lights', 'Letter'];
    const statusFacts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({ active: true, activeAt: 1 }), 1);
    const projection = projectWork({ sessionId: 'lead', agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        describeAgentStatus: ({ status }) => status, describeProgress: () => '',
        reportSessions: [...helpers, '1 · Take the photos', '2 · Sort them', '3 · Hang them'].map((title, index) => ({ sessionId: title, managerSessionId: 'lead', title,
            agentId: null, facts: [], statusFacts, stalled: false, archived: false, ...(index < helpers.length ? {} : { origin: { kind: 'run_step', runId: 'photos' } }) })) });
    expect(projection.sessions).toHaveLength(7);
    expect(readHandOverHelpers(projection).map(({ title }) => title).sort()).toEqual([...helpers].sort());
});

it('counts what is done only once something came back', () => {
    expect(summary({ todo: [piece('Awnings')] })).toEqual(['Still to do: Awnings.']);
    expect(summary({ back: [piece('Flower boxes')], todo: [piece('Awnings')] })).toEqual(['Done: 1 of 2 pieces.', 'Still to do: Awnings.']);
});
