import { describe, expect, it } from 'vitest';

import { resolveReviewExecutionRunIntentInput } from './resolveReviewExecutionRunIntentInput';

describe('resolveReviewExecutionRunIntentInput', () => {
  it('refuses a predecessor engineIds intent on a new Run even with profile defaults', () => {
    expect(resolveReviewExecutionRunIntentInput({
      engineIds: ['coderabbit'], instructions: 'Review.', engines: { coderabbit: { focus: 'security' } },
    }, { engineId: 'deepsec', instructions: 'Review.' })).toEqual({ kind: 'invalid' });
  });

  it('fills partial run intent defaults while preserving selected comparison and transcript', () => {
    const sourceSession = { serverId: 'home-1', sessionId: 'source-session' };
    expect(resolveReviewExecutionRunIntentInput({
      comparisonId: 'comparison-1', includeSessionTranscript: true, sourceSession,
    }, { engineId: 'coderabbit', instructions: 'Review.' })).toMatchObject({
      kind: 'review_start', input: {
        reviewers: [{ kind: 'engine', engineId: 'coderabbit' }], instructions: 'Review.',
        comparisonId: 'comparison-1', includeSessionTranscript: true, sourceSession,
      },
    });
  });

  it('preserves an explicit roster when adding missing instructions from the run', () => {
    const reviewers = [
      { kind: 'engine', engineId: 'engine-1', modelId: 'model-a' },
      { kind: 'engine', engineId: 'engine-1', modelId: 'model-b' },
      { kind: 'session', session: { serverId: 'home-1', sessionId: 'reviewer-session' } },
    ];
    const resolved = resolveReviewExecutionRunIntentInput({ reviewers }, { engineId: 'ignored-engine', instructions: 'Review.' });
    expect(resolved).toMatchObject({ kind: 'review_start', input: { reviewers, instructions: 'Review.' } });
    if (resolved.kind !== 'review_start') throw new Error('Expected mixed review start');
    expect(resolved.input).not.toHaveProperty('engineIds');
  });

  it('does not replace an explicitly invalid roster with a default engine', () => {
    expect(resolveReviewExecutionRunIntentInput({ reviewers: [] }, { engineId: 'coderabbit', instructions: 'Review.' }))
      .toEqual({ kind: 'invalid' });
  });

  it('admits a prompt-only Review Start with the bound engine and canonical defaults', () => {
    expect(resolveReviewExecutionRunIntentInput(undefined, { engineId: 'coderabbit', instructions: 'Review.' }))
      .toMatchObject({ kind: 'review_start', input: {
        reviewers: [{ kind: 'engine', engineId: 'coderabbit' }], instructions: 'Review.',
        changeType: 'uncommitted', base: { kind: 'none' },
      } });
  });
});
