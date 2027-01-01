import { describe, expect, it } from 'vitest';

import { ACTION_INVOKE_ACTION_ID_V1, COMPUTER_INPUT_ACTION_ID, REVIEW_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { DATABASE_EDITS_APPLY_ACTION_ID_V1, DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1, TRIAGE_TASKS_TRANSITION_ACTION_REF_V1 } from '../actions/internalTaskActionIdsV1.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { readWorkflowActionOutputRefusalV1 } from './workflowActionOutputRefusalV1.js';
import { GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1 } from './workflowEffectActionIdsV1.js';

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

describe('a configured Triage send', () => {
  const actionId = formatQualifiedPluginActionId(TRIAGE_SESSION_HANDOFF_ACTION_REF_V1);
  const session = { serverId: 'home', sessionId: 'target' };

  it('reports the Session admission code from the handoff receipt', () => {
    expect(readWorkflowActionOutputRefusalV1(actionId, {
      v: 1, handoff: { kind: 'sendResult', session, result: { status: 'rejected', code: 'session_input_archived' } },
    })).toEqual({ code: 'session_input_archived' });
  });

  it.each([
    ['rejected', { code: 'plugin_action_caller_unavailable' }],
    ['outcomeUnknown', null],
    ['accepted', null],
    ['alreadyAccepted', null],
  ])('uses the entry delivery verdict %s beside the configured handoff', (delivery, expected) => {
    expect(readWorkflowActionOutputRefusalV1(actionId, {
      v: 1,
      handoff: { kind: 'uncertain', phase: 'send', session },
      result: { type: 'openPending', sessionId: session.sessionId, disposition: 'existing', delivery,
        ...(delivery === 'rejected' ? { deliveryFailure: { diagnostic: { codes: ['plugin_action_caller_unavailable'] } } } : {}) },
    })).toEqual(expected);
  });
});

describe('a person interrupts shared input', () => {
  it.each(['human_interrupted', 'user_canceled'] as const)('settles a Browser stop with its cause %s', errorCode => {
    const result = {
      v: 1, automationRequestId: 'click', status: 'canceled', errorCode, durationMs: 1,
      adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: true,
      navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 1,
      resultSummary: { completion: 'uncertain' },
    };
    expect(readWorkflowActionOutputRefusalV1('browser.automation.click', result))
      .toEqual({ code: errorCode, lifecycle: 'cancelled' });
  });

  it('settles partial Computer input with the cause beside the native receipt', () => {
    expect(readWorkflowActionOutputRefusalV1(COMPUTER_INPUT_ACTION_ID, {
      status: 'interrupted', completion: 'known', interruptionCause: 'human_interrupted', code: 'text_partially_typed',
      target: { kind: 'window', displayId: ':21', pid: 12, windowId: 31 }, sourceId: 'source',
      inputResult: { status: 'verified', property: 'value_readback' },
    })).toEqual({ code: 'human_interrupted', lifecycle: 'cancelled' });
  });
});

describe('a SQL statement the database refused', () => {
  it('fails Explain with the engine diagnostic and lets a valid plan complete', () => {
    const message = 'no such table: missing_table';
    const output = { ok: false, status: 'failed', code: 'database_engine_error',
      cause: { source: 'engine', code: 'ERR_SQLITE_ERROR', message } };
    const input = { mode: 'plan', accessMode: 'read', statement: { sql: 'SELECT * FROM missing_table' } };
    const invocation = { action: parseQualifiedPluginActionId(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1), input };
    expect.soft(readWorkflowActionOutputRefusalV1(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, output, input))
      .toEqual({ code: 'database_engine_error', message });
    expect.soft(readWorkflowActionOutputRefusalV1(ACTION_INVOKE_ACTION_ID_V1, output, invocation))
      .toEqual({ code: 'database_engine_error', message });
    const plan = { ok: true, operation: 'statement.explain', format: 'text', plan: 'SCAN items', completeness: { complete: true } };
    expect(readWorkflowActionOutputRefusalV1(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, plan, input)).toBeNull();
    expect(readWorkflowActionOutputRefusalV1(ACTION_INVOKE_ACTION_ID_V1, plan, invocation)).toBeNull();
  });

  it('retains the unknown outcome of a dispatched SQL write', () => {
    const input = { mode: 'write', statement: { sql: 'DELETE FROM items' } };
    const output = { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown' };
    const expected = { lifecycle: 'outcome_uncertain', code: 'outcome_unknown', message: 'outcome_unknown' };
    expect.soft(readWorkflowActionOutputRefusalV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1, output, input)).toEqual(expected);
    expect(readWorkflowActionOutputRefusalV1(ACTION_INVOKE_ACTION_ID_V1, output, {
      action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1), input,
    })).toEqual(expected);
  });

  it('fails an edit where the database reports the row changed', () => {
    expect(readWorkflowActionOutputRefusalV1(DATABASE_EDITS_APPLY_ACTION_ID_V1,
      { ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: 0, reason: 'row_changed' }))
      .toEqual({ code: 'database_edit_conflict', message: 'row_changed' });
  });

  it('carries the engine diagnostic into the Workflow reason', () => {
    const message = 'relation "missing_table" does not exist';
    const failed = {
      ok: false, status: 'failed', operation: 'statement.run', code: 'database_engine_error',
      cause: { source: 'engine', code: '42P01', message },
    };
    expect(readWorkflowActionOutputRefusalV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1, failed))
      .toEqual({ code: 'database_engine_error', message });
    expect(readWorkflowActionOutputRefusalV1(ACTION_INVOKE_ACTION_ID_V1, failed, {
      action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1), input: { mode: 'read' },
    })).toEqual({ code: 'database_engine_error', message });
  });
});

