import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import {
  ExecutionRunGetResponseSchema,
  ExecutionRunStartResponseSchema,
  ExecutionRunWaitResultSchema,
} from '@happier-dev/protocol/execution/runs/responseSchemas';

import {
  WorkflowDefinitionCreateResultV1Schema,
  WorkflowDefinitionGetResultV1Schema,
  WorkflowRunGetResultV1Schema,
  WorkflowRunStartResultV1Schema,
  WorkflowRunWaitResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowCaptureActionResultV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionCaptureV1';

import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '../../../../apps/ui/sources/sync/domains/workflows/workflowAuthoring';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const dirs = createRunDirs({ runLabel: 'workflow-session-capture' });
const instruction = 'Write a short release changelog from the current project.';
const nextInstruction = 'Check the release changelog for missing breaking changes.';
const editedInstruction = 'Summarize package version changes in three short bullets.';
const editedNextInstruction = 'Check that the changelog names each breaking change.';
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' };

function actionValue(result: ActionExecuteResult, id: ActionId) {
  if (!result.ok) throw new Error(`${id}: ${JSON.stringify(result)}`);
  return result.result;
}

function captureItems(value: unknown) {
  const sources = WorkflowCaptureActionResultV1Schema.parse(value);
  if (!('kind' in sources) || sources.kind !== 'session_sources') throw new Error('Expected Session capture candidates');
  return sources.items;
}

async function composeCompletedTurn(
  read: () => ReturnType<typeof fetchSessionV2>,
  compose: (sessionId: string, text: string) => Promise<{ type: string }>,
  text: string,
) {
  const before = await read();
  const submitted = await compose(before.id, text);
  expect(submitted, JSON.stringify(submitted)).toMatchObject({ type: 'success' });
  await waitFor(async () => {
    const current = await read();
    return typeof current.latestTurnId === 'string' && current.latestTurnId !== before.latestTurnId
      && current.latestTurnStatus === 'completed';
  }, { context: 'the composed request finishes its Session turn' });
}

it.each(['plain', 'e2ee'] as const)('captures a finished %s Session and saves, runs and reopens the draft', async mode => {
  const testDir = dirs.testDir(mode);
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(postgres.stop);
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: {
      ...features, DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_API_RATE_LIMITS_ENABLED: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'required_e2ee',
      HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    },
  });
  onTestFinished(home.stop);
  const accountOptions = mode === 'plain' ? { encryptionMode: 'plain' as const } : {};
  const owner = await home.createAccount('Capture author', accountOptions);
  await home.claimHomeOwner(owner);
  const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true });
  const machine = await home.enrollDaemon(owner, { env: { ...features, HAPPIER_CLAUDE_PATH: native.executablePath } });
  const { sessionId } = await home.assertKnownGoodSessionControl(owner, machine);
  const { machineId } = machine.target;
  const workflowContext = { externalActionTarget: {
    kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir },
  } } as const;
  const session = { serverId: machine.target.serverId, sessionId };
  const capture = { kind: 'session' as const, session };
  const readSession = () => fetchSessionV2(home.server.baseUrl, owner.auth.token, sessionId);

  const capturedSourceId = await owner.withPersonActionClient(async (execute, compose) => {
    const act = async (id: ActionId, input: unknown, context?: Parameters<typeof execute>[2]) =>
      actionValue(await execute(id, input, context), id);
    for (const message of [instruction, nextInstruction]) {
      if (mode === 'plain') {
        expect(await act('session.message.send', { sessionId, message, reply: 'wait' })).toMatchObject({ status: 'replied' });
      } else {
        await composeCompletedTurn(readSession, compose, message);
      }
    }
    await act('session.stop', { sessionId });
    await waitFor(async () => !(await readSession()).active, { context: 'the finished Session is stopped' });
    const transcript = await act('session.transcript.get', { sessionId, roles: ['user'] });
    expect(transcript).toMatchObject({ sessionId, items: expect.arrayContaining([expect.objectContaining({ text: instruction })]) });

    const items = captureItems(await act('workflow.definition.capture', capture));
    const item = items.find(candidate => candidate.requestText === instruction);
    const nextItem = items.find(candidate => candidate.requestText === nextInstruction);
    if (!item || !nextItem) {
      const inventory = items.map(({ kind, outcome }) => ({ kind, outcome }));
      throw new Error(`A committed ${mode} request was missing from capture candidates: ${JSON.stringify(inventory)}`);
    }
    expect(item).toMatchObject({ dependsOnIds: [], actor: { kind: 'agent', agentTarget } });
    await act('session.archive', { sessionId });
    const archived = await readSession();
    expect(archived.archivedAt).toEqual(expect.any(Number));

    const name = 'Release changelog';
    const captured = WorkflowCaptureActionResultV1Schema.parse(await act('workflow.definition.capture', {
      ...capture, itemIds: [nextItem.id, item.id], name, choices: [
        { id: item.id, role: 'step', instruction: editedInstruction },
        { id: nextItem.id, role: 'step', instruction: editedNextInstruction },
      ],
    }));
    if (!('kind' in captured) || captured.kind !== 'session' || !captured.definition) {
      throw new Error(`The archived Session did not yield an editable definition: ${JSON.stringify(captured)}`);
    }
    expect(captured).toMatchObject({
      name, status: 'ready', provenance: { session }, unresolved: [],
    });
    expect(JSON.stringify(captured)).not.toContain(machine.workspaceDir);
    expect(captured.definition.blocks).toMatchObject([
      { kind: 'step', id: 'step_1', document: { text: editedInstruction }, execution: { agentTarget } },
      { kind: 'step', document: { text: editedNextInstruction }, execution: { agentTarget },
        input: [{ kind: 'result', producer: { blockId: 'step_1' } }] },
    ]);
    expect(captured.definition.inputs).toEqual([]);

    expect(await act('workflow.definition.list', {})).toMatchObject({ definitions: [] });
    expect(await act('workflow.run.list', {})).toMatchObject({ runs: [] });
    expect(await readSession()).toMatchObject({ active: false, archivedAt: archived.archivedAt, latestTurnId: archived.latestTurnId });
    expect(await act('session.transcript.get', { sessionId, roles: ['user'] })).toEqual(transcript);

    const draft = buildWorkflowEditorDraftFromDefinition({
      draftId: randomUUID(), name: captured.name, definition: captured.definition,
    });
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: draft.name, sessionCaptureProvenance: captured.provenance },
      definition: buildWorkflowDefinitionCandidate(draft),
    }));
    const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' },
      source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
      inputs: {},
    }, workflowContext));
    const waited = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
      runId: run.id, conditions: ['terminal'],
    }, workflowContext));
    expect(waited).toMatchObject({ observation: 'terminal', run: { id: run.id, state: 'succeeded' } });
    const prompts = (await readFakeClaudeLogEvents(native.logPath))
      .flatMap(event => event.type === 'sdk_stdin' && typeof event.userText === 'string' ? [event.userText] : []);
    const first = prompts.findIndex(text => text.includes(editedInstruction));
    const second = prompts.findIndex(text => text.includes(editedNextInstruction));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    const reopened = WorkflowDefinitionGetResultV1Schema.parse(await act('workflow.definition.get', { definitionId: saved.definitionId }));
    const reopenedRun = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: run.id }, workflowContext));
    expect(reopened).toMatchObject({
      revision: saved.revision, metadata: { title: name, sessionCaptureProvenance: captured.provenance }, definition: saved.definition,
    });
    expect(reopenedRun).toMatchObject({ run: { state: 'succeeded' }, authoredDefinition: saved.definition });
    return item.id;
  });

  // An unrelated signed-in person goes through the same retained Session
  // reader. Neither source discovery nor the capture can expose the text.
  const other = await home.createAccount('Unrelated person', accountOptions);
  await other.withPersonActionClient(async execute => {
    const read = await execute('session.transcript.get', { sessionId, roles: ['user'] });
    if (read.ok) throw new Error('Other Account could read the private source transcript');
    const refusal = { ok: false, errorCode: read.errorCode };
    expect(await execute('workflow.definition.capture', capture)).toMatchObject(refusal);
    expect(await execute('workflow.definition.capture', {
      ...capture, itemIds: [capturedSourceId], name: 'Private request',
    })).toMatchObject(refusal);
  });

  if (mode !== 'e2ee') return;

  const executeAsOwner = (id: ActionId, input: unknown) => owner.executeAsPerson(id, input);
  const agent = await startSessionMcpAgent({
    testDir, directory: machine.workspaceDir, daemonState: machine.daemon.state, executeAsPerson: executeAsOwner,
  });
  const agentCapture = { ...capture, session: { ...session, sessionId: agent.sessionId } };
  const ownerRequest = 'Summarize changes to the deployment procedure.';
  const ownTranscript = { sessionId: agent.sessionId, roles: ['user'] };
  const readAgentSession = () => fetchSessionV2(home.server.baseUrl, owner.auth.token, agent.sessionId);
  await owner.withPersonActionClient((_execute, compose) => composeCompletedTurn(readAgentSession, compose, ownerRequest));
  const ownerTranscript = await agent.execute('session.transcript.get', ownTranscript);
  expect(SessionTranscriptGetSemanticSuccessSchema.parse(actionValue(ownerTranscript, 'session.transcript.get')).items)
    .toContainEqual(expect.objectContaining({ text: ownerRequest }));
  const ownSources = await agent.execute('workflow.definition.capture', agentCapture);
  expect(captureItems(actionValue(ownSources, 'workflow.definition.capture')))
    .toContainEqual(expect.objectContaining({ requestText: ownerRequest }));
  expect(await agent.execute('workflow.definition.capture', capture)).toMatchObject({ ok: false, errorCode: expect.any(String) });

  const baseUrl = home.server.baseUrl;
  const [ownerId, otherId] = await Promise.all([owner, other].map(person => fetchAccountId(baseUrl, person.auth.token)));
  await setUsername(baseUrl, owner.auth.token, 'capture_owner');
  await setUsername(baseUrl, other.auth.token, 'capture_recipient');
  await addFriend(baseUrl, owner.auth.token, otherId);
  await addFriend(baseUrl, other.auth.token, ownerId);
  expect(actionValue(await executeAsOwner('session.access.grant.set', {
    sessionId: agent.sessionId, subject: { kind: 'account', accountId: otherId },
    accessLevel: 'edit', canApprovePermissions: false,
  }), 'session.access.grant.set')).toMatchObject({ changed: true });

  const recipientRequest = 'Explain which release checks run automatically.';
  await other.withPersonActionClient(async (execute, compose) => {
    await composeCompletedTurn(readAgentSession, compose, recipientRequest);
    await waitFor(async () => {
      const read = actionValue(await execute('session.transcript.get', ownTranscript), 'session.transcript.get');
      const texts = SessionTranscriptGetSemanticSuccessSchema.parse(read).items.map(item => item.text);
      return texts.includes(ownerRequest) && texts.includes(recipientRequest);
    }, { context: 'the shared transcript contains both people’s committed requests' });
    const inventory = captureItems(actionValue(await execute('workflow.definition.capture', agentCapture), 'workflow.definition.capture'));
    expect(inventory.map(item => item.requestText)).toEqual([recipientRequest]);
  });
  const executeOnMachine = await home.resolveSessionControlExecute(owner, machine);
  const helperRequest = 'Identify the release notes that still need a decision.';
  const { runId } = ExecutionRunStartResponseSchema.parse(actionValue(await executeOnMachine('execution.run.start', {
    sessionId: agent.sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    instructions: helperRequest, modelSelection: null, connectedServices: null, permissionMode: 'read_only',
    retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', localInputId: randomUUID(),
  }), 'execution.run.start'));
  const helperAddress = { sessionId: agent.sessionId, runId };
  const helperWait = await executeOnMachine('execution.run.wait', { ...helperAddress, condition: 'terminal', timeoutSeconds: 60 });
  expect(ExecutionRunWaitResultSchema.parse(actionValue(helperWait, 'execution.run.wait')))
    .toMatchObject({ ok: true, status: 'succeeded' });
  const finishedHelper = await executeOnMachine('execution.run.get', helperAddress);
  expect(ExecutionRunGetResponseSchema.parse(actionValue(finishedHelper, 'execution.run.get')).run)
    .toMatchObject({ runId, status: 'succeeded' });
  expect(await agent.stop()).toMatchObject({ ok: true });
  await waitFor(async () => !(await fetchSessionV2(baseUrl, owner.auth.token, agent.sessionId)).active,
    { context: 'the Session hosting the completed helper is stopped' });

  await owner.withPersonActionClient(async execute => {
    const inventory = captureItems(actionValue(await execute('workflow.definition.capture', agentCapture), 'workflow.definition.capture'));
    expect(inventory.map(item => item.kind)).toEqual(['helper_run']);
    const [helper] = inventory;
    expect(helper).toMatchObject({ requestText: helperRequest, outcome: 'succeeded', actor: { kind: 'agent', agentTarget } });
    if (!helper) throw new Error('The finished helper did not survive the Session stop');
    const result = await execute('workflow.definition.capture', { ...agentCapture, itemIds: [helper.id], name: 'Release notes check' });
    expect(WorkflowCaptureActionResultV1Schema.parse(actionValue(result, 'workflow.definition.capture'))).toMatchObject({
      kind: 'session', status: 'ready', unresolved: [], definition: { inputs: [], blocks: [{
        kind: 'step', document: { text: helperRequest }, execution: { agentTarget },
      }] },
    });
  });
});
