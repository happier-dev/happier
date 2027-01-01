import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { FilesystemWriteFileOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRepositoryDefinitionUpdateResultV1Schema,
  WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { connectExternalMcp, parseMcpActionExecuteResult } from '../../src/testkit/externalMcp';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { repoRootDir } from '../../src/testkit/paths';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { settleReviewedSessionMcpAction, startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'repository-workflow-consent' });
const featureEnv = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const path = '.happier/workflows/review.yaml';
const workflow = `repo:${path}`;
const yaml = (prompt: string) => `kind: happier.workflow\nversion: 1\ndefinition:\n  version: 1\n  blocks:\n    - kind: wait\n      id: review\n      document: {text: ${prompt}, references: [], attachments: []}\n`;
const digest = (content: string) => createHash('sha256').update(content).digest('hex');

function result(outcome: ActionExecuteResult) {
  expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
  if (!outcome.ok) throw new Error(outcome.errorCode);
  return outcome.result;
}

const cleanups: Array<() => Promise<unknown>> = [];
const requesterCleanups: Array<() => Promise<unknown>> = [];

async function startFixture() {
  let databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
  if (!databaseUrl) {
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    cleanups.push(postgres.stop);
    databaseUrl = postgres.homeDatabaseUrl;
  }
  const home = await startFinJourneyFixture({ testDir: run.testDir('home'), dbProvider: 'postgres',
    serverEnv: { ...process.env, ...featureEnv, DATABASE_URL: databaseUrl } });
  cleanups.push(home.stop);
  const actor = await home.createAccount('workflow-author');
  await home.claimHomeOwner(actor);
  const machine = await home.enrollDaemon(actor, { env: featureEnv, recoverMachineContentRoot: true });
  await initGitRepo({ repoDir: machine.workspaceDir });
  return { actor, home, machine };
}

async function connectRequester({ actor, home, machine }: Awaited<ReturnType<typeof startFixture>>) {
  const ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: actor.auth.accountSigningSeed });
  requesterCleanups.push(ui.close);
  const executeAsPerson = (actionId: ActionId, input: unknown, workspaceRefId?: string) => ui.executeConfirmed(actionId, input, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui.serverId,
    serverIdentityId: home.serverId, actionRequestId: randomUUID(),
    ...(workspaceRefId || actionId === 'projects.open' ? { externalActionTarget: {
      kind: 'machine', machineId: machine.target.machineId,
      ...(workspaceRefId ? { project: { machineId: machine.target.machineId, directory: machine.workspaceDir, workspaceRefId } } : {}),
    } } : {}),
  }).catch((cause: unknown) => {
    throw new Error(`The App Workflow fixture could not invoke ${actionId}`, { cause });
  });
  const opened = OpenProjectResultV1Schema.parse(result(await executeAsPerson('projects.open', { ...machine.target,
    source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } })));
  if (opened.kind !== 'opened') throw new Error(`Could not open fixture Project (${opened.kind})`);
  const workspaceRefId = opened.workspace.workspaceId;
  const callWorkflow = (actionId: ActionId, input: unknown) => executeAsPerson(actionId, input, workspaceRefId);
  const start = () => callWorkflow('workflow.run.start', { runId: randomUUID(), source: { kind: 'repo', workflow } });
  await mkdir(join(machine.workspaceDir, '.happier/workflows'), { recursive: true });
  const initial = yaml('Initial review');
  await writeFile(join(machine.workspaceDir, path), initial);
  const agent = await startSessionMcpAgent({ testDir: run.testDir('agent'), directory: machine.workspaceDir,
    daemonState: machine.daemon.state, executeAsPerson: (actionId, input) => actor.execute(actionId, input, { presentUserConfirmation: { actionId } }) });
  requesterCleanups.push(agent.stop);
  const mcp = await connectExternalMcp({ sessionId: agent.sessionId, cliHome: machine.homeDir, serverBaseUrl: home.server.baseUrl,
    cliLaunch: { command: process.execPath,
      args: [resolve(repoRootDir(), 'apps/cli/src/index.ts'), '--server', machine.cliServerId],
      env: { HAPPIER_VARIANT: 'dev', NODE_OPTIONS: home.sourceOptions } } });
  requesterCleanups.push(() => mcp.transport.close(), () => mcp.client.close());
  return { actor, agent, callWorkflow, executeAsPerson, home, initial, machine, mcp, start };
}

let enrolled: Awaited<ReturnType<typeof startFixture>>;
let fixture: Awaited<ReturnType<typeof connectRequester>>;
beforeAll(async () => { enrolled = await startFixture(); }, 0);
beforeEach(async () => { fixture = await connectRequester(enrolled); }, 0);
async function finishCleanups(callbacks: Array<() => Promise<unknown>>) {
  const cleanupFailures: unknown[] = [];
  for (const cleanup of callbacks.splice(0).reverse()) try { await cleanup(); } catch (error) { cleanupFailures.push(error); }
  for (const error of cleanupFailures) console.error(error);
}
afterEach(async () => { await finishCleanups(requesterCleanups); });
afterAll(async () => { await finishCleanups(cleanups); });

