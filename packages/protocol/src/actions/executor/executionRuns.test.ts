import { describe, expect, it } from 'vitest';
import { withExecutionRunStartFailureDetails } from '../../execution/runs/responseSchemas.js';
import { readActionOutputDiagnostic, withActionFailureDiagnostic } from './actionFailureDiagnostic.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1 } from '../actionIds.js';
import type { ActionExecutorContext } from './types.js';
import { fanoutStarts, prepareRunStartPresetV1, readFanoutStartError } from './executionRuns.js';

describe('executionRuns fanout typed failure preservation', () => {
  it('preserves typed failure envelope fields and diagnostics through readFanoutStartError', () => {
    const failureCause = {
      phase: 'review.launch',
      errorClass: 'HttpStatusError',
      errorCode: 'account_disconnected',
      httpStatus: 403,
    } as const;
    const returned = withActionFailureDiagnostic({
      ok: false as const,
      errorCode: 'review_engine_unavailable',
      error: 'Reconnect the reviewer account.',
      requestId: 'req-returned-1',
      failureCause,
      details: withExecutionRunStartFailureDetails({ reason: 'account_disconnected' }, 'noRunCreated'),
      effectAttempted: false,
    }, { phase: 'review.launch', causeKind: 'access_denied' });

    const projected = readFanoutStartError(returned);
    expect(projected).toEqual({
      errorCode: 'review_engine_unavailable',
      error: 'Reconnect the reviewer account.',
      requestId: 'req-returned-1',
      failureCause,
      effectAttempted: false,
      details: withExecutionRunStartFailureDetails({ reason: 'account_disconnected' }, 'noRunCreated'),
    });
    expect(readActionOutputDiagnostic(projected)).toMatchObject({
      phase: 'review.launch',
      causeKind: 'access_denied',
    });

    const thrown = Object.assign(new Error('Private transport prose'), {
      ok: false as const,
      errorCode: 'review_narrator_unavailable',
      error: 'Reconnect the narrator account.',
      requestId: 'req-thrown-1',
      failureCause: {
        phase: 'review.narration',
        errorClass: 'HttpStatusError',
        errorCode: 'account_disconnected',
        httpStatus: 403,
      },
      details: withExecutionRunStartFailureDetails({ reason: 'account_disconnected' }, 'noRunCreated'),
      effectAttempted: false,
    });
    expect(readFanoutStartError(thrown)).toEqual({
      errorCode: 'review_narrator_unavailable',
      error: 'Reconnect the narrator account.',
      requestId: 'req-thrown-1',
      failureCause: {
        phase: 'review.narration',
        errorClass: 'HttpStatusError',
        errorCode: 'account_disconnected',
        httpStatus: 403,
      },
      effectAttempted: false,
      details: withExecutionRunStartFailureDetails({ reason: 'account_disconnected' }, 'noRunCreated'),
    });
  });

  it('preserves typed failureCause, requestId, details, and effectAttempted across fanoutStarts returned and thrown failures', async () => {
    const returnedCause = {
      phase: 'review.launch',
      errorClass: 'HttpStatusError',
      errorCode: 'account_disconnected',
      httpStatus: 403,
    } as const;
    const thrownCause = {
      phase: 'execution.run.start',
      errorClass: 'HttpStatusError',
      errorCode: 'rate_limited',
      httpStatus: 429,
    } as const;

    const results = await fanoutStarts({
      keys: ['returned-refusal', 'thrown-refusal'],
      startOne: async (key) => {
        if (key === 'returned-refusal') {
          return {
            ok: false,
            errorCode: 'review_engine_unavailable',
            error: 'Reconnect the reviewer account.',
            requestId: 'req-fanout-returned',
            failureCause: returnedCause,
            details: withExecutionRunStartFailureDetails({ reason: 'account_disconnected' }, 'noRunCreated'),
            effectAttempted: false,
          };
        }
        throw new Error('Wrapper error', {
          cause: {
            ok: false,
            errorCode: 'provider_rate_limited',
            error: 'Provider rate limit reached.',
            requestId: 'req-fanout-thrown',
            failureCause: thrownCause,
            details: withExecutionRunStartFailureDetails({ retryAfterSeconds: 30 }, 'noRunCreated'),
            effectAttempted: false,
          },
        });
      },
    });

    expect(results).toEqual([
      {
        key: 'returned-refusal',
        ok: false,
        errorCode: 'review_engine_unavailable',
        error: 'Reconnect the reviewer account.',
        requestId: 'req-fanout-returned',
        failureCause: returnedCause,
        effectAttempted: false,
        details: withExecutionRunStartFailureDetails({ reason: 'account_disconnected' }, 'noRunCreated'),
      },
      {
        key: 'thrown-refusal',
        ok: false,
        errorCode: 'provider_rate_limited',
        error: 'Provider rate limit reached.',
        requestId: 'req-fanout-thrown',
        failureCause: thrownCause,
        effectAttempted: false,
        details: withExecutionRunStartFailureDetails({ retryAfterSeconds: 30 }, 'noRunCreated'),
      },
    ]);
  });
});


describe('held Workflow Preset starts', () => {
  const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
  const codexKey = buildBackendTargetKeyV2(codex);
  const claudeKey = buildBackendTargetKeyV2(claude);
  const preset = LaunchProfileV2Schema.parse({
    v: SESSION_PRESET_BODY_VERSION, id: 'held-preset', name: 'Held Preset', createdAt: 1, updatedAt: 1,
    preferredAgentTargetKey: claudeKey, approvalProfileId: 'profile:held',
  });

  it.each([
    { actionId: EXECUTION_RUN_START_ACTION_ID_V1, fields: ['backendTarget'],
      input: { presetId: preset.id, backendTarget: codex, intent: 'agent', instructions: 'Check the docs.',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
      expected: { backendTarget: claude, approvalProfileId: 'profile:held' } },
    { actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, fields: ['backendTargetKeys'],
      input: { launchProfileId: preset.id, backendTargetKeys: [codexKey] },
      expected: { backendTargetKeys: [claudeKey], approvalProfileId: 'profile:held' } },
    { actionId: REVIEW_START_ACTION_ID_V1, fields: ['reviewers'],
      input: { launchProfileId: preset.id, reviewers: [{ kind: 'engine', engineId: codexKey }] },
      expected: { reviewers: [{ kind: 'engine', engineId: claudeKey, approvalProfileId: 'profile:held' }] } },
  ])('starts $actionId with the held Preset after live access is withdrawn', async ({ actionId, input, fields, expected }) => {
    const caller: ActionExecutorContext = {
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } },
    };
    const context = { ...caller, workflowAgentDefault: { actionId, fields },
      readHeldWorkflowRunStartPreset: (id: string) => id === preset.id ? preset : null };
    const reads: string[] = [];
    const result = await prepareRunStartPresetV1(actionId, input, context, {
      profileActionExecute: async request => {
        reads.push(request.actionId);
        return { ok: true, result: { status: 'unavailable', reason: 'not_found' } };
      },
    });
    expect(result).toMatchObject({ ok: true, input: expected });
    expect(reads).toEqual([]);
  });
});