describe('a restore that was asked to check its data', () => {
  const restore = 'deployments.backups.restore';
  const asked = { mode: 'confirm', dataCheck: {} };
  const restored = (dataCheck?: object) => ({ kind: 'restored', verified: true, evidence: { ...(dataCheck ? { dataCheck } : {}) } });

  it('fails with the check’s own code and sentence, although the data came back', () => {
    expect(readWorkflowActionOutputRefusalV1(restore, restored({ ok: false, status: 'failed', code: 'database_statement_failed',
      reason: 'relation "orders" does not exist' }), asked)).toEqual({ code: 'database_statement_failed', message: 'relation "orders" does not exist' });
    expect(readWorkflowActionOutputRefusalV1(restore, restored({ ok: false, status: 'cancelled', code: 'database_cancelled' }), asked))
      .toEqual({ code: 'database_cancelled' });
    expect(readWorkflowActionOutputRefusalV1(restore, restored({ ok: true, results: [] }), asked)).toBeNull();
  });

  it('fails when the restore never reached the check, with what the restore reported', () => {
    const failureCause = { boundary: 'deployment.restore', category: 'unavailable' };
    expect(readWorkflowActionOutputRefusalV1(restore, { kind: 'rolledBack', evidence: { code: 'backup_integrity_failed' } }, asked))
      .toEqual({ code: 'backup_integrity_failed' });
    expect(readWorkflowActionOutputRefusalV1(restore, { kind: 'recoveryRequired', evidence: { failureCause } }, asked)?.code).toBe('recoveryRequired');
    expect(readWorkflowActionOutputRefusalV1(restore, { kind: 'prepared', evidence: {} }, { ...asked, mode: 'prepare' })).toBeNull();
  });

  it('leaves the outcome to a caller that asked for no check', () => {
    expect(readWorkflowActionOutputRefusalV1(restore, { kind: 'rolledBack', evidence: { code: 'backup_integrity_failed' } }, { mode: 'confirm' })).toBeNull();
  });
});

describe('a Session message that was refused', () => {
  it.each(['session.message.send', 'review.apply'])('fails %s with the refusal of the Session', actionId => {
    const code = 'session_input_permission_ceiling_rejected';
    expect(readWorkflowActionOutputRefusalV1(actionId, { status: 'rejected', code })).toEqual({ code });
    expect(readWorkflowActionOutputRefusalV1(actionId, { status: 'accepted', localId: 'fix' })).toBeNull();
  });

  it('leaves a Fix without findings alone', () => {
    expect(readWorkflowActionOutputRefusalV1('review.apply', { status: 'unchanged', commentIds: [] })).toBeNull();
  });
});