it('keeps Agent and MCP saves untrusted and remembers only the exact separately approved Start', async () => {
  const { actor, agent, callWorkflow, executeAsPerson, home, initial, machine, mcp, start } = fixture;
  const peer = await home.createAccount('different-requester');
  const decide = (artifactId: string) => executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
  const settle = (outcome: ActionExecuteResult) => settleReviewedSessionMcpAction(outcome, {
    serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: actor.credentials.token,
    execute: (actionId, input) => actor.execute(actionId, input), decide,
  });
  const authoring = [
    { source: 'Agent', execute: agent.execute },
    { source: 'MCP', execute: async (actionId: ActionId, input: unknown) => parseMcpActionExecuteResult(
      await mcp.client.callTool({ name: 'action_execute', arguments: { actionId, input } })) },
  ];
  let previous = initial;
  for (const { source, execute } of authoring) {
    const untrustedConsent = previous === initial ? 'review_required' : 'changed_since_approved';
    const value = yaml(`${source} wrote this`);
    const written = await settle(await execute('daemon.filesystem.writeFile', {
      rootPath: machine.workspaceDir, path, expectedHash: digest(previous), content: Buffer.from(value).toString('base64'),
    }));
    expect(FilesystemWriteFileOutputSchema.parse(result(written))).toMatchObject({ success: true, hash: digest(value) });
    expect(await readFile(join(machine.workspaceDir, path), 'utf8')).toBe(value);
    expect(WorkflowRepositoryDefinitionGetResultV1Schema.parse(result(await callWorkflow('workflow.definition.get', { workflow }))))
      .toMatchObject({ consent: untrustedConsent, digest: digest(value) });
    expect(ActionApprovalRequestCreatedResultSchema.parse(result(await start()))).toMatchObject({ actionId: 'workflow.run.start' });

    const authored = yaml(`${source} saved this Workflow`);
    const saved = await settle(await execute('workflow.definition.update', { workflow, expectedHash: digest(value), yaml: authored }));
    expect(WorkflowRepositoryDefinitionUpdateResultV1Schema.parse(result(saved)))
      .toMatchObject({ consent: untrustedConsent, digest: digest(authored) });
    expect(await readFile(join(machine.workspaceDir, path), 'utf8')).toBe(authored);
    const startAsRequester = () => execute('workflow.run.start', { runId: randomUUID(), source: { kind: 'repo', workflow } });
    const pendingStart = await startAsRequester();
    const approval = ActionApprovalRequestCreatedResultSchema.parse(result(pendingStart));
    expect(approval).toMatchObject({ actionId: 'workflow.run.start' });
    expect(await peer.execute('approval.request.decide', { artifactId: approval.artifactId, decision: 'approve' },
      { presentUserConfirmation: { actionId: 'approval.request.decide' } })).toMatchObject({
      ok: false, errorCode: 'approval_not_found',
    });

    const outsideEdit = yaml(`Unreviewed edit after ${source} requested Start`);
    await writeFile(join(machine.workspaceDir, path), outsideEdit);
    const replay = WorkflowRunStartResultV1Schema.parse(result(await settle(pendingStart)));
    const openedRun = WorkflowRunGetResultV1Schema.parse(result(await executeAsPerson('workflow.run.get', { runId: replay.run.id })));
    expect(openedRun.acceptedContext.source).toMatchObject({ kind: 'repo', workflow, digest: digest(authored) });
    expect(openedRun.authoredDefinition.blocks).toMatchObject([{ kind: 'wait', document: { text: `${source} saved this Workflow` } }]);
    expect(ActionApprovalRequestCreatedResultSchema.parse(result(await startAsRequester()))).toMatchObject({ actionId: 'workflow.run.start' });

    await writeFile(join(machine.workspaceDir, path), authored);
    expect(WorkflowRepositoryDefinitionGetResultV1Schema.parse(result(await callWorkflow('workflow.definition.get', { workflow }))))
      .toMatchObject({ consent: 'trusted', digest: digest(authored) });
    const fresh = await startAsRequester();
    expect(ActionApprovalRequestCreatedResultSchema.safeParse(result(fresh)).success).toBe(false);
    expect(WorkflowRunStartResultV1Schema.parse(result(await settle(fresh)))).toMatchObject({ admission: 'created' });
    previous = authored;
  }

  const authored = yaml('Person saved this');
  expect(WorkflowRepositoryDefinitionUpdateResultV1Schema.parse(result(await callWorkflow('workflow.definition.update', {
    workflow, expectedHash: digest(previous), yaml: authored,
  })))).toMatchObject({ consent: 'trusted', digest: digest(authored) });
  expect(WorkflowRunStartResultV1Schema.parse(result(await start()))).toMatchObject({ admission: 'created' });
});

