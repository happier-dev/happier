import { describe, expect, it } from 'vitest';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { readEffectiveReviewFindings } from './readEffectiveReviewFindings';

describe('readEffectiveReviewFindings', () => {
  it('projects ordered retained answers while preserving publication evidence and the original Run', () => {
    const runRef = { runId: 'review', callId: 'call', backendId: 'claude' };
    const question = { id: 'policy', text: 'Which policy applies?', status: 'open' as const };
    const payload: ReviewFindingsV2 = { runRef, summary: 'Review', overviewMarkdown: 'Review complete',
      findings: [], questions: [question], assumptions: [], generatedAtMs: 1,
      publication: { findings: [{ id: 'finding', published: true, publishedMessageRef: 'receipt' }] } };
    const parent: ExecutionRunState = { ...runRef, sidechainId: 'sidechain', sessionId: 'session', depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: '',
      permissionMode: 'read-only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
      status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
      structuredMeta: { kind: 'review_findings.v2', payload } };
    const answer = (id: string, at: number, status: 'answered' | 'superseded'): ExecutionRunState => ({
      ...parent, runId: id, callId: id, startedAtMs: at, finishedAtMs: at,
      structuredMeta: { kind: 'review_follow_up.v1', payload: { parentRunRef: runRef, threadId: id,
        requestMarkdown: 'Use the documented policy', answerMarkdown: 'Understood', generatedAtMs: at,
        replyToQuestionId: question.id, questions: [{ ...question, status }] } },
    });
    const later = answer('later', 4, 'superseded');
    const earlier = answer('earlier', 3, 'answered');
    const otherSession = { ...answer('other-session', 5, 'answered'), sessionId: 'other-session' };
    const result = readEffectiveReviewFindings(parent, new Map([
      [later.runId, later], [parent.runId, parent], [earlier.runId, earlier], [otherSession.runId, otherSession],
    ]));
    expect(result).toMatchObject({ questions: [{ ...question, status: 'superseded' }], publication: payload.publication });
    expect(payload.questions).toEqual([question]);
  });
});
