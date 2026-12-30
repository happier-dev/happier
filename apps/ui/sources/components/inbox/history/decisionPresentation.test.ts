import { expect, it } from 'vitest';

import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { projectDecisionHistory } from '@/activity/history/projectDecisionHistory';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { canCorrect } from '@/sync/ops/questionCorrection/questionCorrection';
import { describeDecisionAnswer, describeReplacingAnswer, describeWholeDecision, readDecisionPicture } from './decisionPresentation';

it('remembers a decision with its answer, the corrected one once there is one', () => {
    const scope = { serverId: 'home', accountId: 'person' };
    const { questions } = normalizeAskUserQuestionInput({ questions: [{ question: 'When does it go out?', header: 'When',
        options: [{ label: 'Tuesday', description: '' }, { label: 'Thursday', description: '' }] }] })!;
    const key = questions[0]!.answerKey;
    const row = {
        key: 'row', kind: 'question', tool: 'AskUserQuestion', status: 'approved', questions,
        occurrence: { ...scope, sessionId: 'session', requestId: 'request' }, source: { scope, sessionId: 'session' }, askingSession: {},
        answer: { values: { [key]: ['Thursday'] }, described: { [key]: 'Thursday' } },
        memorySeed: { kind: 'absent', reason: 'transcript_required' },
    } satisfies DecisionHistoryRow;
    expect(describeWholeDecision(row)).toBe('When does it go out? Thursday');
    expect(describeWholeDecision(row, { answers: { [key]: ['Tuesday'] } })).toBe('When does it go out? Tuesday');
    const corrected = (answer: string) => ({ status: 'arrived' as const, localId: 'correction', at: 1, draft: { answers: { [key]: [answer] } } });
    expect(describeReplacingAnswer(row, corrected('Tuesday'))).toBe('Tuesday');
    expect(describeReplacingAnswer(row, corrected('Thursday'))).toBeNull();
});

it('never shows, remembers or corrects an answer that was a secret, not even one an older record kept', () => {
    const session = createSessionFixture({ id: 'session', agentState: { requests: {}, completedRequests: { request: {
        tool: 'AskUserQuestion', kind: 'user_action', status: 'approved', createdAt: 10, completedAt: 20,
        arguments: { questions: [{ question: 'Which shop?', options: [] }, { question: 'Its key?', options: [], isSecret: true }] },
        answers: { 'Which shop?': ['The big one'], 'Its key?': ['hunter2'] }, answerDetails: { 'Its key?': { note: 'hunter2' } },
    } } } });
    const [row] = projectDecisionHistory([{ scope: { serverId: 'home', accountId: 'person' }, sessionId: 'session', session }]);
    expect(describeDecisionAnswer(row!)).toBe('The big one');
    expect(describeWholeDecision(row!)).toBe('Which shop? The big one');
    expect(JSON.stringify(row!.answer)).not.toContain('hunter2');
    expect(canCorrect(row!)).toEqual({ ok: false, reason: 'secret_answer' });
});

it('leads a decision with the picture of what was chosen, else with what the question was about', () => {
    const picture = (artifactId: string) => ({ artifactId, bodyVersion: 1, description: artifactId });
    const { questions } = normalizeAskUserQuestionInput({ questions: [{ id: 'behind', question: 'What goes behind the pieces?', selection: 'single', picture: picture('page'),
        options: [{ id: 'colour', label: 'One colour each', picture: picture('colours') }, { id: 'grey', label: 'The same light grey', picture: picture('greys') }, { id: 'none', label: 'Nothing' }] }] })!;
    const row = { questions, answer: { values: { behind: ['colour'] } } };
    expect(readDecisionPicture(row)?.artifactId).toBe('colours');
    const corrected = (value: string, status: 'arrived' | 'failed') => ({ status, localId: 'correction', at: 1, reason: { kind: 'unchanged' as const }, draft: { answers: { behind: [value] } } }) as never;
    expect(readDecisionPicture(row, corrected('grey', 'arrived'))?.artifactId).toBe('greys');
    expect(readDecisionPicture(row, corrected('grey', 'failed'))?.artifactId).toBe('colours');
    expect(readDecisionPicture(row, corrected('none', 'arrived'))?.artifactId).toBe('page');
    expect(readDecisionPicture({ questions: undefined })).toBeNull();
});
