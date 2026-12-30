import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_VIEWPORT_PRESETS } from '@happier-dev/protocol/browser/input/v1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';

import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';

const execute = vi.fn();
const resolveSessionTarget = vi.fn(async () => ({ ok: true as const, sessionId: 'sess-review-1' }));
const createCliActionExecutorFromCredentials = vi.fn(() => ({ execute, resolveSessionTarget }));
const createCliActionExecutor = vi.fn(() => ({ execute }));
const resolveSessionTransportContext = vi.fn();
const ensureCliActionPolicySettings = vi.fn();

vi.mock('@/session/actions/createCliActionExecutorFromCredentials', () => ({
  createCliActionExecutorFromCredentials,
}));
vi.mock('@/session/actions/createCliActionExecutor', () => ({
  createCliActionExecutor,
}));
vi.mock('@/session/services/resolveSessionTransportContext', () => ({
  resolveSessionTransportContext,
}));
vi.mock('@/session/actions/ensureCliActionPolicySettings', () => ({
  ensureCliActionPolicySettings,
}));

describe('happier session review start command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    execute.mockReset();
  });

  const testers = [
    { kind: 'session', session: { serverId: 'home', sessionId: 'tester-one' } },
    { kind: 'session', session: { serverId: 'home', sessionId: 'tester-two' } },
  ];
  const qa = ['review', 'start', 'sess-review', '--qa', '--testers', JSON.stringify(testers),
    '--instructions', 'Save and reload.', '--target-size', 'phone', '--json'];
  const app = { url: 'http://localhost:5173/ledger' };
  const deps = { readCredentialsFn: async () => ({ token: 'test-token', encryption: null, credentialProvenance: 'api_token' as const }) };

  it('sends a single Try it step through the existing review action and returns its refusal unchanged', async () => {
    execute.mockResolvedValueOnce({ ok: false, errorCode: 'action_disabled', error: 'Review is disabled.' });
    const { handleSessionCommand } = await import('../handleSessionCommand');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand([...qa, '--app', app.url], deps);
      const { width, height } = BROWSER_VIEWPORT_PRESETS.phone;
      expect(execute).toHaveBeenCalledExactlyOnceWith('review.start', ReviewStartInputSchema.parse({
        sessionId: 'sess-review-1', reviewers: testers, instructions: 'Save and reload.',
        steps: [{ kind: 'try', reviewers: testers, instructions: 'Save and reload.',
          tryIt: { app, targets: [{ targetId: 'phone', kind: 'browser', viewport: { width, height } }] } }],
      }), expect.objectContaining({ surface: 'cli', defaultSessionId: 'sess-review-1' }));
      expect(output.json()).toMatchObject({ ok: false, kind: 'session_review_start', error: { code: 'action_disabled' } });
    } finally {
      output.restore();
    }
  });

  it('surfaces the review input refusal for a missing app address', async () => {
    const { handleSessionCommand } = await import('../handleSessionCommand');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(qa, deps);
      expect(output.json()).toMatchObject({ ok: false, kind: 'session_review_start',
        error: { code: 'invalid_arguments', message: expect.stringContaining('tryIt.app') } });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      output.restore();
    }
  });
  it('returns the admitted Workflow and Review round for a composed selection', async () => {
    const run = { id: 'review-workflow', sourceArtifactId: null, ownerAccountId: 'account', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      origin: { kind: 'direct' }, state: 'running', revision: 1, machineId: 'machine',
      workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const reviewRound = { reviewId: 'review', roundOrdinal: 1 };
    execute.mockResolvedValueOnce({ ok: true, result: { run, admission: 'created', reviewRound } });
    const { handleSessionCommand } = await import('../handleSessionCommand');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(
        ['review', 'start', 'sess-review', '--engines', 'engine-1,engine-2', '--instructions', 'Review.', '--json'],
        { readCredentialsFn: async () => ({ token: 'hap_v1_token_secret', encryption: null, credentialProvenance: 'api_token' as const }) },
      );
      expect(output.json()).toMatchObject({ ok: true, kind: 'session_review_start', data: {
        sessionId: 'sess-review-1', workflow: { runId: run.id, origin: run.origin }, reviewRound,
      } });
    } finally {
      output.restore();
    }
  });

  it('selects the public Action transport before legacy Session bootstrap for API tokens', async () => {
    const reviewRound = { reviewId: 'direct-review', roundOrdinal: 1 };
    const results = [{ key: 'step-1-reviewer-1', ok: true, result: { runId: 'review-1' } }];
    execute.mockResolvedValueOnce({ ok: true, result: { intent: 'review', sessionId: 'sess-review-1', reviewRound, results } });
    const { handleSessionCommand } = await import('../handleSessionCommand');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(
        ['review', 'start', 'sess-review', '--engines', 'engine-1', '--instructions', 'Review.', '--json'],
        { readCredentialsFn: async () => ({ token: 'hap_v1_token_secret', encryption: null, credentialProvenance: 'api_token' as const }) },
      );

      expect(createCliActionExecutorFromCredentials).toHaveBeenCalledTimes(1);
      expect(resolveSessionTarget).toHaveBeenCalledWith('sess-review');
      expect(createCliActionExecutor).not.toHaveBeenCalled();
      expect(resolveSessionTransportContext).not.toHaveBeenCalled();
      expect(ensureCliActionPolicySettings).not.toHaveBeenCalled();
      expect(execute).toHaveBeenCalledWith(
        'review.start',
        expect.objectContaining({ reviewers: [{ kind: 'engine', engineId: 'engine-1' }], instructions: 'Review.', changeType: 'uncommitted', base: { kind: 'none' } }),
        expect.objectContaining({ surface: 'cli', defaultSessionId: 'sess-review-1' }),
      );
      expect(output.json()).toMatchObject({ ok: true, kind: 'session_review_start', data: { results, reviewRound } });
    } finally {
      output.restore();
    }
  });

  it('preserves a whole-input mixed roster and explicitly selected transcript source', async () => {
    execute.mockResolvedValueOnce({ ok: true, result: { intent: 'review', sessionId: 'sess-review-1', results: [
      { key: 'step-1-reviewer-1', ok: true, result: { runId: 'review-mixed-1' } },
      { key: 'step-1-reviewer-2', ok: true, result: { runId: 'review-mixed-2' } },
      { key: 'step-1-reviewer-3', ok: true, result: { runId: 'review-mixed-3' } },
    ] } });
    const { handleSessionCommand } = await import('../handleSessionCommand');
    const reviewers = [
      { kind: 'engine', engineId: 'engine-1', modelId: 'model-a', options: { effort: 'high' }, includeSessionTranscript: true },
      { kind: 'engine', engineId: 'engine-1', modelId: 'model-b', approvalProfileId: 'approval-b' },
      { kind: 'session', session: { serverId: 'home-1', sessionId: 'reviewer-session' } },
      { kind: 'person', principal: { kind: 'account', accountId: 'reviewer-person' }, required: true },
    ];
    const sourceSession = { serverId: 'home-1', sessionId: 'source-session' };
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(
        ['review', 'start', 'sess-review', '--input-json', JSON.stringify({
          reviewers, instructions: 'Review the claim.', sourceSession,
          outputs: ['walkthrough'], scope: 'changes',
        }), '--json'],
        { readCredentialsFn: async () => ({ token: 'hap_v1_token_secret', encryption: null, credentialProvenance: 'api_token' as const }) },
      );

      expect(output.json()).toEqual(expect.objectContaining({ ok: true, kind: 'session_review_start' }));
      expect(execute).toHaveBeenCalledWith('review.start', expect.objectContaining({
        reviewers, sourceSession, outputs: ['walkthrough'], scope: 'changes',
      }), expect.objectContaining({ surface: 'cli', defaultSessionId: 'sess-review-1' }));
    } finally {
      output.restore();
    }
  });

  it('reports an unknown start outcome when the selected reviewer receipt is missing', async () => {
    execute.mockResolvedValueOnce({ ok: true, result: { intent: 'review', sessionId: 'sess-review-1', results: [] } });
    const { handleSessionCommand } = await import('../handleSessionCommand');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(
        ['review', 'start', 'sess-review', '--engines', 'engine-1', '--instructions', 'Review.', '--json'],
        { readCredentialsFn: async () => ({ token: 'hap_v1_token_secret', encryption: null, credentialProvenance: 'api_token' as const }) },
      );
      expect(output.json()).toMatchObject({ ok: false, kind: 'session_review_start', error: { code: 'action_outcome_unknown' } });
    } finally {
      output.restore();
    }
  });
});
