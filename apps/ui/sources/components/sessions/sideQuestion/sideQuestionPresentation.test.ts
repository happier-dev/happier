import { describe, expect, it } from 'vitest';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';

import {
  canContinueSideQuestionAsSideChat,
  joinSideQuestionCaption,
  presentSideQuestionContext,
  presentSideQuestionFailure,
  presentSideQuestionFix,
  presentSideQuestionRefusal,
  resolveSideQuestionFix,
} from './sideQuestionPresentation';

describe('side question caption', () => {
  it.each([
    ['native_fork', 'Forked from this conversation'],
    ['replay', 'From recent conversation'],
    ['none', 'No conversation yet'],
  ] as const)(
    'names the context the answering Run recorded (%s)',
    (mode, words) => {
      expect(
        joinSideQuestionCaption('Opus 5.5', presentSideQuestionContext(mode)),
      ).toBe(`Opus 5.5 · ${words}`);
    },
  );

  it('says nothing about context the Run has not recorded, and keeps either half alone', () => {
    expect(presentSideQuestionContext(undefined)).toBeNull();
    expect(joinSideQuestionCaption('Codex', null)).toBe('Codex');
    expect(
      joinSideQuestionCaption(null, presentSideQuestionContext('replay')),
    ).toBe('From recent conversation');
    expect(joinSideQuestionCaption(' ', null)).toBeNull();
  });
});

describe('side question fix', () => {
  const refusal = (errorCode: string) => ({
    ok: false as const,
    errorCode,
    error: errorCode,
  });

  it('offers one fix per typed cause', () => {
    expect(
      resolveSideQuestionFix({
        phase: 'failed',
        failure: null,
        refusal: refusal(SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING),
        signInAvailable: false,
      }),
    ).toBe('change_runner');
    expect(
      resolveSideQuestionFix({
        phase: 'failed',
        failure: null,
        refusal: refusal('machine_offline'),
        signInAvailable: false,
      }),
    ).toBe('try_again');
    expect(
      resolveSideQuestionFix({
        phase: 'stopped',
        failure: null,
        refusal: null,
        signInAvailable: false,
      }),
    ).toBe('ask_again');
    expect(
      resolveSideQuestionFix({
        phase: 'offline',
        failure: null,
        refusal: null,
        signInAvailable: false,
      }),
    ).toBe('try_again');
    expect(
      resolveSideQuestionFix({
        phase: 'failed',
        failure: { code: 'provider_endpoint_auth_required' },
        refusal: null,
        signInAvailable: true,
      }),
    ).toBe('sign_in');
    expect(
      resolveSideQuestionFix({
        phase: 'failed',
        failure: { code: SPAWN_SESSION_ERROR_CODES.BACKEND_DISABLED },
        refusal: null,
        signInAvailable: false,
      }),
    ).toBe('change_runner');
    expect(
      resolveSideQuestionFix({
        phase: 'failed',
        failure: { code: 'unexpected' },
        refusal: null,
        signInAvailable: false,
      }),
    ).toBe('try_again');
  });

  it('offers nothing while the question is working or answered', () => {
    expect(
      resolveSideQuestionFix({
        phase: 'running',
        failure: null,
        refusal: null,
        signInAvailable: false,
      }),
    ).toBeNull();
    expect(
      resolveSideQuestionFix({
        phase: 'answered',
        failure: null,
        refusal: null,
        signInAvailable: false,
      }),
    ).toBeNull();
  });

  it('names each fix with its own verb', () => {
    expect(
      ['ask_again', 'try_again', 'sign_in', 'change_runner'].map((fix) =>
        presentSideQuestionFix(fix as never),
      ),
    ).toEqual(['Ask again', 'Try again', 'Sign in', 'Change who answers']);
  });
});

describe('side question failure line', () => {
  it('says there is no answer when nobody can tell whether the question ran, because asking changes nothing', () => {
    const lost = { code: 'outcome_unknown' };
    expect(presentSideQuestionFailure({ phase: 'failed', failure: lost })).toBe('This side question couldn’t be answered.');
    expect(presentSideQuestionRefusal({ ok: false, errorCode: lost.code, error: lost.code })).toBe('This side question couldn’t be answered.');
  });

  it('says what helps when the session cannot start background work', () => {
    const code = 'execution_run_contribution_snapshot_unavailable';
    const refusal = presentSideQuestionRefusal({ ok: false, errorCode: code, error: 'Runner Agent binding immutable declaration source mismatch' });
    expect(refusal).toMatch(/stop the session.*send a message/);
    expect(presentSideQuestionFailure({ phase: 'failed', failure: { code } })).toBe(refusal);
  });
});

describe('Continue as side chat', () => {
  it('is offered for an answer and for a stopped Run its host can still continue (A7)', () => {
    expect(canContinueSideQuestionAsSideChat('answered', undefined)).toBe(true);
    expect(canContinueSideQuestionAsSideChat('stopped', { v: 1, state: 'recoverable_with_input' })).toBe(true);
    expect(canContinueSideQuestionAsSideChat('stopped', { v: 1, state: 'recoverable' })).toBe(true);
  });

  it('waits for the host to settle the continuation of an answered question', () => {
    expect(canContinueSideQuestionAsSideChat('answered', { v: 1, state: 'recovering' })).toBe(false);
    expect(canContinueSideQuestionAsSideChat('answered', { v: 1, state: 'recoverable_with_input' })).toBe(true);
  });

  it('is not offered while working, after a failure, or when the host cannot continue the Run', () => {
    expect(canContinueSideQuestionAsSideChat('running', { v: 1, state: 'current' })).toBe(false);
    expect(canContinueSideQuestionAsSideChat('failed', { v: 1, state: 'recoverable' })).toBe(false);
    expect(canContinueSideQuestionAsSideChat('answered', { v: 1, state: 'unavailable' })).toBe(false);
    expect(canContinueSideQuestionAsSideChat('stopped', { v: 1, state: 'unavailable' })).toBe(false);
    expect(canContinueSideQuestionAsSideChat('stopped', undefined)).toBe(false);
  });
});
