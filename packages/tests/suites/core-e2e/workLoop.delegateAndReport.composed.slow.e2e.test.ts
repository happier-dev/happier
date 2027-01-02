import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFailed } from 'vitest';
import { connectUiPersonActionClient, connectUiSignedInActionClient, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';

import { AccountKvMutationRequestSchema } from '@happier-dev/protocol/account/accountJsonKv';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { ExecutionRunGetResponseSchema, ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { ProjectSessionDefaultsGetOutputV1Schema } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { ProjectSourcesReadOutputV1Schema, ProjectSourcesUpdateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { readSessionRoleIdV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readArtifactReturnedV1, readReturnedBodyVersionV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { DelegateOutputV1Schema } from '@happier-dev/protocol/messages/structured/delegateOutputV1';
import { SessionFollowActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/follow/actions';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { TranscriptRawRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { readRequestOrigin, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';
import { TaskPlanBatchRequestV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { TEAM_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startActivityWebhookCaptureServer } from '../../src/testkit/activityWebhookCapture';
import { saveActivityWebhook } from '../../src/testkit/activityWebhookSettings';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { execGit } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { sleep, waitFor } from '../../src/testkit/timing';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../plugins/scm-github/src/adapter';

const run = createRunDirs({ runLabel: 'core' });
const nativeTurnWaitMs = 60_000;
// On a full worker, starting the Home and the computer alone took five minutes; the longest journey was not done after ten.
const journeyTimeoutMs = 900_000;
const quietIntervalMinutes = 1;
const quietIntervalMs = quietIntervalMinutes * 60_000;

it('returns an approved plain guest Session report after the computer restarts', { timeout: journeyTimeoutMs }, async () => {
  let checkpoint = 'start the SQLite Home';
  onTestFailed(() => { console.info(`Requester journey checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('work-loop-requester');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', observeActionRequests: true,
    // Home was still completing its SQLite startup at the default worker deadline.
    serverStartupTimeoutMs: 180_000,
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' },
  });
  const restoreFirstUse = installPersonFirstUseAnswerBoundary();
  const restoreConfirmation = installPersonTransientConfirmationBoundary();
  try {
    checkpoint = 'enroll the installed Account’s daemon and prepare its workspace';
    const [owner, requester, outsider] = await Promise.all(['owner', 'requester', 'outsider'].map(name =>
      home.createAccount(name, { encryptionMode: 'plain' })));
    const ownerId = readAccountIdFromToken(owner.auth.token);
    const requesterId = readAccountIdFromToken(requester.auth.token);
    if (!ownerId || !requesterId) throw new Error('An Account identity is missing');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'organise-offer',
    });
    const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    checkpoint = 'add the requester to the installed Account’s Team';
    await home.claimHomeOwner(owner);
    const team = await owner.executeAsPerson('teams.create', {
      v: 1, name: 'Spring offer', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
    });
    if (!team.ok) throw new Error(`Creating the guest Team refused: ${team.errorCode}`);
    const { id: teamId } = TeamCreationResultV1Schema.parse(team.result);
    expect(await owner.executeAsPerson('teams.members.add', {
      v: 1, teamId, accountId: requesterId, role: 'member', historyAccess: 'all_existing',
    })).toMatchObject({ ok: true });
    checkpoint = 'grant the requester access to the computer';
    expect(await owner.executeAsPerson('machines.access.grant.set', {
      ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: requesterId },
    })).toMatchObject({ ok: true, result: { kind: 'saved' } });
    checkpoint = 'start the requester’s roleless Session';
    const { sessionId, metadata } = await home.assertKnownGoodSessionControl(requester, machine, {
      surface: 'person', permissionMode: 'default',
    });
    expect(readSessionRoleIdV1(metadata)).toBeNull();
    const context = { defaultSessionId: sessionId };
    const withTranscript = <T>(id: string, use: (read: () => Promise<
      ReturnType<typeof SessionTranscriptGetSemanticSuccessSchema.parse>['items']
    >) => Promise<T>) => requester.withPersonActionClient(execute => use(async () => {
      const response = await execute('session.transcript.get', { sessionId: id, scope: 'main' }, { defaultSessionId: id });
      if (!response.ok) throw new Error(`Reopening ${id} refused: ${response.errorCode}`);
      return SessionTranscriptGetSemanticSuccessSchema.parse(response.result).items;
    }));
    const request = 'Ask a Session to write the guest offer report.';
    checkpoint = 'complete a guest control turn through ordinary Send';
    await requester.withPersonActionClient(async (_execute, compose) => {
      expect(await compose(sessionId, 'What is two plus two?')).toMatchObject({ type: 'success' });
    });
    await withTranscript(sessionId, read => waitFor(
      async () => (await read()).some(item => item.role === 'assistant' && item.text === 'Four.'),
      { context: 'the guest’s ordinary control turn completes', timeoutMs: nativeTurnWaitMs },
    ));

    checkpoint = 'refuse the outsider before starting any helper';
    await outsider.withPersonActionClient(async execute => {
      home.takeRequestObservations();
      expect(await execute('session.message.send', { sessionId, message: request, reply: 'none' }))
        .toMatchObject({ ok: true, result: { status: 'rejected', code: 'session_input_target_unavailable' } });
      expect(home.takeRequestObservations().filter(({ method, path }) => {
        const url = new URL(path, home.actionServerApiUrl);
        return url.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH
          || (method === 'POST' && ['/v1/sessions', '/v1/artifacts'].includes(url.pathname))
          || (method === 'GET' && url.pathname === '/v1/artifacts'
            && url.searchParams.get('kind') === 'work_board');
      })).toEqual([]);
    }, { confirmation: 'direct' });
    expect((await readFakeClaudeLogEvents(native.logPath)).filter(event => event.userText === request
      || event.type === 'session_mcp_action_result')).toEqual([]);

    checkpoint = 'choose Ask First for the requester’s Agent Session starts';
    expect(await requester.executeAsPerson('actions.policy.set', {
      actionId: 'session.spawn_new', audience: 'agent', mode: 'ask_first',
    })).toMatchObject({ ok: true });
    const depthSetting = { anchor: 'delegation.workDepthLimit' };
    const previousDepth = await requester.execute('settings.get', { ...depthSetting, includeVersion: true });
    if (!previousDepth.ok) throw new Error(`Could not read the guest's depth setting: ${previousDepth.errorCode}`);
    const previous = SettingsDeclarationActionOutputSchemasV1['settings.get'].parse(previousDepth.result);
    if (!('settingsVersion' in previous) || previous.settingsVersion === undefined) {
      throw new Error('The guest depth setting read did not return a settings version');
    }
    const depthWrite = await requester.executeReviewed('settings.set', {
      ...depthSetting, value: 1, expectedSettingsVersion: previous.settingsVersion,
    });
    if (!depthWrite.ok) throw new Error(`Could not write the guest's depth setting: ${depthWrite.errorCode}`);
    const written = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(depthWrite.result);
    expect(written).toMatchObject({ value: 1, settingsVersion: expect.any(Number) });
    console.info('Guest depth settings write', JSON.stringify({
      previousSettingsVersion: previous.settingsVersion,
      settingsVersion: 'settingsVersion' in written ? written.settingsVersion : undefined,
    }));

    checkpoint = 'send the guest request and observe the Agent’s Ask';
    await requester.withPersonActionClient(async (_execute, compose) => {
      expect(await compose(sessionId, request)).toMatchObject({ type: 'success' });
    });
    const start = () => readFakeClaudeLogEvents(native.logPath).then(events =>
      events.find(event => event.type === 'session_mcp_action_result' && event.requestId === 'guest-offer-start-session'));
    await waitFor(async () => (await start()) !== undefined,
      { context: 'the guest Agent requests a child Session', timeoutMs: nativeTurnWaitMs });
    const response = ActionExecuteResultSchema.parse((await start())?.result);
    if (!response.ok) throw new Error(`The guest’s Agent start refused: ${response.errorCode}`);
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(response.result);
    checkpoint = 'restart the installed Account’s daemon while the guest’s Ask is open';
    const beforeRestart = await requester.executeAsPerson('approval.request.get', { artifactId }, context);
    expect(beforeRestart).toMatchObject({ ok: true, result: { request: { status: 'open' } } });
    await machine.restart('graceful');
    checkpoint = 'approve the Session start and reopen its retained receipt after restart';
    const listSessionIds = async () => (await fetchSessionsV2(home.server.baseUrl, requester.auth.token))
      .sessions.map(session => session.id).sort();
    const beforeApproval = await listSessionIds();
    const approvedChild = await requester.withPersonActionClient(async execute => {
      const observed = await execute('approval.request.get', { artifactId }, context);
      if (!observed.ok) throw new Error(`The guest’s Ask could not be opened: ${observed.errorCode}`);
      const { request: approval } = ApprovalRequestGetResultV1Schema.parse(observed.result);
      expect(approval).toMatchObject({
        status: 'open', actionId: 'session.spawn_new', executionOriginV1: {
          accountId: requesterId, machineId: machine.target.machineId, sessionId,
          caller: { kind: 'session', sessionId }, callerPermissionMode: 'default',
        },
      });
      const decide = { artifactId, decision: 'approve' };
      const approved = await execute('approval.request.decide', decide, context);
      expect(approved).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      const receipt = await execute('approval.request.get', { artifactId }, context);
      if (!receipt.ok) throw new Error(`The guest’s receipt could not be reopened: ${receipt.errorCode}`);
      const { request: settled } = ApprovalRequestGetResultV1Schema.parse(receipt.result);
      const spawned = SessionSpawnNewActionResultV1Schema.parse(settled.execution?.result);
      expect(await execute('approval.request.decide', decide, context)).toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true, result: spawned } },
      });
      return {
        spawned,
        admittedDepth: 'executionOriginV1' in approval ? approval.executionOriginV1?.agentStartWorkDepth : undefined,
      };
    });
    const child = approvedChild.spawned;
    if (child.type !== 'success') throw new Error(`Session admission: ${JSON.stringify(child)}`);
    checkpoint = 'read the single approved child’s lead and depth from Home';
    expect(await listSessionIds()).toEqual([...beforeApproval, child.sessionId].sort());
    const childRow = await fetchSessionV2(home.server.baseUrl, requester.auth.token, child.sessionId);
    expect(approvedChild.admittedDepth, 'The Agent’s original admission granted depth 1').toBe(1);
    expect(childRow, 'Home persists the asking Session and the first admission’s depth')
      .toMatchObject({ manager: { sessionId }, workDepth: approvedChild.admittedDepth });
    checkpoint = 'change the permission of the guest’s own lead Session';
    const changed = await requester.executeAsPerson('session.permission_mode.set', {
      sessionId, permissionMode: 'safe-yolo', applyTiming: 'immediate',
    });
    if (!changed.ok) throw new Error(`The guest’s own lead Session permission change refused: ${changed.errorCode}`);
    expect(changed.result).toMatchObject({ ok: true });
    await withTranscript(child.sessionId, read => waitFor(async () => (await read()).some(item =>
      item.role === 'assistant' && item.text === 'GUEST_OFFER_SESSION_REPORT'),
    { context: 'the requester reopens the child Session’s answer', timeoutMs: nativeTurnWaitMs }));
    const delegateFromChild = async (requestId: string, permissionMode: 'safe-yolo' | 'default') => {
      const probe = { requestId, native: true, actionId: 'subagents.delegate.start', input: {
        backendTargetKeys: ['agent:claude'], instructions: 'Draft a second review.', permissionMode,
      } };
      await requester.withPersonActionClient(async (_execute, compose) => {
        expect(await compose(child.sessionId, `SESSION_MCP_ACTION_JSON:${JSON.stringify(probe)}`))
          .toMatchObject({ type: 'success' });
      });
      const outcome = async () => (await readFakeClaudeLogEvents(native.logPath))
        .find(event => event.type === 'session_mcp_action_result' && event.requestId === requestId)?.result;
      await waitFor(async () => (await outcome()) !== undefined,
        { context: 'the guest’s child receives the delegation outcome', timeoutMs: nativeTurnWaitMs });
      return outcome();
    };
    checkpoint = 'preserve the approved child’s permission after the lead changes';
    expect(await delegateFromChild('guest-permission-ceiling', 'safe-yolo'))
      .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    checkpoint = 'refuse a further helper at the requester’s configured depth limit';
    console.info('Guest child Session depth', JSON.stringify({
      sessionId: child.sessionId, admittedDepth: approvedChild.admittedDepth ?? null,
      storedDepth: childRow.workDepth ?? null, origin: childRow.origin ?? null, manager: childRow.manager ?? null,
    }));
    const readDepthOutcome = async (requestId: string) => {
      const outcome = ActionExecuteResultSchema.parse(await delegateFromChild(requestId, 'default'));
      console.info('Guest depth delegation', JSON.stringify(outcome.ok
        ? { requestId, ok: true }
        : { requestId, ok: false, errorCode: outcome.errorCode }));
      return outcome;
    };
    expect(await readDepthOutcome('guest-depth-limit')).toMatchObject({ ok: false, errorCode: 'work_depth_exceeded' });
    checkpoint = 'read the approved child’s report at the asking Session';
    await waitFor(async () => {
      const events = await readFakeClaudeLogEvents(native.logPath);
      const report = events.find(event => event.requestId === 'guest-offer-post-session-report');
      const received = events.find(event => event.type === 'sdk_stdin' && event.invocationId !== report?.invocationId
        && typeof event.userText === 'string' && event.userText.includes('GUEST_OFFER_SESSION_REPORT')
        && event.userText.includes(child.sessionId));
      if (!report) return false;
      expect(ActionExecuteResultSchema.parse(report.result)).toMatchObject({ ok: true });
      return received !== undefined;
    }, { context: 'the approved child posts its report and the asking Agent receives it', timeoutMs: nativeTurnWaitMs });
    console.info('Approved plain guest birth verified', JSON.stringify({
      admittedDepth: approvedChild.admittedDepth, workDepth: childRow.workDepth,
      managerMatchesLead: childRow.manager?.sessionId === sessionId,
      repeatApprovalReturnedSameChild: true, depthLimitRefused: true, childReportReceived: true,
    }));
    await withTranscript(sessionId, read => waitFor(
      async () => (await read()).some(item => item.role === 'assistant' && item.text === 'The guest offer report is ready.'),
      { context: 'the asking Session answers after receiving the child’s report', timeoutMs: nativeTurnWaitMs },
    ));
  } finally {
    restoreConfirmation();
    restoreFirstUse();
    await home.stop();
  }
});

it('returns a Workflow failure through the Run that started it and reopens the Session answer', { timeout: journeyTimeoutMs }, async () => {
  let checkpoint = 'start the Home and computer';
  onTestFailed(() => { console.info(`Nested return checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('work-loop-nested-return');
  const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: features,
  });
  let traceNestedReturn: (() => Promise<void>) | undefined;
  try {
    const account = await home.createAccount('nested-return');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'organise-nested-return',
    });
    const machine = await home.enrollDaemon(account, { env: { ...features, HAPPIER_CLAUDE_PATH: native.executablePath } });
    const { sessionId } = await home.assertKnownGoodSessionControl(account, machine, {
      surface: 'person', permissionMode: 'default',
    });
    const context = { defaultSessionId: sessionId };
    const request = 'Check whether the offer can be published.';
    checkpoint = 'send the request and let the two Agents start their own work';
    await account.withPersonActionClient(async (_execute, compose) => {
      expect(await compose(sessionId, request)).toMatchObject({ type: 'success' });
    });
    const log = () => readFakeClaudeLogEvents(native.logPath);
    const readStart = async (requestId: string) => {
      const start = () => log().then(events => events.find(event =>
        event.type === 'session_mcp_action_result' && event.requestId === requestId));
      await waitFor(async () => (await start()) !== undefined,
        { context: `${requestId} is attempted`, timeoutMs: nativeTurnWaitMs });
      const event = (await start())!;
      const result = ActionExecuteResultSchema.parse(event.result);
      if (!result.ok) throw new Error(`${requestId} refused: ${JSON.stringify(result)}`);
      return { result, invocationId: event.invocationId };
    };
    const delegation = await readStart('nested-return-run');
    const completion = prepareActionCompletionV1(getActionSpec('subagents.delegate.start').completion, delegation.result);
    if (completion.kind !== 'awaiting' || completion.state.awaitedRuns?.length !== 1) {
      throw new Error(`Expected an admitted Run: ${JSON.stringify(completion)}`);
    }
    const runId = completion.state.awaitedRuns[0]!.runId;
    const workflowStart = await readStart('nested-return-workflow');
    expect(workflowStart.invocationId).not.toBe(delegation.invocationId);
    const { artifactId, actionId } = ActionApprovalRequestCreatedResultSchema.parse(workflowStart.result.result);
    expect(actionId).toBe('workflow.run.start');

    checkpoint = 'observe that the waiting helper Run retains its continuation';
    await account.withPersonActionClient(async execute => {
      const settled = await execute('execution.run.wait', {
        sessionId, runId, condition: 'terminal', timeoutSeconds: 60,
      }, context);
      expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true });
      const observed = await execute('execution.run.get', { sessionId, runId }, context);
      expect(observed, JSON.stringify(observed)).toMatchObject({
        ok: true, result: { run: { runId, status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } } },
      });
    });

    checkpoint = 'approve the Workflow that the helper Run asked to start';
    const workflowId = await account.withPersonActionClient(async execute => {
      const observed = await execute('approval.request.get', { artifactId }, context);
      if (!observed.ok) throw new Error(`The Run’s Ask could not be opened: ${observed.errorCode}`);
      expect(ApprovalRequestGetResultV1Schema.parse(observed.result).request).toMatchObject({
        status: 'open', actionId: 'workflow.run.start', executionOriginV1: {
          surface: 'agent', sessionId, runId, caller: { kind: 'session', sessionId },
        },
      });
      const decision = await execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
      expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      const receipt = await execute('approval.request.get', { artifactId }, context);
      if (!receipt.ok) throw new Error(`The Run’s approval could not be reopened: ${receipt.errorCode}`);
      const { request: settled } = ApprovalRequestGetResultV1Schema.parse(receipt.result);
      return WorkflowRunStartResultV1Schema.parse(settled.execution?.result).run.id;
    });

    checkpoint = 'observe the approved Workflow reaching terminal failure';
    await account.withPersonActionClient(async execute => {
      const workflow = await execute('workflow.run.wait', {
        runId: workflowId, conditions: ['terminal'], timeoutSeconds: 180,
      }, context);
      expect(workflow, JSON.stringify(workflow)).toMatchObject({
        ok: true, result: { observation: 'terminal', run: { id: workflowId, state: 'failed', errorCode: 'command_failed' } },
      });
    });
    checkpoint = 'observe the helper Run receiving its exact Workflow failure';
    const isFailurePrompt = (text: string) => text.includes(`worker_id=${JSON.stringify(workflowId)}`)
      && text.includes('owner_state="failed"');
    traceNestedReturn = async () => {
      const events = await log();
      const helperInvocations = new Set([workflowStart.invocationId]);
      for (const event of events) {
        if (event.type === 'sdk_stdin' && event.invocationId !== delegation.invocationId
          && typeof event.userText === 'string' && isFailurePrompt(event.userText)) {
          helperInvocations.add(event.invocationId);
        }
      }
      for (const event of events) {
        if (!helperInvocations.has(event.invocationId) || typeof event.turn !== 'number') continue;
        const identity = { invocationId: event.invocationId, turn: event.turn };
        if (event.type === 'sdk_stdin' && typeof event.userText === 'string') {
          const afterContext = event.userText.split('</happier_session_run>')[1]?.trimStart().slice(0, 300);
          console.info('Nested return helper turn', JSON.stringify({ ...identity, input: event.userText.slice(0, 200),
            submittedPrompt: event.submittedPromptPreview, updateFields: event.submittedUpdateFields, afterContext }));
        } else if (event.messageType === 'assistant' || event.messageType === 'result') {
          console.info('Nested return helper turn', JSON.stringify({ ...identity,
            answer: event.assistantText, result: event.resultText, subtype: event.messageSubtype }));
        }
      }
    };
    try {
      await waitFor(async () => (await log()).some(event => event.type === 'sdk_stdin'
        && event.invocationId !== delegation.invocationId && typeof event.userText === 'string'
        && isFailurePrompt(event.userText)),
      { context: 'the helper Run gets its Workflow failure', timeoutMs: nativeTurnWaitMs });
    } catch (error) {
      const turns = (await log()).filter(event => event.type === 'sdk_stdin').map(event => {
        const input = typeof event.userText === 'string' ? event.userText : '';
        return {
          invocationId: event.invocationId,
          lead: event.invocationId === delegation.invocationId,
          originalHelper: event.invocationId === workflowStart.invocationId,
          exactWorkflow: input.includes(workflowId),
          failurePrompt: isFailurePrompt(input),
          updates: input.split(/\r?\n/u).filter(line => /^(worker_kind|worker_id|owner_state|meant_for)=/u.test(line)),
        };
      });
      console.info('Nested return turns', JSON.stringify(turns));
      await account.withPersonActionClient(async execute => {
        const response = await execute('execution.run.get', { sessionId, runId, includeStructured: true }, context);
        const run = response.ok ? ExecutionRunGetResponseSchema.parse(response.result).run : undefined;
        console.info('Nested return Run', JSON.stringify(run
          ? { status: run.status, lifecycle: run.lifecycle, error: run.error }
          : { errorCode: response.ok ? undefined : response.errorCode }));
      }).catch(diagnosticError => { console.info('Nested return Run read failed', diagnosticError); });
      throw error;
    }

    checkpoint = 'observe the reply retained by the exact starting Run';
    const failureReport = 'NESTED_RETURN_WORKFLOW_FAILURE';
    await account.withPersonActionClient(async execute => {
      let observed: unknown;
      try {
        await waitFor(async () => {
          const response = await execute('execution.run.get', { sessionId, runId, includeStructured: true }, context);
          if (!response.ok) throw new Error(`The helper Run could not be opened: ${response.errorCode}`);
          const { run, structuredMeta } = ExecutionRunGetResponseSchema.parse(response.result);
          const report = DelegateOutputV1Schema.safeParse(structuredMeta?.payload).data;
          observed = { status: run.status, lifecycle: run.lifecycle, error: run.error, summary: report?.summary ?? run.summary };
          return run.status === 'succeeded' && report?.summary === failureReport;
        }, { context: 'the exact starting Run retains its Workflow failure report', timeoutMs: nativeTurnWaitMs });
      } catch (error) {
        console.info('Nested return settled Run', JSON.stringify(observed));
        throw error;
      }
    });
    checkpoint = 'observe the original Session receiving the exact Run’s report';
    const leadReports = async () => (await log()).filter(event => event.type === 'sdk_stdin'
      && event.invocationId === delegation.invocationId && typeof event.userText === 'string'
      && event.userText.includes(failureReport) && event.userText.includes(`worker_id=${JSON.stringify(runId)}`));
    try {
      await waitFor(async () => (await leadReports()).length > 0,
        { context: 'the original Session receives the exact Run report', timeoutMs: nativeTurnWaitMs });
    } catch (error) {
      const turns = (await log()).filter(event => event.type === 'sdk_stdin').map(event => {
        const input = typeof event.userText === 'string' ? event.userText : '';
        return {
          lead: event.invocationId === delegation.invocationId, exactRun: input.includes(runId),
          failureReport: input.includes(failureReport),
          returnedAnswer: input.includes('<happier_returned_answer v="1">'),
          updates: input.split(/\r?\n/u).filter(line => /^(worker_kind|worker_id|owner_state)=/u.test(line)),
        };
      });
      console.info('Nested return report delivery', JSON.stringify(turns));
      throw error;
    }

    checkpoint = 'reopen the Session answer after its Run reports';
    const answer = 'The offer cannot be published because the workflow failed.';
    await account.withPersonActionClient(async execute => {
      const transcript = async () => {
        const response = await execute('session.transcript.get', { sessionId, scope: 'main' }, context);
        if (!response.ok) throw new Error(`Reopening the return refused: ${response.errorCode}`);
        return SessionTranscriptGetSemanticSuccessSchema.parse(response.result).items;
      };
      await waitFor(async () => (await transcript()).some(item => item.role === 'assistant' && item.text === answer),
        { context: 'the starting Session answers after the Run report', timeoutMs: nativeTurnWaitMs });
      const reopened = await transcript();
      expect(reopened.filter(item => item.role === 'assistant' && item.text === answer)).toHaveLength(1);
      expect(reopened.some(item => item.role === 'user' && item.text === request)).toBe(true);
    });
    expect(await leadReports()).toHaveLength(1);
  } finally {
    await traceNestedReturn?.().catch(error => { console.info('Nested return helper trace could not be read', error); });
    await home.stop();
  }
});

it('organises two helpers from ordinary Send and takes each saved Task before provider input with Always', {
  timeout: journeyTimeoutMs + 2 * quietIntervalMs,
}, async () => {
  let checkpoint = 'start the disposable SQLite Home';
  onTestFailed(() => { console.info(`Ordinary Send checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('work-loop-ordinary-send');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', advertiseRequestObservationEndpoint: true,
    personActionClient: { connectUiPersonActionClient, connectUiSignedInActionClient },
    requestObservation: {
      captureRequestBody: request => request.method === 'POST'
        && (request.path === '/v1/kv' || request.path === '/v1/tasks/batch'),
    },
  });
  try {
    const requestProxy = home.requestProxy;
    if (!requestProxy) throw new Error('Home requests were not observed');
    const countAppSettingsReads = () => requestProxy.count(request => {
      if (request.method !== 'GET' || request.path !== '/v2/account/settings') return false;
      // Daemon bootstrap and Session Host skill preparation can overlap the App's Send.
      const origin = readRequestOrigin(request.headers[REQUEST_ORIGIN_HEADER]);
      return origin?.process !== 'daemon' && origin?.process !== 'session-host';
    });
    checkpoint = 'pair the Account and its Daemon';
    const account = await home.createAccount('ordinary-send-lead');
    const releaseQuestions = join(testDir, 'release-offer-workers');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'organise-offer',
      runtimeContinuityReleaseFile: releaseQuestions,
    });
    const machine = await home.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const executeAction = async (execute: Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0],
      id: ActionId, input: unknown, sessionId?: string) => {
      const response = await execute(id, input, sessionId ? { defaultSessionId: sessionId } : undefined);
      if (!response.ok) throw new Error(`${id} failed: ${response.errorCode}`);
      return response.result;
    };
    checkpoint = 'open a shared Project folder and start its roleless lead Session';
    const accountId = readAccountIdFromToken(account.credentials.token);
    if (!accountId) throw new Error('The offer lead Account has no identity');
    expect((await home.claimHomeOwner(account)).result.status).toBe('claimed');
    const cloneUrl = 'https://github.com/example/campaign-offer.git';
    const repository = {
      provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'example/campaign-offer', cloneUrl }, protocol: 'https',
    };
    const source = await account.withPersonActionClient(async execute => {
      for (const actionId of [INTERNAL_TASK_CREATE_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1]) {
        const policy = await executeAction(execute, 'actions.policy.set', { actionId, audience: 'agent', mode: 'allowed' });
        expect(policy).toMatchObject({ actionId, mode: 'allowed' });
      }
      const { id: teamId } = TeamCreationResultV1Schema.parse(await executeAction(execute, TEAM_CREATE_ACTION_ID_V1, {
        v: 1, name: 'Campaign shop', requestKey: randomUUID(), initialOwnerAccountId: accountId,
      }));
      const project = ProjectSourcesReadOutputV1Schema.parse(await executeAction(execute, 'projects.sources.create', {
        serverId: home.serverId, name: 'Campaign offer', requestKey: randomUUID(), owner: { kind: 'team', teamId }, repository,
      }));
      if (!project.ok) throw new Error(`The shared Project could not be created: ${project.error}`);
      return project.source;
    });
    execGit(machine.workspaceDir, ['init', '--quiet']);
    execGit(machine.workspaceDir, ['remote', 'add', 'origin', cloneUrl]);
    const openedProject = await account.executeReviewed('projects.open', {
      ...machine.target,
      source: { kind: 'source', id: source.id, revision: source.revision, selector: repository, checkoutPath: machine.workspaceDir },
      materialization: { kind: 'attach' },
    }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
      presentUserConfirmation: { actionId: 'projects.open' } }, account.executeAsPerson);
    if (!openedProject.ok) throw new Error(`The shared Project folder could not be opened: ${openedProject.errorCode}`);
    const opened = OpenProjectResultV1Schema.parse(openedProject.result);
    if (opened.kind !== 'opened') throw new Error(`Project open: ${JSON.stringify(opened)}`);
    const { source: linkedSource, projectKey } = opened.facts ?? {};
    if (!linkedSource || !projectKey) throw new Error('Project Open did not return the accepted source and Project key');
    expect(linkedSource).toMatchObject({ sourceId: source.id });
    const { serverId } = opened.workspace;
    const projectContext = {
      sourceRef: { serverId, sourceId: linkedSource.sourceId },
      projectRef: { serverId, projectKey },
    };
    const sessionId = await account.withPersonActionClient(async execute => {
      const started = await execute('session.spawn_new', {
        executionTarget: machine.target,
        directory: { kind: 'path', path: opened.directory },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        projectContext, permissionMode: 'default', approvalProfileId: null, terminal: { mode: 'plain' },
      });
      const joined = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, started);
      if (!joined.ok) throw new Error(`The roleless lead could not start: ${joined.errorCode}`);
      const result = SessionSpawnNewActionResultV1Schema.parse(joined.result);
      if (result.type !== 'success') throw new Error(`Lead Session start: ${result.type}`);
      return result.sessionId;
    });
    const metadata = await account.readSessionMetadata(sessionId);
    expect(metadata.machineId).toBe(machine.target.machineId);
    expect(readSessionRoleIdV1(metadata)).toBeNull();
    const offerEvidence = 'Evidence returned from the attached Organise sale-page helper';
    await writeFile(join(machine.workspaceDir, 'offer-evidence.md'), offerEvidence);
    const context = { defaultSessionId: sessionId };
    const readLog = () => readFakeClaudeLogEvents(native.logPath);
    const transcript = (execute: Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0]) =>
      async () => {
        const response = await execute('session.transcript.get', { sessionId, scope: 'main' }, context);
        if (!response.ok) throw new Error(`Reopening the conversation failed: ${response.errorCode}`);
        return SessionTranscriptGetSemanticSuccessSchema.parse(response.result).items;
      };
    let sourceRevision = source.revision;
    let defaultsRevision: number | 'absent' = 'absent';
    for (const season of ['spring', 'autumn']) {
      const answer = await account.withPersonActionClient(async (execute, compose) => {
        const messages = transcript(execute);
        const act = async (id: ActionId, input: unknown) => {
          const response = await execute(id, input, context);
          if (!response.ok) throw new Error(`${id} failed: ${response.errorCode}`);
          return response.result;
        };
        const listRuns = async () => ExecutionRunListResponseSchema.parse(await act('execution.run.list', { sessionId })).runs;
        const send = async (message: string) => {
          expect(await compose(sessionId, message)).toMatchObject({ type: 'success' });
        };
        const waitForAnswer = async (text: string) => {
          await waitFor(async () => (await messages()).some(item => item.role === 'assistant' && item.text === text),
            { context: text, timeoutMs: nativeTurnWaitMs });
        };

        if (season === 'spring') {
          checkpoint = 'send a short request and verify it starts no work';
          const control = 'What is two plus two?';
          await send(control);
          await waitForAnswer('Four.');
          expect(await listRuns()).toEqual([]);
          const controlTurn = (await readLog()).find(event =>
            event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(control));
          expect(controlTurn?.invocationId).toEqual(expect.any(String));
          expect((await readLog()).filter(event =>
            event.invocationId === controlTurn?.invocationId && event.type === 'session_mcp_action_result')).toEqual([]);
        }

        checkpoint = `send the ${season} offer request`;
        const previousRunIds = new Set((await listRuns()).map(run => run.runId));
        const currentRuns = async () => (await listRuns()).filter(run => !previousRunIds.has(run.runId));
        const request = `Prepare the ${season} offer. Check the sale page and recommend pictures for the campaign.`;
        const saveAsTasks = season === 'spring' ? 'always' : 'when_it_helps';
        const written = ProjectSourcesUpdateOutputV1Schema.parse(await act(PROJECT_SOURCE_UPDATE_ACTION_ID_V1, {
          serverId, sourceId: linkedSource.sourceId, expectedRevision: sourceRevision, patch: {
            sessionDefaults: { expectedRevision: defaultsRevision, defaults: { settings: { coordinationSaveAsTasks: saveAsTasks } } },
          },
        }));
        if (!written.ok || !written.sessionDefaults) throw new Error('Project Task choice was not saved');
        sourceRevision = written.source.revision;
        defaultsRevision = written.sessionDefaults.revision;
        const observed = ProjectSessionDefaultsGetOutputV1Schema.parse(await act('projects.sessionDefaults.get', projectContext));
        expect(observed.context.projectDefaults?.settings?.coordinationSaveAsTasks).toBe(saveAsTasks);
        const appSettingsReadsBeforeSend = countAppSettingsReads();
        await send(request);
        expect(countAppSettingsReads()).toBe(appSettingsReadsBeforeSend);
        const progress = `The ${season} sale page report is in. The pictures are still in progress.`;
        const combined = `Combined ${season} answer: sale page verified; pictures ready for existing customers.`;
        await waitForAnswer(progress);
        const sent = SessionTranscriptGetSemanticSuccessSchema.parse(await act('session.transcript.get', {
          sessionId, scope: 'main', includeRaw: true,
        })).items.find(item => item.role === 'user' && item.text === request);
        expect(TranscriptRawRecordV1Schema.parse(sent?.raw).meta?.workStartPreferencesV1).toMatchObject({
          v: 1, saveAsTasks, saveAsTasksSource: 'project',
        });
        expect((await messages()).filter(item => item.role === 'assistant' && item.text === combined)).toEqual([]);
        const leadTurn = (await readLog()).find(event =>
          event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(request));
        expect(leadTurn?.invocationId).toEqual(expect.any(String));
        const leadEvents = async () => (await readLog()).filter(event => event.invocationId === leadTurn?.invocationId);
        const startResult = async (label: string) => {
          const action = async () => (await leadEvents()).find(event =>
            event.type === 'session_mcp_action_result' && event.requestId === label);
          await waitFor(async () => Boolean(await action()), { context: `${label} Action result`, timeoutMs: nativeTurnWaitMs });
          return ActionExecuteResultSchema.parse((await action())?.result);
        };

        if (season === 'autumn') {
          checkpoint = 'observe the refused start and retry only the pictures';
          await waitForAnswer('The autumn pictures could not start (target_unavailable). The sale page check continued.');
          expect(await currentRuns()).toMatchObject([{ status: 'succeeded' }]);
          expect(await startResult('autumn-pictures')).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          await send('Retry only the autumn pictures.');
        }

        checkpoint = `verify both ${season} helpers were admitted to the Session`;
        const pictures = await startResult(season === 'autumn' ? 'autumn-pictures-retry' : 'spring-pictures');
        if (!pictures.ok) throw new Error(`The ${season} pictures helper was refused: ${JSON.stringify(pictures)}`);
        const { runId } = ExecutionRunStartResponseSchema.parse(pictures.result);
        const attached = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId }));
        expect(attached.run.status).toBe('running');
        if (season === 'spring') {
          checkpoint = 'replay the pictures Action and verify the same Run and one Task for each helper';
          const replay = await startResult('spring-pictures-replay');
          expect(replay).toMatchObject({ ok: true, result: { runId } });
          expect(await currentRuns()).toHaveLength(2);
          checkpoint = 'match each Always Task claim with the actual helper before its first provider input';
          const page = await startResult('spring-sale-page');
          const completion = prepareActionCompletionV1(getActionSpec('subagents.delegate.start').completion, page);
          const pageRunId = completion.kind === 'awaiting' ? completion.state.awaitedRuns?.[0]?.runId : undefined;
          if (!pageRunId) throw new Error('The sale-page helper did not expose a Run');
          const inventory = InternalTaskListOutputSchema.parse(await act('tasks.internal.list', {}));
          if (inventory.status !== 'ok') throw new Error('Could not read the Task inventory');
          // The second helper's Task gives the first one company: both become parts of one job, the only row at the top.
          const jobs = inventory.todos.filter(row => row.parentId === undefined);
          expect(jobs).toEqual([expect.objectContaining({ group: true })]);
          const parts = inventory.todos.filter(row => row.parentId === jobs[0]!.id);
          expect(parts).toHaveLength(2);
          expect(inventory.todos).toHaveLength(3);
          const helperInputs = [
            { runId: pageRunId, prompt: 'Check the spring offer sale page.' },
            { runId, prompt: 'Recommend the spring offer pictures.' },
          ];
          for (const helper of helperInputs) {
            await waitForFakeClaudeUserText(native.logPath, text => text.includes(helper.prompt),
              { timeoutMs: nativeTurnWaitMs });
            const worker = (await readLog()).find(event => event.type === 'sdk_stdin'
              && event.invocationId !== leadTurn?.invocationId
              && typeof event.userText === 'string' && event.userText.includes(helper.prompt));
            const receivedAt = worker?.ts;
            if (typeof receivedAt !== 'number') throw new Error('The helper did not receive its provider input');
            const attempt = { sessionId, runId: helper.runId };
            // The sale-page report can arrive before the inventory read, after its active claim has been settled.
            const tasks = parts.filter(row => row.attemptBinding?.runId === helper.runId
              || row.lastReturned?.by.runId === helper.runId);
            expect(tasks, helper.prompt).toHaveLength(1);
            const task = tasks[0]!;
            if (helper.runId === pageRunId && task.state === 'ready_for_review') {
              expect(task.lastReturned?.by).toMatchObject(attempt);
            } else {
              expect(task).toMatchObject({ state: 'started', attemptBinding: attempt });
            }
            const writesBeforeProvider = requestProxy.entries().filter(entry => entry.statusCode !== null
              && entry.statusCode >= 200 && entry.statusCode < 300
              && entry.endedAtMs !== null && entry.endedAtMs <= receivedAt);
            const savedAt = writesBeforeProvider.findIndex(entry => {
              if (entry.method !== 'POST' || !entry.body?.complete) return false;
              if (entry.path === '/v1/kv') {
                const { mutations } = AccountKvMutationRequestSchema.parse(JSON.parse(entry.body.text));
                return mutations.some(row => row.key === `todo.${task.id}` && row.version === -1);
              }
              if (entry.path === '/v1/tasks/batch') {
                const { writes } = TaskPlanBatchRequestV1Schema.parse(JSON.parse(entry.body.text));
                return writes.some(row => row.taskId === task.id && row.expectedVersion === -1);
              }
              return false;
            });
            expect(savedAt).toBeGreaterThanOrEqual(0);
            const tookTask = writesBeforeProvider.slice(savedAt + 1).some(entry => {
              if (entry.method === 'PUT') return entry.path.startsWith('/v1/tasks/')
                && entry.path.endsWith(`/${encodeURIComponent(task.id)}`);
              if (entry.method !== 'POST' || entry.path !== '/v1/kv' || !entry.body?.complete) return false;
              const { mutations } = AccountKvMutationRequestSchema.parse(JSON.parse(entry.body.text));
              return mutations.some(row => row.key === `todo.${task.id}` && row.version >= 0);
            });
            expect(tookTask).toBe(true);
          }
        } else {
          expect(await currentRuns()).toHaveLength(2);
        }
        await writeFile(`${releaseQuestions}.${season}`, '');

        checkpoint = `observe both ${season} reports and the combined answer`;
        await waitForAnswer(combined);
        expect(await currentRuns()).toMatchObject([{ status: 'succeeded' }, { status: 'succeeded' }]);
        const incoming = (await leadEvents()).filter(event => event.type === 'sdk_stdin');
        for (const report of [`${season.toUpperCase()}_SALE_PAGE_REPORT`, `${season.toUpperCase()}_PICTURES_REPORT`]) {
          expect(incoming.filter(event => typeof event.userText === 'string' && event.userText.includes(report))).toHaveLength(1);
        }
        const finalMessages = (await messages()).filter(item => item.role === 'assistant' && item.text === combined);
        const [answer] = finalMessages;
        if (!answer || finalMessages.length !== 1) throw new Error(`Expected one combined ${season} answer`);
        expect((await leadEvents()).filter(event => event.type === 'session_mcp_action_result'
          && typeof event.requestId === 'string' && event.requestId.startsWith(`${season}-`))
          .map(event => event.requestId)).toEqual([
          `${season}-sale-page`, `${season}-pictures`, season === 'spring' ? 'spring-pictures-replay' : 'autumn-pictures-retry',
        ]);
        const result = await startResult(`${season}-sale-page`);
        if (!result.ok) throw new Error(`The sale-page helper was refused: ${result.errorCode}`);
        const salePageRun = (await currentRuns()).find(candidate => candidate.runId !== runId);
        if (!salePageRun) throw new Error('Missing attached sale-page Run');
        const salePage = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', {
          sessionId, runId: salePageRun.runId, includeStructured: true,
        }));
        const file = DelegateOutputV1Schema.parse(salePage.structuredMeta?.payload).workerReport?.deliverables?.[0];
        expect(file).toMatchObject({ kind: 'artifact', artifactId: expect.any(String),
          bodyVersion: expect.any(Number), sourcePath: 'offer-evidence.md' });
        if (file?.kind !== 'artifact' || file.bodyVersion === undefined) throw new Error('Missing returned Organise file');
        return { answer, address: { artifactId: file.artifactId, revision: { bodyVersion: file.bodyVersion } } };
      });
      const assertReopened = async () => account.withPersonActionClient(async execute => {
        const items = await transcript(execute)();
        expect(items.filter(item => item.role === 'assistant' && item.text === answer.answer.text)).toEqual([answer.answer]);
        expect(await execute('artifact.get', answer.address)).toMatchObject({ ok: true, result: { artifact: { body: offerEvidence } } });
      });
      checkpoint = `reopen the ${season} answer from a fresh signed-in client`;
      await assertReopened();
      if (season === 'spring') {
        checkpoint = 'restart the daemon and reopen the first answer before testing refusal';
        await machine.restart();
        await assertReopened();
      }
    }

    const winterRequest = 'Prepare the winter offer. Check the sale page and return the pictures recommendation as a file I can open again.';
    const returnedPath = 'winter-pictures.md';
    const original = 'Winter pictures\nCafé window and wool coat\n';
    const combinedWinter = 'Combined winter answer: sale page verified; pictures ready for existing customers.';
    const quietNotices = async (execute: Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0]) => {
      const { items } = SessionTranscriptGetSemanticSuccessSchema.parse(await executeAction(execute, 'session.transcript.get', {
        sessionId, scope: 'main', includeEvents: true, includeRaw: true,
      }, sessionId));
      return items.flatMap(item => {
        const row = TranscriptRawRecordV1Schema.safeParse(item.raw);
        if (!row.success || row.data.role !== 'agent') return [];
        const { content } = row.data;
        const event = content.type === 'event' ? content.data
          : content.type === 'acp' && content.data.type === 'event' ? content.data.data : undefined;
        if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'worker-update' || !('update' in event)) return [];
        const update = WorkerUpdateV1Schema.safeParse(event.update);
        if (!update.success || update.data.workerKind !== 'execution_run' || update.data.wake !== 'quiet') return [];
        return [{ id: item.id, ...update.data }];
      });
    };

    const leadUpdates = async (leadInvocationId: string, runId: string, wake: 'quiet' | 'finished') =>
      (await readLog()).flatMap(event => {
        if (event.invocationId !== leadInvocationId || event.type !== 'sdk_stdin' || typeof event.userText !== 'string') return [];
        return Array.from(event.userText.matchAll(/<worker_update>\r?\n([\s\S]*?)\r?\n<\/worker_update>/gu), ([, update]) => update)
          .filter(update => {
            const lines = update?.split(/\r?\n/u) ?? [];
            return lines.includes('worker_kind="execution_run"')
              && lines.includes(`worker_id=${JSON.stringify(runId)}`) && lines.includes(`wake=${JSON.stringify(wake)}`);
          });
      });

    checkpoint = 'set personal Never and a shared Project quiet interval before the winter Send';
    const winterRuns = await account.withPersonActionClient(async (execute, compose, openSession) => {
      const anchor = 'coordination.helperQuietReport';
      expect(await executeAction(execute, 'settings.set', { anchor, value: { afterMinutes: null } }))
        .toMatchObject({ value: { afterMinutes: null }, effective: { source: 'member' } });
      const projectSetting = { anchor, target: { kind: 'project', scope: 'shared',
        ...projectContext.sourceRef, ...projectContext.projectRef } };
      const interval = { afterMinutes: quietIntervalMinutes };
      expect(await executeAction(execute, 'settings.set', { ...projectSetting, value: interval }))
        .toMatchObject({ effective: { source: 'project', value: interval } });
      const runs = async () => ExecutionRunListResponseSchema.parse(
        await executeAction(execute, 'execution.run.list', { sessionId }, sessionId)).runs;
      const earlier = new Set((await runs()).map(row => row.runId));
      expect(await compose(sessionId, winterRequest)).toMatchObject({ type: 'success' });
      const winter = async () => (await runs()).filter(row => !earlier.has(row.runId));
      const startResult = async (label: string) => {
        const reply = async () => (await readLog()).find(event =>
          event.type === 'session_mcp_action_result' && event.requestId === `winter-${label}`);
        await waitFor(async () => Boolean(await reply()), { context: `${label} Action result`, timeoutMs: nativeTurnWaitMs });
        const event = await reply();
        const result = ActionExecuteResultSchema.parse(event?.result);
        if (!result.ok) throw new Error(`The winter ${label} start failed: ${result.errorCode}`);
        if (typeof event?.invocationId !== 'string') throw new Error('The winter start has no lead invocation');
        return { result, invocationId: event.invocationId };
      };
      const { result: pageStart, invocationId: leadInvocationId } = await startResult('sale-page');
      const completion = prepareActionCompletionV1(getActionSpec('subagents.delegate.start').completion, pageStart);
      const page = completion.kind === 'awaiting' ? completion.state.awaitedRuns?.[0]?.runId : undefined;
      if (!page) throw new Error('The winter Send did not admit its sale-page helper');
      expect((await winter()).find(row => row.runId === page))
        .toMatchObject({ status: 'running', launchOrigin: { kind: 'session', sessionId } });
      await waitForFakeClaudeUserText(native.logPath, text => text.includes('Check the winter offer sale page.'), {
        timeoutMs: nativeTurnWaitMs,
      });

      checkpoint = 'observe the Project quiet notice on the attached Run before either question';
      const opened = await openSession(sessionId);
      let quietId: string;
      try {
        await waitFor(async () => (await quietNotices(execute)).length >= 1, {
          context: 'the lead receives a quiet notice despite personal Never',
          intervalMs: 1_000, timeoutMs: quietIntervalMs + nativeTurnWaitMs, failFast: true,
        });
        const notices = await quietNotices(execute);
        expect(notices).toMatchObject([{ workerId: page, ownerState: 'running',
          transcriptPointer: { kind: 'execution_run', sessionId, runId: page } }]);
        const [notice] = notices;
        if (!notice) throw new Error('The lead has no quiet notice');
        expect(notice.quietV1?.elapsedMs).toBeGreaterThanOrEqual(quietIntervalMs);
        expect(notice.quietV1?.elapsedMs).toBeLessThan(2 * quietIntervalMs);
        await waitFor(async () => (await leadUpdates(leadInvocationId, page, 'quiet')).length > 0, {
          context: 'the quiet update reaches the lead provider before either helper asks', timeoutMs: nativeTurnWaitMs,
        });
        expect(await leadUpdates(leadInvocationId, page, 'quiet')).toHaveLength(1);
        expect(await opened.questions()).toEqual([]);
        quietId = notice.id;
      } finally {
        opened.close();
      }

      const { result: picturesStart, invocationId } = await startResult('pictures');
      expect(invocationId).toBe(leadInvocationId);
      const { runId: pictures } = ExecutionRunStartResponseSchema.parse(picturesStart.result);
      expect(pictures).not.toBe(page);
      expect((await winter()).map(row => row.runId).sort()).toEqual([page, pictures].sort());
      expect((await winter()).find(row => row.runId === pictures))
        .toMatchObject({ status: 'running', launchOrigin: { kind: 'session', sessionId } });
      await waitForFakeClaudeUserText(native.logPath, text => text.includes('Recommend the winter offer pictures.'), {
        timeoutMs: nativeTurnWaitMs,
      });
      await writeFile(releaseQuestions, '');
      return { page, pictures, quietId, leadInvocationId };
    });

    checkpoint = 'answer one of two waiting helpers from a second client, then replay the same answer';
    const winterResult = await account.withPersonActionClient(async (execute, _compose, openSession) => {
      const pendingRuns = async () => ExecutionRunListResponseSchema.parse(
        await executeAction(execute, 'execution.run.list', { sessionId }, sessionId)).runs;
      const workers = async () => {
        const rows = await pendingRuns();
        return { page: rows.find(row => row.runId === winterRuns.page), pictures: rows.find(row => row.runId === winterRuns.pictures) };
      };
      const opened = await openSession(sessionId);
      try {
        await waitFor(async () => {
          const { page } = await workers();
          const [question, ...others] = await opened.questions();
          return page?.attention?.kind === 'user_action_required'
            && Boolean(question && page.attention.requestIds.includes(question.id)) && others.length === 0;
        }, { context: 'the sale-page helper asks first', timeoutMs: nativeTurnWaitMs });
        await writeFile(`${releaseQuestions}.winter-pictures`, '');
        await waitFor(async () => {
          const { page, pictures } = await workers();
          return page?.attention?.kind === 'user_action_required' && pictures?.attention?.kind === 'user_action_required'
            && (await opened.questions()).length === 2;
        }, { context: 'each helper exposes an original pending question', timeoutMs: nativeTurnWaitMs });
        const { page: waitingPage, pictures: waitingPictures } = await workers();
        const questions = await opened.questions();
        const chosen = questions.find(row => waitingPage?.attention?.requestIds.includes(row.id));
        const other = questions.find(row => waitingPictures?.attention?.requestIds.includes(row.id));
        if (!chosen || !other || chosen.id === other.id) throw new Error('The App did not expose a distinct question for each helper');
        checkpoint = 'wait one Project interval with both questions open and keep exactly the one prior quiet notice';
        await sleep(quietIntervalMs);
        expect((await opened.questions()).map(question => question.id).sort()).toEqual([chosen.id, other.id].sort());
        expect((await quietNotices(execute)).map(notice => notice.id)).toEqual([winterRuns.quietId]);
        checkpoint = 'answer one question and replay the same answer while the other waits';
        const answerInput = (question: typeof chosen, label: string) => {
          const { questions: [prompt] } = buildAgentRequestSemanticSummary({
            kind: 'user_action', toolName: question.tool, toolInput: question.arguments,
          });
          const choice = prompt?.choices.find(choice => choice.label === label);
          if (!prompt || !choice) throw new Error(`The original Run question did not offer ${label}`);
          return { sessionId, requestId: question.id, requestCreatedAt: question.createdAt,
            ...(question.turnId ? { turnId: question.turnId } : {}), answers: [{ question: prompt.answerKey, values: [choice.value] }] };
        };
        const answer = answerInput(chosen, 'Direct');
        expect(await execute('session.user_action.answer', answer, context)).toMatchObject({ ok: true, result: { ok: true } });
        const answersReceived = async () => (await readLog())
          .filter(event => event.type === 'work_loop_question_answer' && event.winterWorker)
          .map(({ winterWorker, accepted }) => ({ winterWorker, accepted }));
        const pageAnswer = { winterWorker: 'sale-page', accepted: true };
        await waitFor(async () => (await workers()).page?.status === 'succeeded' && (await answersReceived()).length >= 1,
          { context: 'only the answered sale-page helper completes', timeoutMs: nativeTurnWaitMs });
        const messages = transcript(execute);
        const progress = 'The winter sale page report is in. The pictures are still in progress.';
        await waitFor(async () => (await messages()).some(item => item.role === 'assistant' && item.text === progress),
          { context: progress, timeoutMs: nativeTurnWaitMs });
        const assertOnlyPageContinued = async () => {
          expect(await answersReceived()).toEqual([pageAnswer]);
          expect((await workers()).pictures?.attention?.requestIds).toEqual([other.id]);
          expect((await opened.questions()).map(({ id, createdAt }) => ({ id, createdAt })))
            .toEqual([{ id: other.id, createdAt: other.createdAt }]);
          expect((await messages()).filter(item => item.role === 'assistant' && item.text === combinedWinter)).toEqual([]);
        };
        await waitFor(async () => (await opened.questions()).length === 1,
          { context: 'the App removes only the answered occurrence', timeoutMs: nativeTurnWaitMs });
        await assertOnlyPageContinued();
        expect(await execute('session.user_action.answer', answer, context))
          .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
        await assertOnlyPageContinued();
        expect(await execute('session.user_action.answer', answerInput(other, 'Scenic'), context))
          .toMatchObject({ ok: true, result: { ok: true } });

        await waitFor(async () => (await messages()).some(item => item.role === 'assistant' && item.text === combinedWinter),
          { context: 'one combined answer after both reports', timeoutMs: nativeTurnWaitMs });
        const combined = (await messages()).filter(item => item.role === 'assistant' && item.text === combinedWinter);
        const [answerItem] = combined;
        if (!answerItem || combined.length !== 1) throw new Error('Expected one combined winter answer');
        const { page: pageRun, pictures: picturesRun } = await workers();
        expect([pageRun?.status, picturesRun?.status]).toEqual(['succeeded', 'succeeded']);
        const { leadInvocationId, page, pictures } = winterRuns;
        expect(await leadUpdates(leadInvocationId, page, 'finished')).toEqual([expect.stringContaining('WINTER_SALE_PAGE_REPORT')]);
        checkpoint = 'keep the file in the finishing report of the same attached Run that asked';
        const finished = ExecutionRunGetResponseSchema.parse(await executeAction(execute, 'execution.run.get', {
          sessionId, runId: pictures, includeStructured: true,
        }));
        const report = DelegateOutputV1Schema.parse(finished.structuredMeta?.payload);
        const [file] = report.workerReport?.deliverables ?? [];
        if (file?.kind !== 'artifact' || file.bodyVersion === undefined) {
          throw new Error(`The pictures Run did not return a kept file: ${JSON.stringify(file)}`);
        }
        expect(file).toMatchObject({ title: 'Winter offer pictures', sourcePath: returnedPath });
        const picturesUpdates = await leadUpdates(leadInvocationId, pictures, 'finished');
        expect(picturesUpdates).toEqual([expect.stringContaining('WINTER_PICTURES_REPORT')]);
        const [picturesUpdate] = picturesUpdates;
        expect(picturesUpdate).toContain(file.artifactId);
        expect(await leadUpdates(leadInvocationId, page, 'quiet')).toHaveLength(1);
        expect(await leadUpdates(leadInvocationId, pictures, 'quiet')).toEqual([]);
        expect(await answersReceived()).toEqual([pageAnswer, { winterWorker: 'pictures', accepted: true }]);
        expect((await quietNotices(execute)).map(notice => notice.id)).toEqual([winterRuns.quietId]);
        return { answer: answerItem, artifactId: file.artifactId, bodyVersion: file.bodyVersion };
      } finally {
        opened.close();
      }
    });

    const assertWinterTranscript = async (execute: Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0]) => {
      const answer = (await transcript(execute)()).filter(item => item.role === 'assistant' && item.text === combinedWinter);
      expect(answer).toEqual([winterResult.answer]);
      expect((await quietNotices(execute)).map(notice => notice.id)).toEqual([winterRuns.quietId]);
    };
    checkpoint = 'change the source file and stop the computer that ran the helpers';
    const sourcePath = join(machine.workspaceDir, returnedPath);
    expect(await readFile(sourcePath, 'utf8')).toBe(original);
    await writeFile(sourcePath, 'Replacement pictures\n');
    await machine.daemon.stop();

    const openKeptEdition = () => account.withPersonActionClient(async execute => {
      const { artifactId, bodyVersion } = winterResult;
      const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(
        await executeAction(execute, 'artifact.get', { artifactId, revision: { bodyVersion } }));
      expect(artifact).toMatchObject({ body: original, revision: { bodyVersion },
        provenance: { returned: { by: { kind: 'execution_run', id: winterRuns.pictures } } } });
      expect(readReturnedBodyVersionV1(readArtifactReturnedV1(artifact?.provenance)!)).toBe(bodyVersion);
      const inventory = ArtifactActionOutputSchemasV1['artifact.list'].parse(
        await executeAction(execute, 'artifact.list', { returned: { sessionIds: [sessionId] } }));
      expect(inventory.nextCursor).toBeUndefined();
      expect(inventory.items.filter(item => item.artifactId === artifactId)).toHaveLength(1);
      await assertWinterTranscript(execute);
    });
    checkpoint = 'open the kept edition with the computer off';
    await openKeptEdition();
    checkpoint = 'reopen the same kept edition with another fresh client';
    await openKeptEdition();
    checkpoint = 'restart the daemon and reopen the same winter reply';
    await machine.restart();
    await account.withPersonActionClient(assertWinterTranscript);
  } finally {
    await home.stop();
  }
});

