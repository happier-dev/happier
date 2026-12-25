import { describe, expect, it } from 'vitest';
import type { PluginActionExecution } from '@happier-dev/plugin-ui';

import { readTriageReviewPublication, triageReviewPublicationEffect, type TriageReviewPublicationAnswerV1 } from './reviewPublicationResult.js';

type Settled = Extract<TriageReviewPublicationAnswerV1, { kind: 'settled' }>;
type Entry = Settled['publication']['entries'][number]['outcome'];
type Verdict = Extract<Settled['publication']['verdict'], { outcome: unknown }>['outcome'];

const answered = (answer: TriageReviewPublicationAnswerV1 | null) => ({
  execution: { status: 'success', result: {} } as PluginActionExecution<unknown>, answer,
});
const settled = (entries: readonly Entry[], verdict?: Verdict, extra: Partial<Settled> = {}) => answered({
  kind: 'settled',
  publication: {
    publicationPlanId: 'P'.repeat(43),
    entries: entries.map((outcome, index) => ({ happierCommentId: `c${index}`, publicationCorrelationId: 'C'.repeat(43), outcome })),
    verdict: verdict === undefined ? { kind: 'notRequested' } : { publicationCorrelationId: 'V'.repeat(43), outcome: verdict },
  },
  ...extra,
});
const errored = (code: string) => ({
  execution: { status: 'error', code, message: code, retryable: false } as PluginActionExecution<unknown>, answer: null,
});
const failed: Entry = { kind: 'failed', code: 'refused' };

describe('what a publication answer means for the entry', () => {
  it.each([
    ['nothing pressed yet', { execution: { status: 'idle' } as const, answer: null }, false, false],
    ['published', settled([{ kind: 'published' }], { kind: 'published' }), true, false],
    ['partly failed', settled([{ kind: 'published' }, failed]), true, false],
    ['one comment uncertain', settled([{ kind: 'published' }, { kind: 'uncertain' }]), true, true],
    ['the verdict uncertain', settled([], { kind: 'uncertain' }), true, true],
    ['nothing published', settled([failed, { kind: 'skippedPriorFailure' }], { kind: 'skippedPriorFailure' }), false, false],
    ['a failed verdict whose summary landed', settled([failed], { kind: 'failed', code: 'vote', externalRef: 'thread:1' }), true, false],
    ['published but not recorded', settled([{ kind: 'published' }], undefined, { unrecorded: { title: 't', description: 'd' } }), true, true],
    ['refused before sending', answered({ kind: 'rejected', reason: 'unsupported_anchor' }), false, false],
    ['refused because the entry has new commits', answered({ kind: 'rejected', reason: 'head_advanced' }), true, false],
    ['refused because the entry was closed', answered({ kind: 'rejected', reason: 'state-changed' }), true, false],
    ['a declined confirmation', errored('plugin_action_current_intent_rejected'), false, false],
    ['an Action that was never admitted', errored('action_not_admitted'), false, false],
    ['an error', errored('provider_transport_failed'), true, false],
    ['an unknown outcome', { execution: { status: 'outcomeUnknown', code: 'timeout', message: '' } as const, answer: null }, true, true],
    ['an unreadable answer', answered(null), true, true],
  ] as const)('%s', (_name, { execution, answer }, mayHaveChanged, mustReload) => {
    expect(triageReviewPublicationEffect(readTriageReviewPublication(execution, () => answer))).toEqual({ mayHaveChanged, mustReload });
  });

  it('does not take a request waiting for approval for an unreadable answer', () => {
    const waiting = { status: 'success', result: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'review.submit' } } as const;
    expect(readTriageReviewPublication(waiting, () => null)).toEqual({ kind: 'approval' });
  });
});