describe('a source control operation that did not happen', () => {
  it('fails with the reason of the operation, also when it only offers the page to open one by hand', () => {
    const refused = { success: false, errorCode: 'REMOTE_REJECTED', error: 'The push was refused.', nextAction: { kind: 'none' } };
    expect(readWorkflowActionOutputRefusalV1('scm.pullRequest.openOrReuse', refused)).toEqual({ code: 'REMOTE_REJECTED', message: 'The push was refused.' });
    expect(readWorkflowActionOutputRefusalV1('scm.pullRequest.openOrReuse', { ...refused, result: 'opened_compose', composeUrl: 'https://forge.example/new' })?.code)
      .toBe('REMOTE_REJECTED');
    expect(readWorkflowActionOutputRefusalV1('scm.remote.push', { success: false })).toEqual({ code: 'COMMAND_FAILED' });
    expect(readWorkflowActionOutputRefusalV1('scm.remote.push', { success: true })).toBeNull();
    expect(readWorkflowActionOutputRefusalV1('acme.forge/actions/push', refused)).toBeNull();
  });
});

describe('repository Review completion', () => {
  const cancelled = { key: 'reviewer-1', outcome: 'cancelled' };
  const failed = { key: 'reviewer-2', outcome: 'failed', errorCode: 'native_review_failed' };
  const receipt = (...perEngineOutcome: readonly unknown[]) => ({ reviewedFingerprint: null, commentIds: [], perEngineOutcome });
  const input = { scope: 'repository' };

  it('settles a stopped Hunt as cancelled and retains a native stop reason when present', () => {
    expect.soft(readWorkflowActionOutputRefusalV1(REVIEW_START_ACTION_ID_V1, receipt(cancelled), input))
      .toEqual({ code: 'cancelled', lifecycle: 'cancelled' });
    expect(readWorkflowActionOutputRefusalV1(REVIEW_START_ACTION_ID_V1,
      receipt({ ...cancelled, errorCode: 'turn_interrupted', error: 'The reviewer was stopped.' }), input))
      .toEqual({ code: 'turn_interrupted', message: 'The reviewer was stopped.', lifecycle: 'cancelled' });
  });

  it('keeps a failed Hunt distinct from a prepared Review with its own settlement', () => {
    expect(readWorkflowActionOutputRefusalV1(REVIEW_START_ACTION_ID_V1, receipt(cancelled, failed), input))
      .toEqual({ code: 'review_output_unavailable' });
    expect(readWorkflowActionOutputRefusalV1(REVIEW_START_ACTION_ID_V1, receipt(cancelled),
      { ...input, reviewRoundSettlement: 'workflow' })).toBeNull();
  });
});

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

describe('GitHub conversation comment receipts', () => {
  const comment = GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1;

  it('settles a refused comment with the provider reason', () => {
    const output = { kind: 'failed', failure: { class: 'permission', code: 'forge_forbidden', detail: 'The issue is locked.' } };
    expect(readWorkflowActionOutputRefusalV1(comment, output)).toEqual({ code: 'forge_forbidden', message: 'The issue is locked.' });
    expect(readWorkflowActionOutputRefusalV1('acme.forge/actions/comment', output)).toBeNull();
  });

  it('keeps lost comment responses uncertain, including when no provider detail is available', () => {
    const output = { kind: 'uncertain', failure: { class: 'network', code: 'forge_network', detail: 'No response from GitHub.' } };
    expect(readWorkflowActionOutputRefusalV1(comment, output))
      .toEqual({ code: 'forge_network', message: 'No response from GitHub.', lifecycle: 'outcome_uncertain' });
    expect(readWorkflowActionOutputRefusalV1(comment, { kind: 'uncertain' }))
      .toEqual({ code: 'action_outcome_unknown', lifecycle: 'outcome_uncertain' });
    expect(readWorkflowActionOutputRefusalV1(comment, { kind: 'applied', effect: 'changed', comment: { id: '1', body: 'Fixed' } })).toBeNull();
  });
});
const actionId = formatQualifiedPluginActionId(TRIAGE_TASKS_TRANSITION_ACTION_REF_V1);

it('settles a Triage transition using the source refusal or unknown outcome', () => {
  const failure = { class: 'permission', code: 'permission_denied', detail: 'Only maintainers can close this issue' };
  expect(readWorkflowActionOutputRefusalV1(actionId, { kind: 'refused', reason: 'unsupportedField' }))
    .toEqual({ code: 'unsupportedField' });
  expect(readWorkflowActionOutputRefusalV1(actionId, { kind: 'failed', failure }))
    .toEqual({ code: failure.code, message: failure.detail });
  expect(readWorkflowActionOutputRefusalV1(actionId, { kind: 'uncertain', failure }))
    .toEqual({ code: failure.code, message: failure.detail, lifecycle: 'outcome_uncertain' });
});
