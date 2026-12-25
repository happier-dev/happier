import { describe, expect, it } from 'vitest';

import { readWorkflowActionOutputRefusalV1 } from './workflowActionOutputRefusalV1.js';

const id = (letter: string) => letter.repeat(43);
const published = { kind: 'published', externalRef: 'review:1' };
const uncertain = { kind: 'uncertain' };
const skipped = { kind: 'skippedPriorFailure' };
const failed = { kind: 'failed', code: 'own_pull_request' };
const failure = { class: 'permission', code: 'forge_forbidden', detail: 'The service refused this review.' };

function publish(outcomes: readonly unknown[], verdict?: unknown, extra: object = {}) {
  return readWorkflowActionOutputRefusalV1('acme.forge/actions/publish', {
    kind: 'settled',
    publication: {
      publicationPlanId: id('p'),
      entries: outcomes.map((outcome, index) => ({ happierCommentId: `comment-${index}`, publicationCorrelationId: id('e'), outcome })),
      verdict: verdict === undefined ? { kind: 'notRequested' } : { publicationCorrelationId: id('v'), outcome: verdict },
    },
    ...extra,
  });
}

describe('a review publication that did not arrive', () => {
  it('fails with the service refusal when nothing was published', () => {
    expect(publish([failed, skipped], skipped, { failure })).toEqual({ code: failure.code, message: failure.detail });
    expect(publish([], { ...failed, message: 'Ask another account.' })).toEqual({ code: failed.code, message: 'Ask another account.' });
  });

  it.each([
    ['one part arrived and one failed', [published, failed], undefined],
    ['the comments arrived and the verdict failed', [published], failed],
    ['the service left it open', [], uncertain],
  ])('says that some of it may be there when %s', (_name, entries, verdict) => {
    const refusal = publish(entries, verdict, { failure });
    expect(refusal?.code).toBe(failure.code);
    expect(refusal?.message).toContain(failure.detail);
    expect(refusal?.message).not.toBe(failure.detail);
    expect(publish(entries, verdict)?.message).toBeTruthy();
  });

  it('leaves a complete publication alone, also when only reading it back failed', () => {
    expect(publish([published], published)).toBeNull();
    expect(publish([published], undefined, { failure })).toBeNull();
    expect(publish([])).toBeNull();
  });

  const publicationPlan = {
    target: { providerId: 'forge', configuredAccountId: 'account-1', subtarget: null,
      entryRef: { sourceId: 'acme.forge/source', kindId: 'pull-request', collisionScope: 'repo:1', entryId: '5' } },
    baseRevision: 'base-1', headRevision: 'head-1', entries: [], verdict: { kind: 'approve', body: 'Good.' },
  };
  const refuse = (reason: string, input: unknown, extra: object = {}) =>
    readWorkflowActionOutputRefusalV1('acme.forge/actions/publish', { kind: 'rejected', reason, ...extra }, input);

  it.each(['head_advanced', 'head-advanced'])('fails before sending because the pull request moved (%s)', reason => {
    expect(refuse(reason, { publicationPlan })).toEqual({ code: 'head_advanced',
      message: 'Nothing was published because the pull request changed.' });
    expect(refuse(reason, { action: { pluginId: 'acme.forge', localId: 'publish' }, input: { publicationPlan } })?.code).toBe('head_advanced');
  });

  it('gives the service sentence for another refusal before sending, or a plain one', () => {
    expect(refuse('admission_failed', { publicationPlan }, { failure })).toEqual({ code: 'admission_failed', message: failure.detail });
    expect(refuse('dispatch-claim-failed', { publicationPlan })).toEqual({ code: 'dispatch_claim_failed', message: expect.any(String) });
  });

  it('keeps a refusal of an Action that publishes no review a normal result', () => {
    expect(refuse('head_advanced', { publicationPlan: { name: 'Release' } })).toBeNull();
    expect(refuse('head_advanced', { ref: 'main' })).toBeNull();
    expect(refuse('head_advanced', undefined)).toBeNull();
  });

  it('leaves other results of that kind alone', () => {
    expect(readWorkflowActionOutputRefusalV1('acme.forge/actions/labels', { kind: 'settled', failure })).toBeNull();
    expect(readWorkflowActionOutputRefusalV1('acme.forge/actions/labels', { kind: 'settled', publication: { url: 'x' }, failure })).toBeNull();
  });
});
