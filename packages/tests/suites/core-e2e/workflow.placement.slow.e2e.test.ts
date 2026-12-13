import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { repoRootDir } from '../../src/testkit/paths';
import { waitFor } from '../../src/testkit/timing';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';

let fixture: TeamSetupFFixture | undefined;
let account: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
let original: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
let selected: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;

beforeAll(async () => {
  const databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
    ?? (postgres = await startDatabaseWorkbenchPostgres()).homeDatabaseUrl;
  const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' };
  fixture = await startTeamSetupFFixture({ testDir: await mkdtemp(join(tmpdir(), 'workflow-placement-')),
    dbProvider: 'postgres', serverEnv: { ...features, DATABASE_URL: databaseUrl } });
  account = await fixture.createAccount('placement-owner');
  const cliLaunchSpec = { command: process.execPath, args: [resolve(repoRootDir(), 'apps/cli/src/index.ts')],
    cwd: resolve(repoRootDir(), 'apps/cli') };
  original = await fixture.enrollDaemon(account, { cliLaunchSpec, env: features });
  // Each independently paired Home gets its own installation and Machine id.
  const selectedAccount = { ...account, name: 'placement-selected' };
  selected = await fixture.enrollDaemon(selectedAccount, { cliLaunchSpec, env: features });
  await fixture.assertKnownGoodSessionControl(account, original);
  await fixture.assertKnownGoodSessionControl(account, selected);
}, 0);

afterAll(async () => {
  try { await fixture?.stop(); } finally { await postgres?.stop(); }
}, 0);

it('J6 starts a saved Workflow trigger on its selected Machine and retains that placement for its Session', async () => {
  if (!fixture) throw new Error('Fixture is unavailable');
  expect(selected.target.machineId).not.toBe(original.target.machineId);
  const authored = await account.execute('workflow.trigger.add', {
    project: { machineId: original.target.machineId, directory: selected.workspaceDir,
      sessionPlacement: { kind: 'machine', target: selected.target } },
    target: { kind: 'inline', definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        conversation: { kind: 'fresh' }, permissionMode: 'read-only', terminal: { mode: 'plain' } },
      blocks: [{ kind: 'step', id: 'placed-session', inputMode: 'none',
        document: { text: '', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    } },
    trigger: { kind: 'schedule', enabled: true,
      schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
  }, { presentUserConfirmation: { actionId: 'workflow.trigger.add' } });
  expect(authored.ok, JSON.stringify(authored)).toBe(true);
  if (!authored.ok) throw new Error(authored.errorCode);
  const { set } = WorkflowTriggerWriteResultV1Schema.parse(authored.result);
  const fired = await account.execute('workflow.trigger.run_now', { automationId: set.automationId },
    { presentUserConfirmation: { actionId: 'workflow.trigger.run_now' } });
  expect(fired.ok, JSON.stringify(fired)).toBe(true);
  if (!fired.ok) throw new Error(fired.errorCode);
  expect(AutomationV3RunMutationResponseSchema.parse(fired.result).run.automationId).toBe(set.automationId);
  let runId: string | undefined;
  await waitFor(async () => {
    const listed = await account.execute('workflow.run.list', { automationId: set.automationId });
    if (!listed.ok) throw new Error(listed.errorCode);
    const run = WorkflowRunListResultV1Schema.parse(listed.result).runs[0];
    if (!run) return false;
    expect(run.machineId).toBe(selected.target.machineId);
    runId = run.id;
    return true;
  }, { timeoutMs: 60_000, context: 'saved Workflow trigger Run publication' });
  if (!runId) throw new Error('Workflow Run is unavailable');
  const waited = await account.execute('workflow.run.wait', { runId, conditions: ['terminal'] });
  expect(waited.ok, JSON.stringify(waited)).toBe(true);
  if (!waited.ok) throw new Error(waited.errorCode);
  const terminal = WorkflowRunWaitResultV1Schema.parse(waited.result);
  const { state, errorCode, machineId, workflowCustodyState } = terminal.run;
  expect(terminal.observation, JSON.stringify({ state, errorCode, machineId, workflowCustodyState })).toBe('terminal');
  expect(state, JSON.stringify({ errorCode, machineId, workflowCustodyState })).toBe('succeeded');
  const retained = await account.execute('workflow.run.get', { runId });
  expect(retained.ok, JSON.stringify(retained)).toBe(true);
  if (!retained.ok) throw new Error(retained.errorCode);
  expect(WorkflowRunGetResultV1Schema.parse(retained.result).acceptedContext).toMatchObject({
    workspaceTarget: { sessionPlacement: { kind: 'machine', target: selected.target } },
  });
  const listed = await account.execute('workflow.run.invocations.list', { runId, includeContent: true });
  expect(listed.ok, JSON.stringify(listed)).toBe(true);
  if (!listed.ok) throw new Error(listed.errorCode);
  const placedStep = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
    ?.find(row => row.progress.blockKind === 'step')?.progress;
  const execution = placedStep?.execution;
  expect(execution?.kind, placedStep?.reason?.code).toMatch(/^session(?:_ready)?$/);
  if (execution?.kind !== 'session' && execution?.kind !== 'session_ready') throw new Error('Workflow Session did not start');
  expect(await account.readSessionMetadata(execution.sessionId)).toMatchObject({
    machineId: selected.target.machineId, path: selected.workspaceDir,
  });
}, 0);
