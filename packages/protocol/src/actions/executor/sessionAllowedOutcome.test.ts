import { describe, expect, it } from 'vitest';

import { z } from '../../zodRuntimePolicy.js';
import { createTodoItemV1 } from '../../todos/todoSessionLinkV1.js';
import { withExecutionRunStartFailureDetails } from '../../execution/runs/responseSchemas.js';
import { WorkflowRunSummaryV1Schema } from '../../workflows/workflowProgressV1.js';
import type { ActionId } from '../actionIds.js';
import { REVIEW_PREPARE_ROUND_ACTION_ID_V1, SCM_COMMIT_CREATE_ACTION_ID_V1 } from '../actionIds.js';
import { getActionSpec, isActionEffectHookableV1, listActionSpecsForSurface } from '../actionSpecs.js';
import { projectDefaultSessionAllowedOutcome, projectSessionAllowedOutcome, readSessionAllowedOutcomeDeclaration } from './sessionAllowedOutcome.js';
import { SESSION_ALLOWED_FLAG_BLOCKERS, SESSION_ALLOWED_OUTCOME_BY_WORD } from './sessionAllowedOutcomeWords.js';

describe('the Session Allow outcome vocabulary', () => {
  it.each([
    { description: 'the prior round as the correction baseline', receipt: {}, expected: undefined },
    { description: 'an unchanged correction', receipt: { unchanged: true }, expected: undefined },
    { description: 'a prepared round', receipt: { retryFromRuns: { reviewer: null } }, expected: 'done' },
  ])('projects the result for $description', ({ receipt, expected }) => {
    const spec = getActionSpec(REVIEW_PREPARE_ROUND_ACTION_ID_V1);
    const result = spec.outputSchema!.parse({ reviewRound: { reviewId: 'review', roundOrdinal: 1 }, ...receipt });
    expect(projectSessionAllowedOutcome(spec, { ok: true, allowedInSession: true, result })).toBe(expected);
  });

  it.each([
    ['execution.run.start', { runId: 'run', callId: 'call', sidechainId: 'side' }, undefined],
    ['execution.run.start', { runId: 'run', callId: 'call', sidechainId: 'side', createdByRequest: true }, 'done'],
    ['execution.run.ensure', { ok: true }, undefined],
    ['execution.run.ensure', { ok: true, resumedByRequest: true }, 'done'],
    ['execution.run.ensure_or_start', { ok: true, runId: 'run', created: true }, undefined],
    ['execution.run.ensure_or_start', { ok: true, runId: 'run', created: true, createdByRequest: true }, 'done'],
    ['execution.run.ensure_or_start', { ok: true, runId: 'run', created: false, resumedByRequest: true }, 'done'],
  ] as const)('records %s only when this request started or resumed the Run (%j)', (id, result, outcome) => {
    expect(projectSessionAllowedOutcome(getActionSpec(id), {
      ok: true, allowedInSession: true, result,
    })).toBe(outcome);
  });

  const nativeRun = { runId: 'run', callId: 'call', sidechainId: 'side' };
  const started = { key: 'first', ok: true, result: { ...nativeRun, createdByRequest: true } };
  const existing = { key: 'second', ok: true, result: nativeRun };
  const refused = { key: 'second', ok: false, errorCode: 'permission_denied',
    details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
  const unknown = { key: 'second', ok: false, errorCode: 'connection_closed',
    details: withExecutionRunStartFailureDetails(undefined, 'outcomeUnknown') };

  it.each([
    ['review.start', 'review', [started], 'done'],
    ['review.start', 'review', [existing], undefined],
    ['review.start', 'review', [refused], undefined],
    ['review.start', 'review', [started, refused], 'partly'],
    ['review.start', 'review', [unknown], 'unknown'],
    ['subagents.plan.start', 'plan', [started, existing], 'partly'],
    ['subagents.plan.start', 'plan', [refused], undefined],
    ['subagents.delegate.start', 'delegate', [started, unknown], 'partly'],
    ['subagents.delegate.start', 'delegate', [unknown], 'unknown'],
  ] as const)('projects %s from individual launch receipts (%s, %j)', (id, intent, results, outcome) => {
    expect(projectSessionAllowedOutcome(getActionSpec(id), {
      ok: true, allowedInSession: true, result: { intent, sessionId: 'session', results },
    })).toBe(outcome);
  });

  it.each([
    [started, 'failed', 'partly'],
    [started, 'collecting', 'done'],
    [existing, 'failed', undefined],
  ] as const)('includes the walkthrough outcome in a fresh native Review (%j, %s)', (launch, state, outcome) => {
    expect(projectSessionAllowedOutcome(getActionSpec('review.start'), {
      ok: true, allowedInSession: true,
      result: { intent: 'review', sessionId: 'session', results: [launch], narration: { state } },
    })).toBe(outcome);
  });

  it.each([
    [nativeRun, undefined],
    [{ ...nativeRun, createdByRequest: true }, 'done'],
  ] as const)('records a new Review round only for a fresh native Run (%j)', (receipt, outcome) => {
    expect(projectSessionAllowedOutcome(getActionSpec('review.new_round'), {
      ok: true, allowedInSession: true,
      result: { ...receipt, reviewRound: { reviewId: 'review', roundOrdinal: 2 } },
    })).toBe(outcome);
  });

  it('covers every typed effect discriminant in the agent Action catalog', () => {
    const unclassified: string[] = [];
    for (const spec of listActionSpecsForSurface('agent')) {
      if (!spec.outputSchema || !isActionEffectHookableV1(spec.sideEffectClass)) continue;
      const { words, flags, structured, batch } = readSessionAllowedOutcomeDeclaration(spec.outputSchema);
      for (const [field, values] of words) {
        for (const word of values) {
          if (!SESSION_ALLOWED_OUTCOME_BY_WORD.has(word)) unclassified.push(`${spec.id} ${field}=${word}`);
        }
      }
      for (const flag of flags) {
        if (!SESSION_ALLOWED_FLAG_BLOCKERS.has(flag)) unclassified.push(`${spec.id} boolean ${flag}`);
      }
      if (spec.sessionAllowedOutcome === undefined) {
        for (const field of batch) unclassified.push(`${spec.id} per-item ${field} needs an owner outcome`);
        for (const field of structured) unclassified.push(`${spec.id} structured ${field} needs an owner outcome`);
      }
    }
    expect(unclassified).toEqual([]);
  });

  it('leaves out a locked Machine roles refusal', () => {
    const spec = getActionSpec('machines.roles.set');
    expect(projectSessionAllowedOutcome(spec, {
      ok: true, allowedInSession: true, result: spec.outputSchema!.parse({ status: 'locked' }),
    })).toBeUndefined();
  });

  it.each([
    'relay.runtime.open_path',
    'relay.runtime.reveal_output',
    'notifications.sounds.preview',
    'ui.command_palette.invoke',
    'ui.voice_global.say.start',
    'ui.voice_global.say.stop',
    'account.home_continuation.invoke',
    'appearance.themes.undo',
    'usage.coach.undo',
    'session.control.switch',
    'artifact.public_link.join',
    'session.pending.dismiss',
    'session.pending.markHandled',
    'machines.terminal.write',
    'session.mode.set',
  ] as const)('leaves out %s when its receipt cannot establish a lasting effect', actionId => {
    expect(getActionSpec(actionId).sessionAllowedOutcome).toBe(false);
  });

  it('leaves out a declared word that has yet to be classified', () => {
    const outputSchema = z.strictObject({ status: z.literal('unclassified-test-word') });
    expect(projectDefaultSessionAllowedOutcome({ outputSchema }, {
      ok: true, allowedInSession: true, result: { status: 'unclassified-test-word' },
    })).toBeUndefined();
  });

  it('keeps informational flags and excludes a replay', () => {
    const outputSchema = z.strictObject({ status: z.literal('completed'), truncated: z.boolean(), replayed: z.boolean() });
    const project = (replayed: boolean) => projectDefaultSessionAllowedOutcome({ outputSchema }, {
      ok: true, allowedInSession: true, result: { status: 'completed', truncated: false, replayed },
    });
    expect(project(false)).toBe('done');
    expect(project(true)).toBeUndefined();
  });

  it('requires an outcome decision for a new receipt flag or item result', () => {
    const newFlag = z.strictObject({ newEffectFlag: z.boolean() });
    const itemResults = z.strictObject({ items: z.array(z.strictObject({ status: z.enum(['changed', 'skipped']) })) });
    for (const outputSchema of [newFlag, itemResults]) {
      expect(projectDefaultSessionAllowedOutcome({ outputSchema }, {
        ok: true, allowedInSession: true, result: {},
      })).toBeUndefined();
    }
  });

  it.each([
    ['opening a form', z.strictObject({ status: z.literal('opened') }), { status: 'opened' }, undefined],
    ['hiding a revealed value', z.strictObject({ status: z.literal('hidden') }), { status: 'hidden' }, undefined],
    ['rules left behind', z.strictObject({
      status: z.literal('deleted'), rulesLeft: z.boolean(),
    }), { status: 'deleted', rulesLeft: true }, undefined],
    ['cleanup skipped', z.strictObject({
      status: z.literal('retired'), cleanupSkipped: z.boolean(),
    }), { status: 'retired', cleanupSkipped: true }, undefined],
    ['open output', z.looseObject({ id: z.string() }), { id: 'one' }, undefined],
    ['open output with typed completion', z.looseObject({ status: z.literal('completed') }), { status: 'completed' }, 'done'],
    ['closed output without a receipt', z.strictObject({ id: z.string(), title: z.string() }), { id: 'one', title: 'Title' }, 'done'],
    ['top-level list', z.array(z.string()), [], undefined],
    ['top-level count', z.int(), 0, undefined],
    ['closed output with unclassified paths', z.strictObject({ appliedPaths: z.array(z.string()) }), { appliedPaths: [] }, undefined],
    ['closed output with an unclassified count', z.strictObject({ deletedCount: z.int() }), { deletedCount: 0 }, undefined],
    ['closed output with numeric metadata', z.strictObject({
      v: z.literal(1), revision: z.int(), sequenceNumber: z.int(), settledAtMs: z.int(), id: z.string(),
    }), { v: 1, revision: 1, sequenceNumber: 1, settledAtMs: 1, id: 'one' }, 'done'],
    ['typed completion with result data', z.strictObject({
      status: z.literal('completed'), paths: z.array(z.string()), count: z.int(),
    }), { status: 'completed', paths: [], count: 0 }, 'done'],
    ['unclassified decision', z.strictObject({ decision: z.enum(['accepted', 'blocked']) }), { decision: 'blocked' }, undefined],
    ['unclassified disposition beside success', z.strictObject({
      status: z.literal('completed'), requestDisposition: z.enum(['changed', 'notSent']),
    }), { status: 'completed', requestDisposition: 'notSent' }, undefined],
    ['closed written object', z.strictObject({ item: z.strictObject({
      id: z.string(), contentType: z.literal('application/json'),
    }) }), { item: { id: 'one', contentType: 'application/json' } }, 'done'],
    ['open nested object', z.strictObject({ response: z.looseObject({ id: z.string() }) }), { response: { id: 'one' } }, undefined],
    ['unknown nested result', z.strictObject({ response: z.unknown() }), { response: { accepted: false } }, undefined],
    ['nested closed disposition', z.strictObject({ response: z.strictObject({
      disposition: z.enum(['accepted', 'blocked']),
    }) }), { response: { disposition: 'blocked' } }, undefined],
    ['nested receipt flag', z.strictObject({ response: z.strictObject({ ended: z.boolean() }) }), { response: { ended: false } }, undefined],
    ['nested list without a success word', z.strictObject({ result: z.strictObject({
      skippedPaths: z.array(z.string()),
    }) }), { result: { skippedPaths: [] } }, undefined],
    ['nested numeric metadata', z.strictObject({ result: z.strictObject({
      version: z.int(), settledAtMs: z.int(),
    }) }), { result: { version: 1, settledAtMs: 1 } }, 'done'],
    ['typed completion with nested count', z.strictObject({
      status: z.literal('completed'), result: z.strictObject({ observations: z.int() }),
    }), { status: 'completed', result: { observations: 0 } }, 'done'],
    ['nested union receipt', z.strictObject({ response: z.union([
      z.strictObject({ status: z.literal('completed') }), z.strictObject({ status: z.literal('refused') }),
    ]) }), { response: { status: 'refused' } }, undefined],
  ] as const)('projects only an established effect for %s', (_description, outputSchema, result, outcome) => {
    expect(projectDefaultSessionAllowedOutcome({ outputSchema }, {
      ok: true, allowedInSession: true, result,
    })).toBe(outcome);
  });

  it.each([
    ['session.board.item.upsert', 'created', 'done'],
    ['session.board.item.upsert', 'unchanged', undefined],
    ['widgets.snapshot.post', 'created', 'done'],
    ['widgets.snapshot.post', 'unchanged', undefined],
  ] as const)('projects %s from the shared Board receipt (%s)', (actionId, outcome, expected) => {
    expect(projectSessionAllowedOutcome(getActionSpec(actionId), {
      ok: true, allowedInSession: true, result: {
        v: 1, serverId: 'home', sessionId: 's2', destination: null,
        result: { operation: 'upsert_item', itemId: 'note', itemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ', outcome },
      },
    })).toBe(expected);
  });

  it.each([
    [{ success: true }, 'done'],
    [{ success: true, filesNotRemoved: { machineId: 'offline' } }, 'partly'],
  ] as const)('uses the Session delete receipt to distinguish full and partial cleanup', (result, outcome) => {
    expect(projectSessionAllowedOutcome(getActionSpec('session.delete'), {
      ok: true, allowedInSession: true, result,
    })).toBe(outcome);
  });

  it.each([
    [undefined, 'done'],
    [['cache'], 'partly'],
  ] as const)('uses the backup receipt to distinguish full and partial capture', (missingServices, outcome) => {
    const spec = getActionSpec('deployments.backups.run');
    const result = spec.outputSchema!.parse({
      kind: 'verified', operationId: 'op-run', missingServices,
      manifests: [{
        schemaVersion: 1, environmentId: 'environment', sourceId: 'db', kind: 'dump',
        configRevision: 4, repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64),
        snapshot: {
          snapshotId: 'c'.repeat(64), treeId: 'd'.repeat(64), hostname: 'host',
          time: '2026-12-22T00:00:00Z', paths: ['db.dump'], tags: [],
        },
        totalBytesProcessed: 10, totalFilesProcessed: 1,
      }],
    });
    expect(projectSessionAllowedOutcome(spec, { ok: true, allowedInSession: true, result })).toBe(outcome);
  });

  it.each([
    'session.access.encryption.prepare',
    'session.access.encryption.reprepare',
  ] as const)('records %s only when it prepared at least one recipient', actionId => {
    const spec = getActionSpec(actionId);
    const project = (preparedCount: number) => projectSessionAllowedOutcome(spec, {
      ok: true, allowedInSession: true, result: {
        status: 'complete', preparedCount, skippedCount: 0, summary: null,
        recipientsNeedingSetup: [], invalidBindingRecipients: [],
      },
    });
    expect(project(0)).toBeUndefined();
    expect(project(2)).toBe('done');
  });

  it('omits notification receipts when selected channels could have been skipped', () => {
    const delivery = { attemptedChannels: 1, deliveredChannels: 1 };
    const digest = getActionSpec('reports.board.digest');
    const completeDigest = digest.outputSchema!.parse({ artifactId: 'report-1', ...delivery });
    const skippedDigest = digest.outputSchema!.parse({
      artifactId: 'report-1', attemptedChannels: 0, deliveredChannels: 0,
    });
    const notifyMe = getActionSpec('notifications.notify_me');
    const notification = notifyMe.outputSchema!.parse(delivery);

    expect(projectSessionAllowedOutcome(digest, { ok: true, allowedInSession: true, result: completeDigest })).toBeUndefined();
    expect(projectSessionAllowedOutcome(digest, { ok: true, allowedInSession: true, result: skippedDigest })).toBeUndefined();
    expect(projectSessionAllowedOutcome(notifyMe, { ok: true, allowedInSession: true, result: notification })).toBeUndefined();
  });

  it.each([
    ['ui.voice_global.brief.request', 'stopped'],
    ['ui.voice_global.brief.retry', 'closed'],
    ['ui.voice_global.brief.stop', 'stopped'],
    ['ui.voice_global.brief.close', 'closed'],
  ] as const)('omits %s when there was no Brief to deliver', (actionId, status) => {
    const spec = getActionSpec(actionId);
    const result = spec.outputSchema!.parse({ status, attemptId: null });
    expect(projectSessionAllowedOutcome(spec, { ok: true, allowedInSession: true, result })).toBeUndefined();
  });

  it.each([
    [{ outcome: 'revoked' }, undefined],
    [{ outcome: 'joined', teamId: 'team-1' }, 'done'],
  ] as const)('records a Team invitation acceptance only for a newly joined member', (receipt, expected) => {
    const spec = getActionSpec('teams.invitations.accept');
    const result = spec.outputSchema!.parse(receipt);
    expect(projectSessionAllowedOutcome(spec, { ok: true, allowedInSession: true, result })).toBe(expected);
  });

  it('lets the owner report no change even when its status reports success', () => {
    const outputSchema = z.strictObject({ status: z.literal('succeeded'), changed: z.boolean() });
    expect(projectDefaultSessionAllowedOutcome({ outputSchema }, {
      ok: true, allowedInSession: true, result: { status: 'succeeded', changed: false },
    })).toBeUndefined();
  });

  it.each([
    ['machines.capabilities.install', { supported: false, reason: 'not-supported' }],
    ['machines.capabilities.install', { supported: false, reason: 'error', requestDisposition: 'outcomeUnknown' }],
    ['machines.capabilities.install', { supported: true, response: { ok: false, error: { message: 'unavailable' } } }],
    ['sessions.external.link.ensure', { ok: true, sessionId: 's2', created: false }],
    ['notifications.push.permission.request', { decision: 'skip_cannot_ask_again', granted: false }],
    ['notifications.push.permission.request', { decision: 'skip_already_granted', granted: true }],
    ['account.apiTokens.revoke', { tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d', revoked: false }],
    ['session.workspace.return.apply', { appliedPaths: [], conflicts: [{ path: 'example.txt', code: 'both_changed' }] }],
    ['session.roles.apply_to_reports', { updatedSessionIds: [] }],
    ['account.apiTokens.revokeAll', { revokedCount: 0 }],
    ['deployments.environments.analytics.deleteActor', { ok: true, result: { deleted: 0 } }],
    ['home.compute.machines.stop', { ok: true }],
    ['connectedServices.quota.refresh', { applied: true }],
    ['teams.credentials.externalKeys.revokeAll', { resourceId: 'resource', revokedCount: 0 }],
    ['usage.sources.history.delete', { success: true, deletedEventCount: 0 }],
    ['session.folders.delete', { folderId: 'folder', removed: false, affectedAssignmentCount: 0 }],
    ['session.wake.cancel', { cancelled: false }],
    // An existing registry source may have stayed the same or gained support for another kind.
    ['registries.sources.create', { existing: true }],
    ['deployments.teardown', { kind: 'preview' }],
    ['scm.diffSummary.result.undo', { success: false, errorCode: 'nothing_to_undo', error: 'nothing_to_undo' }],
    ['teams.setup.run', { completed: false }],
    ['workspace.files.exec', { exitCode: 0 }],
    ['machines.managed.exec', { exitCode: 0 }],
  ] as const)('leaves out %s when its receipt says nothing happened', (actionId, receipt) => {
    expect(projectSessionAllowedOutcome(getActionSpec(actionId), {
      ok: true, allowedInSession: true, result: receipt,
    })).toBeUndefined();
  });

  it.each([
    [[], [{ sessionId: 'failed', code: 'session_unavailable' }], [], undefined],
    [['archived'], [{ sessionId: 'failed', code: 'session_unavailable' }], [], 'partly'],
    [['archived'], [], [], 'done'],
    [[], [], ['unknown'], 'unknown'],
  ] as const)('uses the folder archive receipt to reconcile per-Session effects', (archivedSessionIds, failures, unknownSessionIds, outcome) => {
    expect(projectSessionAllowedOutcome(getActionSpec('session.folders.archive'), {
      ok: true, allowedInSession: true, result: { archivedSessionIds, failures, unknownSessionIds },
    })).toBe(outcome);
  });

  it('leaves out a process cleanup that skipped everything', () => {
    expect(projectSessionAllowedOutcome(getActionSpec('machines.processes.leftBehind.cleanUp'), {
      ok: true, allowedInSession: true, result: { ended: [], skipped: [{ ref: 'ref', reason: 'termination_unverified' }] },
    })).toBeUndefined();
  });

  it('leaves out an MCP import that added nothing', () => {
    expect(projectSessionAllowedOutcome(getActionSpec('mcp.servers.import'), {
      ok: true, allowedInSession: true, result: { ok: true, revision: 1, serverIds: [], duplicates: [], movedSecrets: [] },
    })).toBeUndefined();
  });

  it('counts completed SystemTasks only when the task itself succeeded', () => {
    const spec = getActionSpec('relay.runtime.start');
    const project = (result: unknown) => projectSessionAllowedOutcome(spec, {
      ok: true, allowedInSession: true, result: { status: 'completed', taskId: 'task', result },
    });
    expect(project({ protocolVersion: 1, taskId: 'task', ok: false, error: {
      code: 'failed', message: 'start failed',
    } })).toBeUndefined();
    expect(project({ protocolVersion: 1, taskId: 'task', ok: true })).toBe('done');
  });

  it('records an actual start and preserves the distinction from a mere acceptance', () => {
    const outputSchema = z.strictObject({ status: z.literal('started') });
    expect(projectDefaultSessionAllowedOutcome({ outputSchema }, {
      ok: true, allowedInSession: true, result: { status: 'started' },
    })).toBe('done');
    const relocate = getActionSpec('projects.service.relocate');
    expect(projectSessionAllowedOutcome(relocate, {
      ok: true, allowedInSession: true, result: { status: 'accepted' },
    })).toBeUndefined();
  });

  it.each([
    ['scm.stash.create', { stashCreated: false }, undefined],
    ['scm.stash.create', { stashCreated: true }, 'done'],
    ['scm.repository.removeIndexLock', { removed: false }, undefined],
    ['scm.repository.init', { alreadyInitialized: true }, undefined],
    ['scm.worktree.create', { reused: true }, undefined],
    ['scm.pullRequest.openOrReuse', { result: 'opened_compose' }, undefined],
    ['scm.pullRequest.openOrReuse', { result: 'reused' }, undefined],
    ['scm.pullRequest.openOrReuse', { result: 'created' }, 'done'],
    ['scm.pullRequest.runStacked', { composeUrl: 'https://example.test/compare' }, undefined],
    ['scm.pullRequest.runStacked', { composeUrl: 'https://example.test/compare', commitSha: 'abc123' }, 'partly'],
    ['scm.hostingRepository.publish', { pushed: false }, 'partly'],
    ['scm.hostingRepository.publish', { pushed: true }, 'done'],
  ] as const)('uses the specific effect behind the successful Git operation %s', (actionId, receipt, outcome) => {
    expect(projectSessionAllowedOutcome(getActionSpec(actionId), {
      ok: true, allowedInSession: true, result: { success: true, outcome: { v: 1, kind: 'succeeded' }, ...receipt },
    })).toBe(outcome);
  });

  it.each([
    ['billing.checkout.open', { opened: true, storePurchaseCompleted: false, storeRedemptionPending: true }],
    ['localServices.publicPreview.copyUrl', { publicUrl: 'https://example.test' }],
    ['secrets.shared.promote', { resourceId: 'secret', settingsVersion: 1 }],
  ] as const)('leaves out %s until there is an effect receipt', (actionId, receipt) => {
    expect(projectSessionAllowedOutcome(getActionSpec(actionId), {
      ok: true, allowedInSession: true, result: receipt,
    })).toBeUndefined();
  });

  it('takes an SCM warning or uncertain outcome from the typed repository result, including after an outer failure', () => {
    const spec = getActionSpec(SCM_COMMIT_CREATE_ACTION_ID_V1);
    expect(projectSessionAllowedOutcome(spec, {
      ok: false, errorCode: 'action_failed', error: 'commit reconciliation failed',
      details: { outcome: { kind: 'effect_applied_with_warning', errorCode: 'INDEX_RECONCILIATION_FAILED',
        effect: { kind: 'commit', commitSha: 'abc123' } } },
    })).toBe('partly');
    expect(projectSessionAllowedOutcome(spec, {
      ok: false, errorCode: 'action_failed', error: 'commit result unknown',
      details: { outcome: { kind: 'outcome_unknown', errorCode: 'COMMAND_FAILED',
        reconciliation: { kind: 'repository_status', cwd: '/repo' } } },
    })).toBe('unknown');
  });
});


describe('history from settled Action receipts', () => {
  const operation = { operationId: 'operation' };
  const observed = { kind: 'observed', serviceId: 'service', generation: 'generation', operation };
  const run = WorkflowRunSummaryV1Schema.parse({
    id: 'run', sourceArtifactId: null, ownerAccountId: 'owner', visibleTeamId: null,
    origin: { kind: 'direct' }, state: 'succeeded', revision: 2, machineId: 'machine',
    workflowCustodyState: 'settled', originDeliveryAckRevision: null, finishedAt: '2026-01-01T00:00:00.000Z',
    attentionSeenFailureAt: null, failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false,
    availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  });
  const denied = { ok: false, errorCode: 'permission_denied', error: 'Denied' } as const;
  const invitation = { id: 'invitation', teamId: 'team', state: 'accepted', role: 'member', historyAccess: 'all_existing',
    recipientEmailMask: null, expiresAt: 20, createdAt: 10, createdByAccountId: 'owner', acceptedByAccountId: 'member', lastEmailDelivery: null };
  const set = { automationId: 'automation', revision: 2, enabled: true, health: 'available', triggers: [] };
  const task = { status: 'applied', scope: { serverId: 'home', accountId: 'owner' },
    todo: createTodoItemV1({ id: 'task', title: 'Verify the change' }, 1) };
  const taskAccess = { status: 'access', ownerAccountId: 'owner', taskId: 'task', access: null, grants: [] };
  const groupMember = { accountId: 'person', membershipId: 'membership',
    account: { firstName: 'Alex', lastName: null, username: null, avatarUrl: null },
    historyAccess: 'all_existing', contributions: { native: false, external: [] } };
  const cases: ReadonlyArray<{
    action: ActionId;
    result: unknown;
    outcome?: 'done' | 'partly' | 'unknown';
    input?: unknown;
  }> = [
    { action: 'deployments.restart', result: { kind: 'accepted', operation } },
    { action: 'deployments.restart', result: { ...observed, state: 'unhealthy' } },
    { action: 'deployments.restart', result: { ...observed, state: 'healthy' }, outcome: 'done' },
    { action: 'machines.services.control', input: { operation: 'stop' }, result: { ...observed, state: 'running' } },
    { action: 'machines.services.control', input: { operation: 'stop' }, result: { ...observed, state: 'stopped' }, outcome: 'done' },
    { action: 'workflow.run.start', result: { run, admission: 'existing' } },
    { action: 'workflow.run.start', result: { run, admission: 'created' }, outcome: 'done' },
    { action: 'workflow.run.pause', result: { run, intent: 'pause_requested' } },
    { action: 'workflow.run.pause', result: { run: { ...run, state: 'paused' }, intent: 'pause_requested' }, outcome: 'done' },
    { action: 'workflow.run.cancel', result: { run, intent: 'cancelled' } },
    { action: 'workflow.run.cancel', result: { intent: 'cancelled' }, outcome: 'done' },
    { action: 'workflow.run.cancel', result: { run: { ...run, state: 'cancelled' }, intent: 'cancelled',
      onStop: { status: 'refused', actionId: 'session.stop', result: denied } }, outcome: 'partly' },
    { action: 'workflow.definition.delete', result: { deleted: true, definitionId: 'definition', postWriteFailure: denied }, outcome: 'partly' },
    { action: 'workflow.trigger.update', result: { set, brokerPermissionWithdrawal: 'not_withdrawn' }, outcome: 'partly' },
    { action: 'workflow.trigger.update', result: { set, databaseFindingAlertsInactive: true }, outcome: 'partly' },
    { action: 'workflow.trigger.remove', result: { automationId: 'automation', deleted: true }, outcome: 'done' },
    { action: 'workflow.trigger.remove', result: { set } },
    { action: 'workflow.trigger.remove', result: { set }, input: { expectedRevision: 1 }, outcome: 'done' },
    { action: 'tasks.internal.edit', result: { status: 'uncertain', reason: 'reply_lost' }, outcome: 'unknown' },
    { action: 'tasks.internal.transition', result: { status: 'uncertain', reason: 'reply_lost' }, outcome: 'unknown' },
    { action: 'tasks.internal.transition', result: task, input: { claim: { kind: 'result' } } },
    { action: 'tasks.internal.transition', result: task, input: { state: 'completed' }, outcome: 'done' },
    { action: 'tasks.internal.share', result: { ...task, changed: false } },
    { action: 'tasks.internal.share', result: { ...task, changed: true }, outcome: 'done' },
    { action: 'tasks.internal.share', result: { status: 'uncertain', reason: 'reply_lost' }, outcome: 'unknown' },
    { action: 'tasks.internal.unshare', result: { ...taskAccess, changed: false } },
    { action: 'tasks.internal.unshare', result: { ...taskAccess, changed: true }, outcome: 'done' },
    { action: 'tasks.internal.unshare', result: { ...taskAccess, changed: true, pieceRemoval: { remaining: 1, unchecked: 0 } }, outcome: 'partly' },
    { action: 'tasks.internal.unshare', result: { status: 'uncertain', reason: 'reply_lost' }, outcome: 'unknown' },
    { action: 'review.start', result: { run, admission: 'created' }, outcome: 'done' },
    { action: 'review.start', result: { run, admission: 'existing' } },
    { action: 'review.new_round', result: { run, admission: 'created' }, outcome: 'done' },
    { action: 'session.title.set', result: { ok: true, sessionId: 'session' } },
    { action: 'session.title.set', result: { ok: true, sessionId: 'session', title: 'Triage' }, outcome: 'done' },
    { action: 'teams.members.role.set', result: { outcome: 'seat_pending', requestId: 'seat' } },
    { action: 'teams.members.remove', result: { status: 'unchanged' } },
    { action: 'teams.members.leave', result: { status: 'removed', membershipId: 'membership' }, outcome: 'done' },
    { action: 'teams.groups.members.add', result: { status: 'unchanged' } },
    { action: 'teams.groups.members.remove', result: { status: 'removed' }, outcome: 'done' },
    { action: 'teams.groups.members.remove', result: { status: 'contribution_removed', member: groupMember }, outcome: 'partly' },
    { action: 'teams.invitations.create', result: { invitation, joinUrl: null } },
    { action: 'teams.invitations.reissue', result: { previous: invitation, replacement: invitation, joinUrl: null } },
    { action: 'teams.invitations.revoke', result: invitation },
    { action: 'teams.invitations.revoke', result: { ...invitation, state: 'revoked' }, outcome: 'done' },
  ];

  it.each(cases)('projects $action to $outcome from its owner receipt', ({ action, result, input, outcome }) => {
    const spec = getActionSpec(action);
    expect(projectSessionAllowedOutcome(spec, { ok: true, result: spec.outputSchema!.parse(result), allowedInSession: true }, input)).toBe(outcome);
  });

  it('records an explicitly unknown service effect but omits a pre-dispatch refusal', () => {
    const spec = getActionSpec('deployments.restart');
    expect(projectSessionAllowedOutcome(spec, { ok: false, errorCode: 'action_outcome_unknown', error: 'Reply lost' })).toBe('unknown');
    expect(projectSessionAllowedOutcome(spec, denied)).toBeUndefined();
  });
});
