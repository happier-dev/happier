import { describe, expect, it } from 'vitest';

import type { ToolCall } from '@happier-dev/session-core/messages';
import { t } from '@/text';

import {
  isComposerTrayQuestion,
  isQuestionRoutedToManager,
  resolveAskUserQuestionFooterHint,
  resolveAskUserQuestionLead,
  resolveAskUserQuestionAnsweredByLabel,
  resolveAskUserQuestionRecommendation,
} from './askUserQuestionCardState';

describe('resolveAskUserQuestionAnsweredByLabel', () => {
  const profile = { name: null, firstName: null, lastName: null, username: null, avatarUrl: null };
  it.each([
    { serverId: 'home', accountId: 'other', profile, nameKey: 'message.accountActorUnnamedMember' },
    { serverId: 'home', accountId: 'other', profile: null, nameKey: 'message.accountActorFormerMember' },
    { serverId: 'other-home', accountId: 'self', profile, nameKey: 'message.accountActorUnnamedMember' },
    { serverId: 'home', accountId: 'self', profile: null, nameKey: 'message.accountActorFormerMember' },
  ] as const)('uses the shared Account name for $serverId / $accountId / $nameKey', actor => {
    expect(resolveAskUserQuestionAnsweredByLabel({ answeredBy: { kind: 'person', accountId: actor.accountId },
      serverId: actor.serverId, viewerScope: { serverId: 'home', accountId: 'self' },
      answeringAccountActor: { ...actor, v: 1 } })).toBe(t('workflows.run.answeredBy', { name: t(actor.nameKey) }));
  });
  it('retains the self sentence and keeps an unknown person distinct from a known unnamed Account', () => {
    expect(resolveAskUserQuestionAnsweredByLabel({ answeredBy: { kind: 'person', accountId: 'self' }, serverId: 'home',
      viewerScope: { serverId: 'home', accountId: 'self' }, answeringAccountActor: { v: 1, serverId: 'home', accountId: 'self', profile } }))
      .toBe(t('workflows.run.answeredByYou'));
    // An answer typed in the Agent's own terminal names nobody: it may well be the viewer's own.
    expect(resolveAskUserQuestionAnsweredByLabel({ answeredBy: { kind: 'person' } })).toBeNull();
    expect(resolveAskUserQuestionAnsweredByLabel({ answeredBy: { kind: 'person', accountId: 'unknown' }, serverId: 'home' }))
      .toBe(t('workflows.run.answeredByPerson'));
  });
});

describe('resolveAskUserQuestionLead', () => {
  it('says a non-blocking question keeps going on its stated assumption', () => {
    expect(
      resolveAskUserQuestionLead({
        questionV1: {
          mode: 'continue',
          assumption: 'Continuing with 409',
          lasting: false,
        },
        handler: null,
      }),
    ).toEqual({ kind: 'not_blocking', assumption: 'Continuing with 409' });
  });

  it('names the manager handling the question and stays quiet while it is reachable', () => {
    expect(
      resolveAskUserQuestionLead({
        questionV1: { mode: 'wait', lasting: false },
        handler: { name: 'Daily coordinator', availability: 'online' },
      }),
    ).toEqual({ kind: 'handler', name: 'Daily coordinator', away: null });
  });

  it('hands a question back to the person when its manager is stopped or offline', () => {
    expect(
      resolveAskUserQuestionLead({
        questionV1: {
          mode: 'continue',
          assumption: 'Using 409',
          lasting: false,
        },
        handler: { name: 'Daily coordinator', availability: 'stopped' },
      }),
    ).toEqual({ kind: 'handler', name: 'Daily coordinator', away: 'stopped' });
    expect(
      resolveAskUserQuestionLead({
        questionV1: { mode: 'wait', lasting: false },
        handler: { name: 'Daily coordinator', availability: 'offline' },
      }),
    ).toEqual({ kind: 'handler', name: 'Daily coordinator', away: 'offline' });
  });

  it('adds no lead line for an ordinary waiting question or a native one without question facts', () => {
    expect(
      resolveAskUserQuestionLead({
        questionV1: { mode: 'wait', lasting: true },
        handler: null,
      }),
    ).toBeNull();
    expect(
      resolveAskUserQuestionLead({ questionV1: undefined, handler: null }),
    ).toBeNull();
  });
});

