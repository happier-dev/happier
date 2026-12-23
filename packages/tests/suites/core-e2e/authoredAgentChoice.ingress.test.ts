import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { EXECUTION_RUN_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { readReviewStartActionResultV1, ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { buildBackendTargetKey } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { buildBackendTargetKeyV2, normalizeBackendTargetKeyV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isRecord } from '@happier-dev/protocol/common/records';
import { DiscussionCreateResultV1Schema, DiscussionInviteResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { readSessionRoleIdV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { WorkflowInvocationListResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'authored-agent-choice' });
const target = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
type Machine = Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;

describe('Authored choices in signed Session and Run ingress', () => {
  let fixture: TeamSetupFFixture;
  let author: Account;
  let machine: Machine;
  let roleId: string;
  let nativeLog: string;

  async function runAction(actionId: ActionId, input: unknown) {
    const outcome = await author.executeReviewed(actionId, input);
    if (!outcome.ok) throw new Error(`${actionId} refused: ${outcome.errorCode}`);
    return outcome.result;
  }

  async function runPersonAction(actionId: ActionId, input: unknown, context?: Partial<ActionExecutorContext>) {
    const outcome = await author.executeAsPerson(actionId, input, context);
    if (!outcome.ok) throw new Error(`${actionId} refused: ${outcome.errorCode}`);
    return outcome.result;
  }

  async function startSession(selection: { roleId: string } | { presetId: string }) {
    const result = await author.executeAsPerson('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      terminal: { mode: 'plain' }, ...('roleId' in selection ? { agentTarget: target } : {}), ...selection,
    });
    if (!result.ok) throw new Error(`Session start refused: ${result.errorCode}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(result.result);
    if (session.type !== 'success') throw new Error(`Session start settled ${session.type}`);
    expect(await fetchSessionV2(fixture.server.baseUrl, author.auth.token, session.sessionId))
      .toMatchObject({ id: session.sessionId });
    return session.sessionId;
  }

  async function startFromArgv(args: string[], label: string) {
    const envelope = await fixture.createSessionFromArgv(machine, args, label);
    expect(envelope).toMatchObject({ ok: true, kind: 'session_create' });
    const { session } = z.object({ session: z.object({ id: z.string() }) }).parse(envelope.data);
    expect(await fetchSessionV2(fixture.server.baseUrl, author.auth.token, session.id)).toMatchObject({ id: session.id });
    return session.id;
  }

  async function completeNativeTurn(sessionId: string, prompt: string) {
    const execute = await fixture.resolveSessionControlExecute(author, machine);
    expect(await execute('session.message.send', { sessionId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForFakeClaudeUserText(nativeLog, text => text.includes(prompt));
    await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, author.auth.token, sessionId)).latestTurnStatus === 'completed',
      { context: 'the signed Session completes its native turn', intervalMs: 1_000 });
  }

  async function savePreset(permission: 'read-only' | 'default', name: string) {
    const presetId = randomUUID();
    const now = Date.now();
    const targetKey = buildBackendTargetKeyV2(target);
    const profile = { v: 3, id: presetId, name, createdAt: now, updatedAt: now,
      startsAs: { kind: 'role', roleId }, preferredAgentTargetKey: targetKey,
      defaultPermissionModeByTargetKey: { [targetKey]: permission } };
    expect(await runAction('launch_profiles.create', { profile, expectedRevision: 'absent' }))
      .toMatchObject({ status: 'updated', id: presetId });
    return profile;
  }

  async function inviteModel(selection: { agentTarget: typeof target; permissionMode: 'read-only' } | { agentTarget: typeof target; profileId: string }) {
    const { discussion } = DiscussionCreateResultV1Schema.parse(await runAction('discussion.create', {
      title: 'Release evidence', firstMessage: { content: { v: 1, parts: [{ t: 'text', text: 'Which evidence is missing?' }] } },
    }));
    const participantSlotId = randomUUID();
    const invited = DiscussionInviteResultV1Schema.parse(await runPersonAction('discussion.invite', {
      discussionId: discussion.id, participant: { kind: 'model', participantSlotId,
        launch: { executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
          terminal: { mode: 'plain' }, ...selection } }, answerPolicy: 'when_addressed',
    }));
    expect(invited.modelParticipant).toMatchObject({ participant: { kind: 'model', participantSlotId }, sessionId: expect.any(String) });
    const started = invited.sessionStart;
    if (started?.type !== 'success') throw new Error(`Discussion model start settled ${started?.type ?? 'without a Session'}`);
    expect(await fetchSessionV2(fixture.server.baseUrl, author.auth.token, started.sessionId)).toMatchObject({ id: started.sessionId });
    return started.sessionId;
  }

  async function startReview(presetId?: string) {
    const parent = SessionSpawnNewActionResultV1Schema.parse(await runPersonAction('session.spawn_new', {
      executionTarget: machine.target, agentTarget: target,
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    }));
    if (parent.type !== 'success') throw new Error(`Review parent settled ${parent.type}`);
    const { sessionId } = parent;
    await completeNativeTurn(sessionId, `Collect the facts for Review ${sessionId}.`);
    const ui = await connectUiPersonActionClient({ ...fixture.personActionConnection, accountSecret: author.auth.accountSigningSeed });
    try { await runReview(ui.executeConfirmed, sessionId, presetId); }
    finally { await ui.close(); }
  }

  async function runReview(execute: Awaited<ReturnType<typeof connectUiPersonActionClient>>['executeConfirmed'], sessionId: string,
    presetId?: string) {
    const reviewers = [{ kind: 'engine' as const, engineId: 'claude', modelId: 'claude-sonnet-4-5',
      connectedServices: null, ...(presetId ? { presetId } : {}) }];
    async function act(actionId: 'review.start' | 'action.operations.get' | 'execution.run.get', input: unknown) {
      const result = await execute(actionId, input, { defaultSessionId: sessionId });
      if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
      return result.result;
    }
    let result = await act('review.start', {
      sessionId, reviewers, instructions: 'Review the release evidence.', scope: 'repository',
      cwd: machine.workspaceDir, reviewCommentAuthorIntent: 'open',
    });
    const receipt = ActionOperationAcceptedResultSchema.safeParse(result);
    if (receipt.success) {
      const observed = ActionOperationGetV1ResponseSchema.parse(await act('action.operations.get', {
        serverId: fixture.serverId, machineId: receipt.data.machineId,
        operationId: receipt.data.operationId, waitForTerminal: true,
      }));
      if (observed.kind !== 'found' || observed.operation.state !== 'succeeded') {
        throw new Error(`The Review operation settled ${observed.kind === 'found' ? observed.operation.state : observed.kind}`);
      }
      result = observed.operation.result;
    }
    const settled = ReviewStartTerminalValueV1Schema.safeParse(result);
    let runId: string;
    if (settled.success) {
      expect(settled.data.perEngineOutcome).toEqual([expect.objectContaining({ outcome: 'completed', runId: expect.any(String) })]);
      const observed = settled.data.perEngineOutcome[0]?.runId;
      if (!observed) throw new Error('Review result omitted its Run');
      runId = observed;
    } else {
      const started = readReviewStartActionResultV1(result, { reviewers });
      if (started.kind !== 'native') {
        const rows = isRecord(result) && Array.isArray(result.results) ? result.results : [];
        const summary = rows.map(row => isRecord(row) ? { ok: row.ok, errorCode: row.errorCode,
          resultFields: isRecord(row.result) ? Object.keys(row.result) : [] } : null);
        throw new Error(`Review start settled ${started.kind}: ${JSON.stringify(summary)}`);
      }
      expect(started).toMatchObject({ failed: [], runs: [{ runId: expect.any(String) }] });
      const observed = started.runs[0]?.runId;
      if (!observed) throw new Error('Review start omitted its Run');
      runId = observed;
    }
    let completed: ReturnType<typeof ExecutionRunGetResponseSchema.parse> | undefined;
    await waitFor(async () => {
      completed = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId, includeStructured: true }));
      return completed.run.status !== 'running';
    }, { context: 'signed Review Run settles' });
    expect(completed).toMatchObject({ run: { runId, status: 'succeeded', permissionMode: 'read_only' },
      structuredMeta: { kind: 'review_findings.v2' } });
  }

  beforeAll(async () => {
    const testDir = run.testDir('signed-start');
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'), captureEnvironmentKeys: [],
      logFullStdin: true, scenario: 'review-json' });
    nativeLog = native.logPath;
    fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
      observeActionRequests: true, advertiseRequestObservationEndpoint: true,
      serverEnv: { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
    author = await fixture.createAccount('choice-author');
    expect((await fixture.claimHomeOwner(author)).result.status).toBe('claimed');
    machine = await fixture.enrollDaemon(author, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const saved = await runAction('roles.create', { role: {
      ...BUILT_IN_ROLES_V1.builder, name: 'Release implementation',
      // Role writes use the ordered instruction body accepted by the current Action.
      instructions: roleInstructionsFromTextV1('Check the release evidence.'),
    } });
    roleId = RoleActionOutputSchemasV1['roles.create'].parse(saved).roleId;
  });

  afterAll(async () => fixture?.stop());

  it('starts a Session using the saved Role through the current signed entry', async () => {
    await fixture.assertKnownGoodMachineControl(author, machine);
    const sessionId = await startSession({ roleId });
    expect(readSessionRoleIdV1(await author.readSessionMetadata(sessionId))).toBe(roleId);
    await completeNativeTurn(sessionId, 'Use the saved Release implementation Role to review the findings.');
  });

  it.fails('seeds Work visibility on the real daemon birth and keeps the later person choice (F2, PC-SPINE U1 and U10)', async () => {
    const prompt = 'Summarize the document’s release checklist.';
    fixture.takeRequestObservations();
    const created = SessionSpawnNewActionResultV1Schema.parse(await runPersonAction('session.spawn_new', {
      executionTarget: machine.target, agentTarget: target, presetId: 'builtin:work',
      directory: { kind: 'managed' }, terminal: { mode: 'plain' }, initialInput: { text: prompt },
    }));
    if (created.type !== 'success') throw new Error(`Work start settled ${created.type}`);
    const { sessionId } = created;
    const born = await author.readSessionMetadata(sessionId);
    expect(readSessionRoleIdV1(born)).toBe('assistant');
    expect(born).toMatchObject({ work: { viewPreferences: { toolCalls: 'hidden' } } });
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
      .toHaveLength(1);
    await waitForFakeClaudeUserText(nativeLog, text => text.includes(prompt));
    await runPersonAction('session.view.toolCalls.set', { sessionId, toolCalls: 'grouped' }, { defaultSessionId: sessionId });
    expect(await author.readSessionMetadata(sessionId)).toMatchObject({ work: { viewPreferences: { toolCalls: 'grouped' } } });
  });

  it('switches an ordinary live Session to the selected saved Role (F3, PC-SPINE U1)', async () => {
    const sessionId = await startSession({ roleId: 'builder' });
    await completeNativeTurn(sessionId, 'Confirm the Builder Session is ready.');
    expect(await runPersonAction('session.role.set', { sessionId, roleId }, { defaultSessionId: sessionId })).toMatchObject({ updated: true });
    await waitFor(async () => readSessionRoleIdV1(await author.readSessionMetadata(sessionId)) === roleId,
      { context: 'the saved Role switch is visible from Home', intervalMs: 1_000 });
    expect(await fetchSessionV2(fixture.server.baseUrl, author.auth.token, sessionId)).toMatchObject({ id: sessionId });
  });

  it('creates an ordinary Session through the installed CLI command', async () => {
    await startFromArgv(['--agent', 'claude', '--permission-mode', 'read-only'], 'authored-choice-argv-control');
  });

  it('switches Roles through native Session MCP and preserves Builder when the policy change requires restart', async () => {
    const sessionId = await startSession({ roleId: 'builder' });
    const session = { sessionId, logPath: nativeLog };
    const readRole = async () => readSessionRoleIdV1(await author.readSessionMetadata(sessionId));
    const readSession = () => fetchSessionV2(fixture.server.baseUrl, author.auth.token, sessionId);
    expect(await readRole()).toBe('builder');

    const setRole = async (targetRoleId: string) => {
      const previousTurnId = (await readSession()).latestTurnId;
      const outcome = await fixture.executeSessionMcpAction(author, session, 'session.role.set', { sessionId, roleId: targetRoleId });
      await waitFor(async () => {
        const current = await readSession();
        return current.latestTurnId !== previousTurnId && current.latestTurnStatus === 'completed';
      }, { context: 'the native Session MCP turn completes', intervalMs: 1_000 });
      return outcome;
    };

    expect(await setRole('orchestrator')).toMatchObject({ ok: false, errorCode: 'role_policy_restart_required' });
    expect(await readRole()).toBe('builder');
    expect(await setRole(roleId)).toMatchObject({ ok: true, result: { updated: true } });
    await waitFor(async () => await readRole() === roleId,
      { context: 'Home persists the saved Role after the native MCP turn', intervalMs: 1_000 });
  });

  it('starts a new Discussion participant with an explicitly authored setup (F17)', async () => {
    const sessionId = await inviteModel({ agentTarget: target, permissionMode: 'read-only' });
    expect(await author.readSessionMetadata(sessionId)).toMatchObject({ machineId: machine.target.machineId, permissionMode: 'read-only' });
  });

  it.fails('starts the ordinary Review engine through one native Run with a persisted result (F17, PC-CORE-S1 U2 / ROOTLESS-HOST-RUNS)', async () => {
    await startReview();
  });

  it('launches a Discussion participant from its selected saved Preset (F17, PC-SPINE U1 and U5)', async () => {
    const { id } = await savePreset('read-only', 'Release discussion');
    const sessionId = await inviteModel({ agentTarget: target, profileId: id });
    expect(await author.readSessionMetadata(sessionId)).toMatchObject({ machineId: machine.target.machineId, permissionMode: 'read-only' });
  });

  it.fails('caps a write-capable reviewer Preset at read-only through the signed Review start (F17, PC-SPINE U1 and U5)', async () => {
    const { id } = await savePreset('default', 'Release review with workspace writes');
    await startReview(id);
  });

  it('reopens the same saved Preset choices after CLI, Action and Workflow births and applies them to Runs', async () => {
    const presetId = randomUUID();
    const agentTargetKey = buildBackendTargetKeyV2(target);
    const modelId = 'claude-sonnet-4-5';
    const now = Date.now();
    const profile = LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Release implementation parity', createdAt: now, updatedAt: now,
      preferredAgentTargetKey: agentTargetKey,
      preferredModelSelection: { v: 2, updatedAt: now, ref: { source: 'native', agentTargetKey, modelId } },
      defaultPermissionModeByTargetKey: { [agentTargetKey]: 'read-only' },
    });
    expect(await runAction('launch_profiles.create', { profile, expectedRevision: 'absent' }))
      .toMatchObject({ status: 'updated', id: presetId });
    const saved = await runAction('launch_profiles.read', { id: presetId });
    fixture.takeRequestObservations();
    function readsPrivatePreset({ method, path }: { method: string; path: string }) {
      const requestPath = path.split('?')[0];
      return (method === 'GET' && requestPath === PROFILE_ROWS_ROUTE_V1)
        || (method === 'POST' && requestPath === PROFILE_RECORD_READ_ROUTE_V1);
    }
    const presetReads = () => fixture.takeRequestObservations().filter(readsPrivatePreset);
    const fromArgv = await startFromArgv(['--launch-profile', presetId], 'authored-choice-argv-preset');
    expect(presetReads()).toHaveLength(1);
    const fromAction = SessionSpawnNewActionResultV1Schema.parse(await runPersonAction(SESSION_SPAWN_NEW_ACTION_ID_V1, {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      terminal: { mode: 'plain' }, profileId: presetId,
    }));
    if (fromAction.type !== 'success') throw new Error(`Action Session settled ${fromAction.type}`);
    expect(presetReads()).toHaveLength(1);

    const machineContext = {
      executionRunTargetMachineId: machine.target.machineId,
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
        project: { machineId: machine.target.machineId, directory: machine.workspaceDir } },
    } as const;
    await author.withPersonActionClient(async execute => {
      async function act(actionId: ActionId, input: unknown, context: Partial<ActionExecutorContext> = machineContext) {
        const result = await execute(actionId, input, context);
        if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
        return result.result;
      }
      const runId = randomUUID();
      expect(WorkflowRunStartResultV1Schema.parse(await act(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId, executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
          version: 1, defaults: { profileId: presetId, conversation: { kind: 'fresh' }, terminal: { mode: 'plain' } },
          blocks: [{ kind: 'step', id: 'release-parity', input: [], result: { kind: 'text' },
            document: { text: 'Report the release checklist.', references: [], attachments: [] } }],
        } },
      })).run.id).toBe(runId);
      expect(await act('workflow.run.wait', { runId, conditions: ['terminal'] }))
        .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
      const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', { runId, includeContent: true }));
      const execution = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'release-parity')?.progress.execution;
      if (execution?.kind !== 'session') throw new Error('Workflow did not retain the Session opened for its step');
      const sessionIds = new Set([fromArgv, fromAction.sessionId, execution.sessionId]);
      expect(sessionIds.size).toBe(3);
      for (const id of sessionIds) {
        const metadata = await author.readSessionMetadata(id);
        expect(metadata).toMatchObject({ machineId: machine.target.machineId, profileId: presetId, permissionMode: 'read-only',
          modelSelectionIntentV2: { ref: { agentTargetKey, modelId } } });
      }
      fixture.takeRequestObservations();
      await completeNativeTurn(fromAction.sessionId, 'Review using the admitted Preset.');
      expect(presetReads()).toEqual([]);

      for (const sessionId of [fromAction.sessionId, null]) {
        const runContext = sessionId ? { defaultSessionId: sessionId } : machineContext;
        const instructions = `Inspect the release evidence in the ${sessionId ? 'attached' : 'detached'} Run.`;
        const result = await act(EXECUTION_RUN_START_ACTION_ID_V1, {
          presetId, sessionId, ...(sessionId ? {} : { cwd: machine.workspaceDir }),
          intent: 'agent', instructions, retentionPolicy: 'resumable',
          runClass: 'bounded', ioMode: 'request_response', waitForCompletion: true,
        }, runContext);
        expect(result).toMatchObject({ runId: expect.any(String), wait: { ok: true, status: 'succeeded' } });
        const runId = z.object({ runId: z.string() }).parse(result).runId;
        const { run } = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId }, runContext));
        expect(run).toMatchObject({ resolvedSelection: { modelSelection: { agentTargetKey, modelId } } });
        expect(normalizeBackendTargetKeyV2Input(buildBackendTargetKey(run.backendTarget))).toBe(agentTargetKey);
        expect(parseAgentPermissionIntentV1Alias(run.permissionMode)).toBe('read-only');
        await waitForFakeClaudeUserText(nativeLog, text => text.includes(instructions));
        expect(fixture.takeRequestObservations().filter(({ method, path }) =>
          method === 'POST' && path === PROFILE_RECORDS_ROUTE_V1)).toEqual([]);
      }
    });
    expect(await runAction('launch_profiles.read', { id: presetId })).toEqual(saved);
  });
});