it('asks once per exact repository version, including a suite child', async () => {
  const { actor, callWorkflow, executeAsPerson, home, machine } = fixture;
  const childPath = '.happier/workflows/check.yaml';
  const childRef = `repo:${childPath}`;
  const child = (label: string) => [
    'kind: happier.workflow', 'version: 1', 'definition:', '  version: 1', '  purpose: test', '  blocks:',
    '    - kind: action', '      id: check', '      actionId: machines.command.run',
    `      input: {command: {kind: literal, value: 'printf ${label}'}}`, '',
  ].join('\n');
  const suite = [
    'kind: happier.workflow', 'version: 1', 'definition:', '  version: 1', '  purpose: suite', '  blocks:',
    `    - {kind: workflow, id: check-child, workflowRef: '${childRef}', input: {}}`, '',
  ].join('\n');
  const start = () => callWorkflow('workflow.run.start', { runId: randomUUID(), source: { kind: 'repo', workflow } });
  const settle = (outcome: ActionExecuteResult) => settleReviewedSessionMcpAction(outcome, {
    serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: actor.credentials.token,
    execute: (actionId, input) => actor.execute(actionId, input), decide: artifactId => executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' }),
  });
  const approve = async (outcome: ActionExecuteResult) => {
    expect(ActionApprovalRequestCreatedResultSchema.parse(result(outcome))).toMatchObject({ actionId: 'workflow.run.start' });
    return settle(outcome);
  };
  const reachedEffectWithoutAsking = async (outcome: ActionExecuteResult, stdout: string) => {
    expect(ActionApprovalRequestCreatedResultSchema.safeParse(result(outcome)).success).toBe(false);
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(result(await settle(outcome)));
    expect(result(await settle(await executeAsPerson('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] }))))
      .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
    const history = WorkflowInvocationListResultV1Schema.parse(result(await executeAsPerson(
      'workflow.run.invocations.list', { runId, includeContent: true },
    )));
    expect(history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'check'))
      .toMatchObject({ index: { lifecycle: 'completed' }, progress: { result: { stdout } } });
  };

  await writeFile(join(machine.workspaceDir, path), child('original'));
  await reachedEffectWithoutAsking(await approve(await start()), 'original');
  await reachedEffectWithoutAsking(await start(), 'original');

  await writeFile(join(machine.workspaceDir, childPath), child('in-suite'));
  await writeFile(join(machine.workspaceDir, path), suite);
  await reachedEffectWithoutAsking(await approve(await start()), 'in-suite');
  await reachedEffectWithoutAsking(await start(), 'in-suite');

  await writeFile(join(machine.workspaceDir, childPath), child('changed-child'));
  expect(WorkflowRepositoryDefinitionGetResultV1Schema.parse(result(await callWorkflow('workflow.definition.get', { workflow }))))
    .toMatchObject({ consent: 'trusted', digest: digest(suite) });
  await reachedEffectWithoutAsking(await approve(await start()), 'changed-child');
  await reachedEffectWithoutAsking(await start(), 'changed-child');
}, 600_000);

it('keeps an Agent command on approval when the person retries failed repository tests', async () => {
  const { actor, agent, callWorkflow, executeAsPerson, home, machine } = fixture;
  const childPath = '.happier/workflows/retry-check.yaml';
  const header = [
    'kind: happier.workflow', 'version: 1', 'definition:', '  version: 1',
    '  inputs: [{name: message, valueType: string, required: true}]',
  ];
  await writeFile(join(machine.workspaceDir, childPath), [...header, '  purpose: test', '  blocks:',
    '    - kind: action', '      id: check', '      actionId: machines.command.run',
    "      input: {command: {kind: literal, value: 'cat; exit 7'}, stdin: {kind: input, name: message}}", '',
  ].join('\n'));
  await writeFile(join(machine.workspaceDir, path), [...header, '  purpose: suite', '  blocks:',
    `    - kind: workflow\n      id: check-child\n      workflowRef: 'repo:${childPath}'`,
    '      input: {message: {kind: input, name: message}}', '',
  ].join('\n'));
  const act = async (actionId: ActionId, input: unknown) => result(await executeAsPerson(actionId, input));
  const decide = (artifactId: string) => executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
  const start = { runId: randomUUID(), source: { kind: 'repo', workflow }, inputs: { message: 'agent-supplied' } };
  const pending = await agent.execute('workflow.run.start', start);
  expect(ActionApprovalRequestCreatedResultSchema.parse(result(pending))).toMatchObject({ actionId: 'workflow.run.start' });
  const admitted = await settleReviewedSessionMcpAction(pending, {
    serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: actor.credentials.token,
    execute: (actionId, input) => actor.execute(actionId, input), decide,
  });
  expect(WorkflowRunStartResultV1Schema.parse(result(admitted)).run.id).toBe(start.runId);

  const wait = (runId: string) => act('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] });
  const heldCommand = async (runId: string) => {
    expect(await wait(runId)).toMatchObject({ observation: 'needs_attention' });
    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', { runId, includeContent: true }));
    const command = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'check');
    expect(command?.index.lifecycle).toBe('waiting_for_approval');
    if (command?.progress.execution?.kind !== 'action') throw new Error('Expected the held command to expose its approval');
    return ActionApprovalRequestCreatedResultSchema.parse(command.progress.execution.output);
  };
  result(await decide((await heldCommand(start.runId)).artifactId));
  expect(await act('workflow.run.wait', { runId: start.runId, conditions: ['terminal'] }))
    .toMatchObject({ observation: 'terminal', run: { state: 'failed' } });

  const previous = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: start.runId }));
  const retryId = randomUUID();
  const retried = await callWorkflow('workflow.run.start', {
    runId: retryId, source: start.source, inputs: previous.acceptedContext.inputs,
    testSelection: { kind: 'failed_in_run', runId: start.runId },
  });
  expect(WorkflowRunStartResultV1Schema.parse(result(retried)).run.id).toBe(retryId);
  expect(await heldCommand(retryId)).toMatchObject({ actionId: 'machines.command.run' });
}, 600_000);

