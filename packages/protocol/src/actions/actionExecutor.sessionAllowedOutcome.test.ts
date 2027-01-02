import { describe, expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { INTERNAL_TASK_DELETE_ACTION_ID_V1 } from './internalTaskActionIdsV1.js';

describe('Session Allow history and domain outcomes', () => {
  const actionId = INTERNAL_TASK_DELETE_ACTION_ID_V1;
  const sessionId = 'session-with-allow';
  const scope = { serverId: 'home', accountId: 'owner' };
  const cases: ReadonlyArray<{
    response: Awaited<ReturnType<NonNullable<ActionExecutorDeps['internalTaskAction']>>>;
    outcomes: ReadonlyArray<string>;
  }> = [
    { response: { status: 'refused', reason: 'version_conflict' }, outcomes: [] },
    { response: { status: 'failed', reason: 'task_storage_failed' }, outcomes: [] },
    { response: { status: 'unavailable' }, outcomes: [] },
    { response: { status: 'uncertain', reason: 'task_write_uncertain' }, outcomes: ['unknown'] },
    { response: { status: 'deleted', scope, taskId: 'task' }, outcomes: ['done'] },
  ];
  it.each(cases)('records the outcome established by the task owner ($response.status)', async ({ response, outcomes }) => {
    const recorded: string[] = [];
    const executor = createActionExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['agent'] },
      } }),
      readSessionApprovalConsents: async () => ({ sessionId, rows: [
        { actionId, audience: 'agent', mode: 'allowed' },
      ] }),
      internalTaskAction: async () => response,
    });
    const result = await executor.execute(actionId, { taskId: 'task' }, {
      surface: 'mcp', serverId: scope.serverId, runtimeAccountId: scope.accountId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      sessionAllowedActionHistory: { sessionId, commit: async (_id, event) => { recorded.push(event.outcome); } },
    });
    expect(result).toMatchObject({ ok: true, allowedInSession: true, result: response });
    expect(recorded).toEqual(outcomes);
  });
});

it.each([true, false])('records an MCP import only outside dry run (dryRun: %s)', async (dryRun) => {
  const actionId = 'mcp.servers.import';
  const sessionId = 'session-with-allow';
  const recorded: string[] = [];
  const executor = createActionExecutor({
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ['agent'] },
    } }),
    readSessionApprovalConsents: async () => ({ sessionId, rows: [
      { actionId, audience: 'agent', mode: 'allowed' },
    ] }),
    mcpServerAction: async () => ({ ok: true, result: { ok: true, revision: 1, serverIds: ['one'], duplicates: [], movedSecrets: [] } }),
  });
  const result = await executor.execute(actionId, {
    source: { kind: 'paste', text: '{}' }, dryRun,
  }, {
    surface: 'mcp', serverId: 'home', runtimeAccountId: 'owner',
    actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    sessionAllowedActionHistory: { sessionId, commit: async (_id, event) => { recorded.push(event.outcome); } },
  });
  expect(result).toMatchObject({ ok: true, allowedInSession: true, result: { ok: true, serverIds: ['one'] } });
  expect(recorded).toEqual(dryRun ? [] : ['done']);
});

it.each([
  { receipt: { stopped: false, stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' } }, outcomes: [] },
  { receipt: { stopped: true }, outcomes: ['done'] },
  { receipt: { stopped: true, holdRecorded: false }, outcomes: ['partly'] },
])('records Session Stop from the runtime and wake hold receipt ($outcomes)', async ({ receipt, outcomes }) => {
  const actionId = 'session.stop';
  const sessionId = 'session-with-allow';
  const response = { ok: true, sessionId, ...receipt };
  const history: string[] = [];
  const executor = createActionExecutor({
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ['agent'] },
    } }),
    readSessionApprovalConsents: async () => ({ sessionId, rows: [
      { actionId, audience: 'agent', mode: 'allowed' },
    ] }),
    sessionStop: async () => response,
  });

  const result = await executor.execute(actionId, { sessionId }, {
    surface: 'mcp', serverId: 'home', runtimeAccountId: 'owner', defaultSessionId: sessionId,
    actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    sessionAllowedActionHistory: { sessionId, commit: async (_id, event) => { history.push(event.outcome); } },
  });
  expect(result).toMatchObject({ ok: true, allowedInSession: true, result: response });
  expect(history).toEqual(outcomes);
});

it.each([
  { preserveExisting: false, outcomes: ['done'] },
  { preserveExisting: true, outcomes: [] },
])('uses the admitted preserveExisting choice with an artifact link receipt that has no URL', async ({ preserveExisting, outcomes }) => {
  const actionId = 'artifact.public_link.create';
  const sessionId = 'session-with-allow';
  const history: string[] = [];
  const response = { publicShare: {
    id: 'artifact', subject: { kind: 'artifact', id: 'artifact' }, audience: 'signed_in' as const, expiresAt: null, maxUses: null, useCount: 0,
    isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1',
  } };
  const executor = createActionExecutor({
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ['agent'] },
    } }),
    readSessionApprovalConsents: async () => ({ sessionId, rows: [
      { actionId, audience: 'agent', mode: 'allowed' },
    ] }),
    artifactAction: async () => response,
    approvalsCreate: async () => ({ artifactId: 'approval' }),
  });
  const result = await executor.execute(actionId, {
    artifactId: 'artifact', audience: 'signed_in', ...(preserveExisting ? { preserveExisting: true } : {}),
  }, {
    surface: 'mcp', serverId: 'home', runtimeAccountId: 'owner', defaultSessionId: sessionId,
    actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    sessionAllowedActionHistory: { sessionId, commit: async (_id, event) => { history.push(event.outcome); } },
  });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, allowedInSession: true, result: response });
  expect(history).toEqual(outcomes);
});