describe('resolveAskUserQuestionRecommendation', () => {
  const install = { options: [{ label: 'Internal track', answerValue: 'internal' }, { label: 'Sideload the APK', answerValue: 'sideload' }] };
  const device = { options: [] };
  it('marks the one choice the agent recommends, by its label or its id', () => {
    expect(resolveAskUserQuestionRecommendation({ recommendation: 'Internal track', questions: [device, install] }))
      .toEqual({ kind: 'choice', questionIndex: 1, optionIndex: 0 });
    expect(resolveAskUserQuestionRecommendation({ recommendation: ' sideload ', questions: [install] }))
      .toEqual({ kind: 'choice', questionIndex: 0, optionIndex: 1 });
  });
  it('keeps a recommendation that names no single choice as its own words', () => {
    expect(resolveAskUserQuestionRecommendation({ recommendation: 'Use the internal track; drafts can be re-seeded', questions: [install] }))
      .toEqual({ kind: 'note', text: 'Use the internal track; drafts can be re-seeded' });
    expect(resolveAskUserQuestionRecommendation({ recommendation: 'Internal track', questions: [install, install] }))
      .toEqual({ kind: 'note', text: 'Internal track' });
  });
  it('shows nothing when the agent made no recommendation', () => {
    expect(resolveAskUserQuestionRecommendation({ recommendation: undefined, questions: [install] })).toBeNull();
  });
});

describe('resolveAskUserQuestionFooterHint', () => {
  it('counts progress while a multi-question request is incomplete', () => {
    expect(
      resolveAskUserQuestionFooterHint({ total: 2, answered: 1 }),
    ).toEqual({ kind: 'progress', answered: 1, total: 2 });
  });

  // An Agent's own question holds its turn open and a waiting Happier ask starts the next one. The answer is
  // the next thing either works with, so the card does not promise a turn it cannot tell apart.
  it('states the consequence of answering once every question has an answer', () => {
    expect(resolveAskUserQuestionFooterHint({ total: 2, answered: 2 })).toEqual({ kind: 'next_step' });
    expect(resolveAskUserQuestionFooterHint({ total: 1, answered: 0 })).toEqual({ kind: 'next_step' });
  });
});

describe('isQuestionRoutedToManager', () => {
  const question = (permission?: ToolCall['permission']): ToolCall =>
    ({ id: 'q1', name: 'AskUserQuestion', state: 'running', input: {}, createdAt: 1, startedAt: 1, completedAt: null, description: null, result: null, permission }) as ToolCall;
  const request = (currentHandler: unknown) => ({ tool: 'AskUserQuestion', arguments: {}, currentHandler });

  it('is true while a manager Session handles it, and once a manager answered it', () => {
    expect(isQuestionRoutedToManager({ tool: question(), agentState: { requests: { q1: request({ kind: 'session', sessionId: 'manager-1' }) } } as never })).toBe(true);
    expect(isQuestionRoutedToManager({ tool: question({ id: 'q1', status: 'approved', answeredBy: { kind: 'session', sessionId: 'manager-1' } }), agentState: null })).toBe(true);
  });

  it('is false for a question the person handles or answered', () => {
    expect(isQuestionRoutedToManager({ tool: question(), agentState: { requests: { q1: request({ kind: 'person' }) } } as never })).toBe(false);
    expect(isQuestionRoutedToManager({ tool: question({ id: 'q1', status: 'approved', answeredBy: { kind: 'person' } }), agentState: null })).toBe(false);
    expect(isQuestionRoutedToManager({ tool: question(), agentState: null })).toBe(false);
  });
});

describe('isComposerTrayQuestion', () => {
  it('hosts a question that waits for its answer and leaves a question that keeps working in the transcript', () => {
    expect(isComposerTrayQuestion({ tool: 'AskUserQuestion', kind: 'user_action' })).toBe(true);
    expect(isComposerTrayQuestion({ tool: 'AskUserQuestion', kind: 'user_action',
      questionV1: { mode: 'wait', lasting: false } })).toBe(true);
    expect(isComposerTrayQuestion({ tool: 'AskUserQuestion', kind: 'user_action',
      questionV1: { mode: 'continue', assumption: 'Fixes', lasting: false } })).toBe(false);
    expect(isComposerTrayQuestion({ tool: 'Bash', kind: 'permission' })).toBe(false);
  });
});