it('holds the action explicitly set to Ask in an approved repository Workflow', async () => {
  const { actor, callWorkflow, executeAsPerson, home, machine } = fixture;
  const policy = ActionPolicyOutputSchemas['actions.policy.set'].parse(result(await executeAsPerson('actions.policy.set', {
    profileChange: { kind: 'create', profile: {
      name: 'Ask before this command',
      actions: { 'machines.command.run': { approvalRequiredSurfaces: ['agent'] } },
    } },
  })));
  if (!('profileChange' in policy) || policy.profileChange.kind !== 'create') throw new Error('Expected the new profile');
  await writeFile(join(machine.workspaceDir, path), [
    'kind: happier.workflow', 'version: 1', 'definition:', '  version: 1', '  blocks:',
    '    - kind: action', '      id: ordinary', '      actionId: machines.command.run',
    "      input: {command: {kind: literal, value: 'printf ordinary'}}",
    '    - kind: action', '      id: explicit-ask', '      actionId: machines.command.run',
    `      execution: {approvalProfileId: '${policy.profileChange.id}'}`,
    "      input: {command: {kind: literal, value: 'printf after-approval'}}", '',
  ].join('\n'));
  const runId = randomUUID();
  const pending = await callWorkflow('workflow.run.start', { runId, source: { kind: 'repo', workflow } });
  expect(ActionApprovalRequestCreatedResultSchema.parse(result(pending))).toMatchObject({ actionId: 'workflow.run.start' });
  const decide = (artifactId: string) => executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
  const admitted = await settleReviewedSessionMcpAction(pending, {
    serverId: home.serverId, serverHttpBaseUrl: home.server.baseUrl, token: actor.credentials.token,
    execute: (actionId, input) => actor.execute(actionId, input), decide,
  });
  expect(WorkflowRunStartResultV1Schema.parse(result(admitted)).run.id).toBe(runId);
  const wait = async () => result(await executeAsPerson('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] }));
  const history = async () => WorkflowInvocationListResultV1Schema.parse(result(await executeAsPerson(
    'workflow.run.invocations.list', { runId, includeContent: true },
  ))).invocationDetails;
  expect(await wait()).toMatchObject({ observation: 'needs_attention' });
  const before = await history();
  expect(before?.find(row => row.progress.invocationPath.blockId === 'ordinary')).toMatchObject({
    index: { lifecycle: 'completed' }, progress: { result: { stdout: 'ordinary' } },
  });
  const held = before?.find(row => row.progress.invocationPath.blockId === 'explicit-ask');
  expect(held?.index.lifecycle).toBe('waiting_for_approval');
  if (held?.progress.execution?.kind !== 'action') throw new Error('Expected the explicitly held command');
  const approval = ActionApprovalRequestCreatedResultSchema.parse(held.progress.execution.output);
  result(await decide(approval.artifactId));
  expect(result(await executeAsPerson('workflow.run.wait', { runId, conditions: ['terminal'] })))
    .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
  expect((await history())?.find(row => row.progress.invocationPath.blockId === 'explicit-ask')).toMatchObject({
    index: { lifecycle: 'completed' }, progress: { result: { stdout: 'after-approval' } },
  });
}, 600_000);
