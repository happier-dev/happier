// @vitest-environment jsdom
import { act, createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { Action, defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginActionExecution } from '@happier-dev/plugin-ui';

import { ReviewPublicationOutcome, readTriageReviewPublication, triageReviewPublicationEffect, useTriageReviewPublicationActionV1, type TriageReviewPublicationAnswerV1 } from './reviewPublicationResult.js';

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

  it('keeps already published comments visible when another attempt is refused after the head moves', async () => {
    const answers = [settled([{ kind: 'published' }, failed]).answer, answered({ kind: 'rejected', reason: 'head_advanced' }).answer];
    let next = 0;
    const host = createPluginUiActionControlTestHost(async () => ({ ok: true, result: next++ }));
    const pluginId = 'example.source';
    function Publication() {
      const action = useTriageReviewPublicationActionV1({
        forgeName: 'Example',
        readAnswer: result => typeof result === 'number' ? answers[result] ?? null : null,
      });
      return createElement('div', null, createElement(Action.Control, {
        action: { pluginId, localId: 'publish' },
        title: 'Publish review',
        controller: action.controllerFor(() => ({})),
      }), action.outcome);
    }
    const mounted = await createPluginUiTestkit({
      identity: { instanceId: 'publication-retry', mountNonce: 'publication-retry-mount' },
      authorPlugin: { id: pluginId, version: '0.0.0' },
      surface: defineUiSurface(() => createElement(Publication)),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { actionControl: host.handler },
    });
    try {
      await act(async () => { await host.press('Publish review'); });
      expect(await mounted.getByText('Review partially published')).toBeDefined();
      await act(async () => { await host.press('Publish review'); });
      expect.soft(await mounted.queryByText('This attempt was skipped because the pull request changed')).toBeDefined();
      expect(await mounted.queryByText('1 comment was posted to Example.')).toBeDefined();
    } finally {
      await mounted.dispose();
    }
  });

  it.each([
    ['nothing arrived', settled([failed], { kind: 'failed', code: 'own_pull_request' }), 'Review not published'],
    ['a comment arrived', settled([{ kind: 'published' }, failed]), 'Review partially published'],
    ['only the summary arrived', settled([failed], { kind: 'failed', code: 'vote', externalRef: 'thread:1' }), 'Review partially published'],
    ['nobody knows', settled([failed, { kind: 'uncertain' }]), 'Publication outcome unknown'],
  ] as const)('names the result when %s', async (_name, { answer }, title) => {
    const mounted = await createPluginUiTestkit({
      identity: { instanceId: 'publication-title', mountNonce: 'publication-title-mount' },
      authorPlugin: { id: 'example.source', version: '0.0.0' },
      surface: defineUiSurface(() => createElement(ReviewPublicationOutcome, { reading: answer, requestedVerdict: 'requestChanges', forgeName: 'Example' })),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    });
    try {
      expect(await mounted.queryByText(title)).toBeDefined();
    } finally {
      await mounted.dispose();
    }
  });

  it('does not take a request waiting for approval for an unreadable answer', () => {
    const waiting = { status: 'success', result: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'review.submit' } } as const;
    expect(readTriageReviewPublication(waiting, () => null)).toEqual({ kind: 'approval' });
  });
});
