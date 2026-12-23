import { describe, expect, it } from 'vitest';

import { REVIEW_START_ACTION_ID_V1 } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { bindContextualActionToolInput } from './actionToolContext.js';

const startInput = {
  cwd: '/repo',
  scope: 'repository',
  instructions: 'Review the repository.',
  reviewers: [{ kind: 'engine', engineId: 'opencode', includeSessionTranscript: false }],
} as const;
const context = { defaultSessionId: 'caller-session' };

describe('Review tool input on a Session-bound host', () => {
  it.each([
    [REVIEW_START_ACTION_ID_V1, startInput],
    ['review.walkthrough', { runId: 'review-run', comparisonId: 'comparison' }],
    ['review.explain_findings', { runId: 'review-run', cwd: '/repo', resultId: 'result',
      expectedRevision: 1, findingIds: [{ runId: 'review-run', findingId: 'finding' }] }],
  ] as const)('admits explicitly detached %s', (actionId, input) => {
    const schema = getActionSpec(actionId).inputSchema;
    const detached = { ...input, target: { kind: 'detached' } };
    expect(schema.safeParse(detached).success).toBe(true);

    const bound = bindContextualActionToolInput({ actionId, input: detached, context });
    expect(schema.safeParse(bound).success).toBe(true);
    expect(bound).toBe(detached);
  });

  it('defaults the attached Session and leaves an explicit contradictory target for validation', () => {
    const actionId = REVIEW_START_ACTION_ID_V1;
    const schema = getActionSpec(actionId).inputSchema;
    const attached = bindContextualActionToolInput({ actionId, input: startInput, context });
    expect(schema.safeParse(attached).success).toBe(true);
    expect(attached).toMatchObject({ sessionId: 'caller-session' });

    const contradictory = { ...startInput, sessionId: 'other-session', target: { kind: 'detached' } };
    const bound = bindContextualActionToolInput({ actionId, input: contradictory, context });
    expect(bound).toBe(contradictory);
    expect(schema.safeParse(bound).success).toBe(false);
  });
});