async function assertIdleLeadWake(agentId: 'claude' | 'codex', accountMode: 'plain' | 'encrypted' = 'encrypted') {
  let checkpoint = 'start the disposable Postgres Home';
  onTestFailed(() => { console.info(`Work Loop fixture checkpoint: ${checkpoint}`); });
  const testDir = run.testDir(`work-loop-delegate-and-report-${agentId}-${accountMode}`);
  const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let alerts: Awaited<ReturnType<typeof startActivityWebhookCaptureServer>> | undefined;
  let failure: unknown;
  try {
    const home = await startProjectDaemonFixture({
      testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
      serverEnv: { DATABASE_URL: database.homeDatabaseUrl, SERVER_ROLE: 'api',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        ...(accountMode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
      },
    });
    fixture = home;
    const account = await home.createAccount('work-loop-lead', accountMode === 'plain' ? { encryptionMode: 'plain' } : {});
    const webhook = agentId === 'claude' ? await startActivityWebhookCaptureServer() : undefined;
    alerts = webhook;
    if (webhook) await saveActivityWebhook(account, webhook.url, false);
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [], logFullStdin: true, scenario: 'delegate-evidence-json' });
    const vendorLog = native.logPath;
    const codexLog = join(testDir, 'codex.jsonl');
    const codex = agentId === 'codex'
      ? await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath: codexLog })
      : undefined;
    const readCodexTurns = async (text: string) => (await readFakeCodexAppServerRequestLog(codexLog))
      .filter(event => event.method === 'turn/start' && JSON.stringify(event.params?.input ?? []).includes(text));
    checkpoint = 'enroll the daemon and create the lead Session';
    const machine = await home.enrollDaemon(account, {
      env: { HAPPIER_CLAUDE_PATH: native.executablePath, ...(codex ? {
        HAPPIER_CODEX_PATH: codex, HAPPIER_CODEX_APP_SERVER_BIN: codex, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
      } : {}) },
    });
    const cli = codex ? await account.actionsFromEnrolledCli(machine) : undefined;
    const createCodexLead = async () => {
      if (!cli) throw new Error('Missing enrolled CLI for the Codex lead');
      const spawn = await cli.execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        terminal: { mode: 'plain' }, connectedServices: { v: 2, bindingsByServiceId: {} },
      });
      if (!spawn.ok) throw new Error(`Codex Session spawn refused (${spawn.errorCode})`);
      const result = SessionSpawnNewActionResultV1Schema.parse(spawn.result);
      if (result.type !== 'success') throw new Error(`Codex Session spawn returned ${result.type}`);
      return result;
    };
    const { sessionId } = codex ? await createCodexLead() : await home.assertKnownGoodSessionControl(account, machine);
    const executeControl = async (id: ActionId, input: unknown) => {
      const response = await (cli?.execute ?? account.execute)(id, input, { defaultSessionId: sessionId });
      if (!response.ok) throw new Error(`${id} failed: ${response.errorCode}`);
      return response.result;
    };

    // Establish the Action → Postgres → daemon path before testing delegation.
    checkpoint = 'send and commit the ordinary control turn';
    const control = 'Work Loop control: respond to one ordinary turn.';
    const admission = SessionMessageSendResultV1Schema.parse(
      await executeControl('session.message.send', { sessionId, message: control, reply: 'none' }),
    );
    expect(admission).toMatchObject({ status: 'accepted' });
    let claudeInvocation: string | undefined;
    let codexThread: unknown;
    if (codex) {
      await waitFor(async () => (await readCodexTurns(control)).length === 1,
        { context: 'the Codex App Server starts the control turn', timeoutMs: nativeTurnWaitMs });
      codexThread = (await readCodexTurns(control))[0]?.params?.threadId;
      expect(typeof codexThread).toBe('string');
    } else {
      await waitForFakeClaudeUserText(vendorLog, text => text.includes(control), { timeoutMs: nativeTurnWaitMs });
      const event = (await readFakeClaudeLogEvents(vendorLog)).find(event =>
        event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(control));
      if (typeof event?.invocationId !== 'string') throw new Error('The control turn did not identify its provider process');
      claudeInvocation = event.invocationId;
    }
    await waitFor(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId))?.latestTurnStatus === 'completed',
      { context: 'ordinary Session turn is committed', timeoutMs: nativeTurnWaitMs });
    const controlTurnId = (await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId)).latestTurnId;
    checkpoint = 'observe the control Finished alert';
    if (webhook) expect((await webhook.nextPayload()).payload).toMatchObject({ topic: 'ready', navigation: { sessionId } });
    await executeControl('session.permission_mode.set', { sessionId, permissionMode: 'default', applyTiming: 'immediate' });

    const returnsFile = agentId === 'claude';
    const original = '# Returned Run edition';
    const workspacePath = join(machine.workspaceDir, 'return.md');
    if (returnsFile) await writeFile(workspacePath, original);
    let returnedFile: { artifactId: string; bodyVersion: number; runId: string } | undefined;

    checkpoint = 'connect the signed-in person Action client';
    await account.withPersonActionClient(async executePersonAction => {
      checkpoint = 'admit Delegate through the signed-in Action client';
      const instructions = 'Work Loop delegate: describe the file change and its check outcome.'
        + (returnsFile ? ' Return return.md.' : '');
      const actionId = 'subagents.delegate.start';
      const result = await executePersonAction(actionId, {
        sessionId, backendTargetKeys: ['agent:claude'], instructions, permissionMode: 'default', notifyParentOnCompletion: true,
        ...(agentId === 'codex' ? { childSelection: 'agentDefault' } : {}),
      }, { defaultSessionId: sessionId });
      const prepared = prepareActionCompletionV1(getActionSpec(actionId).completion, result);
      if (prepared.kind !== 'awaiting') {
        const code = 'errorCode' in prepared ? ` (${prepared.errorCode})` : '';
        throw new Error(`Delegate did not retain its Run: ${prepared.kind}${code}`);
      }
      expect(prepared.state.awaitedRuns).toHaveLength(1);
      const runId = prepared.state.awaitedRuns?.[0]?.runId;
      if (!runId) throw new Error('Missing admitted Run identity');
      checkpoint = 'observe the worker question before giving the answer';
      const readRun = async () => ExecutionRunGetResponseSchema.parse(
        await executeControl('execution.run.get', { sessionId, runId, includeStructured: true }),
      );
      await waitFor(async () => (await readRun()).run.attention?.kind === 'user_action_required',
        { context: 'the active delegate exposes its pending question', timeoutMs: nativeTurnWaitMs });
      const pending = (await readRun()).run;
      expect(pending.status).toBe('running');
      expect(pending.attention?.requestIds).toHaveLength(1);
      if (webhook) expect(webhook.pendingPayloadCount()).toBe(0);
      checkpoint = 'answer the question on the lead Session';
      const answer = {
        sessionId, requestId: pending.attention!.requestIds[0]!,
        answers: [{ question: 'path', answer: 'choice-1' }],
      };
      const answered = await executePersonAction('session.user_action.answer', answer, { defaultSessionId: sessionId });
      expect(answered).toMatchObject({ ok: true, result: { ok: true } });
      await waitFor(async () => (await readFakeClaudeLogEvents(vendorLog))
        .filter(event => event.type === 'work_loop_question_answer' && event.accepted === true).length === 1,
      { context: 'the answer reaches the worker once', timeoutMs: nativeTurnWaitMs });
      checkpoint = 'read the settled Delegate evidence';
      await waitFor(async () => {
        const response = await executePersonAction('execution.run.get', { sessionId, runId, includeStructured: true },
          { defaultSessionId: sessionId });
        if (!response.ok) throw new Error(`execution.run.get failed: ${response.errorCode}`);
        const observation = ExecutionRunGetResponseSchema.parse(response.result);
        if (observation.run.status === 'running') return false;
        expect(observation.run.status).toBe('succeeded');
        expect(observation.structuredMeta?.kind).toBe('delegate_output.v1');
        const report = DelegateOutputV1Schema.parse(observation.structuredMeta?.payload);
        expect(report.workerReport?.deliverables?.[0]).toMatchObject({
          kind: 'check_outcome', name: 'worker verification', outcome: 'passed',
        });
        if (returnsFile) {
          expect(report.workerReport?.deliverables).toHaveLength(2);
          const address = report.workerReport?.deliverables?.[1];
          expect(address, JSON.stringify(address)).toMatchObject({
            kind: 'artifact', artifactId: expect.any(String), bodyVersion: expect.any(Number), sourcePath: 'return.md',
          });
          if (address?.kind === 'artifact' && address.bodyVersion !== undefined) {
            returnedFile = { artifactId: address.artifactId, bodyVersion: address.bodyVersion, runId };
          }
        } else {
          expect(report.workerReport?.deliverables).toHaveLength(1);
        }
        return true;
      }, { context: 'the admitted delegate publishes its result', timeoutMs: nativeTurnWaitMs });
    });
    checkpoint = 'observe the lead wake and its committed turn';
    const summaryMarker = 'FAKE_DELEGATE_SUMMARY_';
    const readCodexLeadTurns = async (text: string) => (await readCodexTurns(text)).filter(event => event.params?.threadId === codexThread);
    if (codex) {
      await waitFor(async () => (await readCodexLeadTurns(summaryMarker)).length > 0,
        { context: 'the idle Codex thread starts a turn with the Delegate report', timeoutMs: nativeTurnWaitMs });
    } else {
      await waitForFakeClaudeUserText(vendorLog, text => text.includes(summaryMarker),
        { invocationId: claudeInvocation, timeoutMs: nativeTurnWaitMs });
    }
    await waitFor(async () => {
      const lead = await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId);
      return lead.latestTurnId !== controlTurnId && lead.latestTurnStatus === 'completed';
    }, { context: 'lead completes the worker report turn', timeoutMs: nativeTurnWaitMs });
    const wakes = codex ? await readCodexLeadTurns(summaryMarker) : (await readFakeClaudeLogEvents(vendorLog))
      .filter(event => event.type === 'sdk_stdin' && event.invocationId === claudeInvocation
        && typeof event.userText === 'string' && event.userText.includes(summaryMarker));
    expect(wakes).toHaveLength(1);
    if (returnedFile) expect(JSON.stringify(wakes[0])).toContain(returnedFile.artifactId);
    checkpoint = 'observe Finished delivery after the lead handles the result';
    if (webhook) expect((await webhook.nextPayload()).payload).toMatchObject({ topic: 'ready', navigation: { sessionId } });
    if (returnsFile) {
      checkpoint = 'open the returned edition with the source changed and its computer off';
      if (!returnedFile) throw new Error('The Delegate report did not retain its file');
      const { artifactId, bodyVersion, runId } = returnedFile;
      await writeFile(workspacePath, '# Later working copy');
      await machine.daemon.stop();
      await account.withPersonActionClient(async execute => {
        const response = await execute('artifact.get', { artifactId, revision: { bodyVersion } });
        expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
        const reopened = ArtifactActionOutputSchemasV1['artifact.get'].parse(response.ok ? response.result : undefined);
        expect(reopened.artifact?.revision.bodyVersion).toBe(bodyVersion);
        expect(reopened.artifact?.body).toBe(original);

        const listed = await execute('artifact.list', { returned: { sessionIds: [sessionId] } });
        expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true });
        const inventory = ArtifactActionOutputSchemasV1['artifact.list'].parse(listed.ok ? listed.result : undefined);
        expect(inventory.nextCursor).toBeUndefined();
        const returned = readArtifactReturnedV1(reopened.artifact?.provenance);
        expect(returned?.by).toMatchObject({ kind: 'execution_run', id: runId });
        expect(readReturnedBodyVersionV1(returned!)).toBe(bodyVersion);
        expect(inventory.items.filter(item => item.artifactId === artifactId)).toHaveLength(1);
      });
    }
    if (codex) {
      if (!cli) throw new Error('Missing enrolled CLI for the Codex lead');
      checkpoint = 'follow a second Session from the idle Codex lead';
      const { sessionId: sourceSessionId } = await home.assertKnownGoodSessionControl(account, machine);
      const follow = await cli.executeReviewed('follow.set', {
        receiver: { kind: 'session', sessionId },
        source: { kind: 'session', sessionId: sourceSessionId },
        policy: { preset: 'custom', events: { person_wrote: { delivery: 'interrupt' } } },
      }, { defaultSessionId: sessionId });
      if (!follow.ok) throw new Error(`Follow setup failed (${follow.errorCode}): ${follow.error ?? ''}`);
      SessionFollowActionOutputSchemasV1['follow.set'].parse(follow.result);
      checkpoint = 'send the Follow event and observe the Codex wake';
      const readFollowTurns = async () => (await readCodexLeadTurns('<session_follow>'))
        .filter(event => JSON.stringify(event.params?.input ?? []).includes(`source ${sourceSessionId}`));
      const priorFollowTurns = (await readFollowTurns()).length;
      const beforeFollow = await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId);
      expect(beforeFollow.latestTurnStatus).toBe('completed');
      const followText = 'Wake evidence from a person writing to the followed Session.';
      const sourceAdmission = SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
        sessionId: sourceSessionId, message: followText, reply: 'none',
      }));
      expect(sourceAdmission.status).toBe('accepted');
      await waitFor(async () => {
        const lead = await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId);
        return lead.latestTurnId !== beforeFollow.latestTurnId && lead.latestTurnStatus === 'completed';
      }, { context: 'the idle Codex lead commits the Follow turn', timeoutMs: nativeTurnWaitMs });
      expect(await readFollowTurns()).toHaveLength(priorFollowTurns + 1);
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors: unknown[] = [];
    if (fixture) {
      try { await fixture.stop(); } catch (error) { errors.push(error); }
    }
    try { await alerts?.stop(); } catch (error) { errors.push(error); }
    try { await database.stop(); } catch (error) { errors.push(error); }
    if (errors.length > 0) {
      throw new AggregateError(failure ? [failure, ...errors] : errors, 'Work Loop journey cleanup failed');
    }
  }
}

