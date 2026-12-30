import { randomUUID } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { settleReviewedSessionMcpAction, startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';

const run = createRunDirs({ runLabel: 'workflow-proposal' });
const featureEnv = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const cleanups: Array<() => Promise<unknown>> = [];

function result(outcome: ActionExecuteResult) {
  expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
  if (!outcome.ok) throw new Error(outcome.errorCode);
  return outcome.result;
}

afterAll(async () => {
  const cleanupFailures: unknown[] = [];
  for (const cleanup of cleanups.reverse()) try { await cleanup(); } catch (error) { cleanupFailures.push(error); }
  for (const error of cleanupFailures) console.error(error);
});

it('starts an Agent proposal from the values chosen by the person on an encrypted Account', async () => {
  let databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
  if (!databaseUrl) {
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    cleanups.push(postgres.stop);
    databaseUrl = postgres.homeDatabaseUrl;
  }
  const home = await startFinJourneyFixture({ testDir: run.testDir('home'), dbProvider: 'postgres',
    serverEnv: { ...process.env, ...featureEnv, DATABASE_URL: databaseUrl } });
  cleanups.push(home.stop);
  const actor = await home.createAccount('workflow-proposer');
  await home.claimHomeOwner(actor);
  const machine = await home.enrollDaemon(actor, { env: featureEnv, recoverMachineContentRoot: true });
  const ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: actor.auth.accountSigningSeed });
  cleanups.push(ui.close);
  const person = (actionId: ActionId, input: unknown) => ui.executeConfirmed(actionId, input, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui.serverId,
    serverIdentityId: home.serverId, actionRequestId: randomUUID(),
  });
  const agent = await startSessionMcpAgent({ testDir: run.testDir('agent'), directory: machine.workspaceDir,
    daemonState: machine.daemon.state, executeAsPerson: (actionId, input) => actor.execute(actionId, input, { presentUserConfirmation: { actionId } }) });
  cleanups.push(agent.stop);
  expect(await person('actions.policy.set', { actionId: 'workflow.run.start', audience: 'agent', mode: 'ask_first' }))
    .toMatchObject({ ok: true, result: { actionId: 'workflow.run.start', mode: 'ask_first' } });

  const proposal = {
    runId: randomUUID(),
    source: { kind: 'inline', definition: { version: 1,
      inputs: [{ name: 'repeats', valueType: 'number', required: true }],
      blocks: [{ kind: 'wait', id: 'check', document: { text: 'Ready to check', references: [], attachments: [] } }],
    } },
    inputs: { repeats: 2 },
  };
  const pending = await agent.execute('workflow.run.start', proposal);
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(result(pending));
  const decide = { artifactId, decision: 'approve', narrowedInput: { ...proposal, inputs: { repeats: 4 } } };
  const approved = await person('approval.request.decide', decide);
  expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true });
  const started = await settleReviewedSessionMcpAction(pending, {
    serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: actor.credentials.token,
    execute: (actionId, input) => actor.execute(actionId, input), decide: async () => approved,
  });
  const startedRun = WorkflowRunStartResultV1Schema.parse(result(started));
  expect(startedRun).toMatchObject({ run: { id: proposal.runId }, admission: 'created' });
  const opened = WorkflowRunGetResultV1Schema.parse(result(await agent.execute('workflow.run.get', { runId: proposal.runId })));
  expect(opened.acceptedContext.inputs).toEqual({ repeats: 4 });
  const retry = await person('approval.request.decide', { artifactId, decision: 'approve' });
  const admittedExecution = readRecord(result(approved)).execution;
  expect(admittedExecution).toMatchObject({ ok: true });
  expect(result(retry)).toMatchObject({ status: 'executed', execution: admittedExecution });
  expect(WorkflowRunGetResultV1Schema.parse(result(await person('workflow.run.get', { runId: proposal.runId }))).run)
    .toMatchObject({ id: startedRun.run.id, createdAt: startedRun.run.createdAt });
});