it.each(['plain', 'encrypted'] as const)('wakes an idle claude lead once and reopens its %s Delegate file', { timeout: journeyTimeoutMs },
  mode => assertIdleLeadWake('claude', mode));

it('wakes an idle codex lead once with its settled Delegate Run report', { timeout: journeyTimeoutMs },
  () => assertIdleLeadWake('codex'));

it('returns the exact parent reply after its Delegate Run settles', { timeout: journeyTimeoutMs }, async () => {
  let checkpoint = 'start the disposable SQLite Home';
  onTestFailed(() => { console.info(`Delegate reply fixture checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('work-loop-delegate-parent-reply');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
  });
  try {
    checkpoint = 'enroll the daemon and start the parent Session';
    const account = await home.createAccount('delegate-parent-reply');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: false, scenario: 'delegate-json',
    });
    const machine = await home.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const cli = await account.actionsFromEnrolledCli(machine);
    const { sessionId } = await home.assertKnownGoodSessionControl(account, machine, { permissionMode: 'default' });
    const context = { defaultSessionId: sessionId };

    checkpoint = 'admit Delegate from the Agent Session';
    const actionId = 'subagents.delegate.start';
    const requestId = randomUUID();
    const message = `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId, actionId, input: {
      backendTargetKeys: ['agent:claude'], instructions: 'Return a Delegate report.', permissionMode: 'read_only',
    } })}`;
    const sentToAgent = await cli.execute('session.message.send', { sessionId, reply: 'none', message }, context);
    expect(sentToAgent).toMatchObject({ ok: true, result: { status: 'accepted' } });
    let mcpResult: unknown;
    await waitFor(async () => {
      const event = (await readFakeClaudeLogEvents(native.logPath)).find(row =>
        row.type === 'session_mcp_action_result' && row.requestId === requestId);
      mcpResult = event?.result;
      return event !== undefined;
    }, { context: 'the parent Agent receives the Delegate response', timeoutMs: nativeTurnWaitMs });
    const admitted = ActionExecuteResultSchema.parse(mcpResult);
    if (!admitted.ok) throw new Error(`Delegate refused (${admitted.errorCode})`);
    const prepared = prepareActionCompletionV1(getActionSpec(actionId).completion, admitted);
    if (prepared.kind !== 'awaiting') {
      const code = 'errorCode' in prepared ? ` (${prepared.errorCode})` : '';
      throw new Error(`Delegate completion returned ${prepared.kind}${code}`);
    }
    const runId = prepared.state.awaitedRuns?.[0]?.runId;
    if (!runId) throw new Error('Delegate did not retain its Run');
    checkpoint = 'wait for the actual Delegate Run to settle';
    const waited = await cli.execute('execution.run.wait', {
      sessionId, runId, condition: 'terminal', timeoutSeconds: nativeTurnWaitMs / 1000,
    }, context);
    if (!waited.ok) throw new Error(`Delegate Wait refused (${waited.errorCode})`);
    expect(ExecutionRunWaitResultSchema.parse(waited.result)).toMatchObject({
      ok: true, status: 'succeeded', result: { run: { runId, status: 'succeeded' } },
    });

    checkpoint = 'join the parent Send with the committed result';
    const localId = randomUUID();
    const reply = await cli.execute('session.message.send', {
      sessionId, localId, reply: 'wait', message: 'Acknowledge the completed Delegate report.',
      timeoutSeconds: nativeTurnWaitMs / 1000,
    }, context);
    const stored = await cli.execute('session.input.result.get', { sessionId, localId }, context);
    expect(stored).toMatchObject({ ok: true, result: { ok: true, sessionId, localId,
      result: { kind: 'final_text', text: expect.any(String), messageRef: { session: { sessionId } } },
    } });
    expect(reply, 'Send must deliver the committed parent answer').toMatchObject({
      ok: true, result: { status: 'replied', localId, outcome: { kind: 'answer' } },
    });
    if (!reply.ok) throw new Error('Missing parent reply');
    const sent = SessionMessageSendResultV1Schema.parse(reply.result);
    if (sent.status !== 'replied' || sent.outcome.kind !== 'answer' || !('text' in sent.outcome) || !('messageRef' in sent.outcome)) {
      throw new Error('Missing inline parent answer');
    }
    expect(stored).toMatchObject({ result: { result: {
      text: sent.outcome.text,
      messageRef: { kind: 'session', session: { sessionId }, messageId: sent.outcome.messageRef.messageId },
    } } });
  } finally {
    await home.stop();
  }
});
