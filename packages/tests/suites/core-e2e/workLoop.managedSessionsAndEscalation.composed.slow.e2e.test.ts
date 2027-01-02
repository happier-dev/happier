import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';
import { ActionExecuteResultSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionManagerSetResultV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionNeedsYouRaiseOutputV1Schema } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { SessionPersonalEventEphemeralV1Schema } from '@happier-dev/protocol/updates';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startActivityWebhookCaptureServer, type CapturedActivityWebhookRequest } from '../../src/testkit/activityWebhookCapture';
import { saveActivityWebhook } from '../../src/testkit/activityWebhookSettings';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const nativeTurnWaitMs = 60_000;

it('routes Child questions and finishes to a live Parent with zero premature human push, and escalates both when Parent goes offline', async ({ onTestFailed }) => {
  let checkpoint = 'start the disposable Postgres Home';
  onTestFailed(() => { console.info(`Work Loop Parent<->Child fixture checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('work-loop-managed-sessions-escalation');
  const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let alerts: Awaited<ReturnType<typeof startActivityWebhookCaptureServer>> | undefined;
  let personSocket: SocketCollector | undefined;
  let failure: unknown;
  try {
    const home = await startProjectDaemonFixture({
      testDir,
      dbProvider: 'postgres',
      serverEnv: { DATABASE_URL: database.homeDatabaseUrl, SERVER_ROLE: 'api' },
      personActionSurface: 'coreAction',
    });
    fixture = home;
    const account = await home.createAccount('work-loop-parent-child');
    const webhook = alerts = await startActivityWebhookCaptureServer();
    await saveActivityWebhook(account, webhook.url, true);
    const personEvents = personSocket = createUserScopedSocketCollector(home.server.baseUrl, account.auth.token, {
      clientPurpose: 'sync',
      declareCurrentAccountStoredContentCompatibility: true,
    });
    personEvents.connect();
    await waitFor(() => personEvents.isConnected(), {
      context: 'signed-in person connects to Home updates', timeoutMs: nativeTurnWaitMs,
    });

    const native = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [],
      logFullStdin: true,
    });
    const vendorLog = native.logPath;

    checkpoint = 'enroll the daemon and start the Parent (Lead) Session';
    const machine = await home.enrollDaemon(account, {
      env: { HAPPIER_CLAUDE_PATH: native.executablePath },
    });
    const { sessionId: parentSessionId } = await home.assertKnownGoodSessionControl(account, machine, {
      permissionMode: 'default',
    });
    const executeSessionControl = await home.resolveSessionControlExecute(account, machine);

    const executeControl = async (id: ActionId, input: unknown, defaultSessionId = parentSessionId) => {
      const response = await executeSessionControl(id, input, {
        defaultSessionId,
        presentUserConfirmation: { actionId: id },
      });
      if (!response.ok) throw createActionExecuteFailureError(response);
      return response.result;
    };

    const waitForMcpActionResult = async (requestId: string, context: string) => {
      let outcome: unknown;
      await waitFor(async () => {
        const event = (await readFakeClaudeLogEvents(vendorLog)).find(
          row => row.type === 'session_mcp_action_result' && row.requestId === requestId,
        );
        if (!event) return false;
        outcome = event.result;
        return true;
      }, { context, timeoutMs: nativeTurnWaitMs });
      return ActionExecuteResultSchema.parse(outcome);
    };

    const drainQueuedWebhooks = async (): Promise<CapturedActivityWebhookRequest[]> => {
      const drained: CapturedActivityWebhookRequest[] = [];
      while (webhook.pendingPayloadCount() > 0) {
        drained.push(await webhook.nextPayload(1_000));
      }
      return drained;
    };

    // Establish Parent process identity and confirm the control turn + Finished alert.
    checkpoint = 'admit the Parent control message';
    const parentControl = 'Work Loop parent control: confirm lead session.';
    SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
      sessionId: parentSessionId, message: parentControl, reply: 'none',
    }));
    checkpoint = 'observe the Parent control message at the Claude vendor boundary';
    await waitForFakeClaudeUserText(vendorLog, text => text.includes(parentControl), { timeoutMs: nativeTurnWaitMs });
    const parentProcess = (await readFakeClaudeLogEvents(vendorLog)).find(event =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(parentControl))?.invocationId;
    if (typeof parentProcess !== 'string') throw new Error('Parent control turn did not identify its provider process');
    checkpoint = 'observe the completed Parent control Turn';
    await waitForApi(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId))?.latestTurnStatus === 'completed',
      { context: 'Parent control turn commits', timeoutMs: nativeTurnWaitMs });
    checkpoint = 'observe the Parent control Ready';
    expect((await webhook.nextPayload()).payload).toMatchObject({ topic: 'ready', navigation: { sessionId: parentSessionId } });

    // Spawn the separate Child (Worker) Session and assign it to the Parent Session.
    checkpoint = 'spawn Child (Worker) Session and assign Parent manager';
    const updatedAtMs = Date.now();
    const spawnedChild = SessionSpawnNewActionResultV1Schema.parse(await executeControl('session.spawn_new', {
      executionTarget: machine.target,
      directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'default',
      approvalProfileId: null,
      configuration: {
        mode: { value: null, updatedAtMs },
        model: { value: null, updatedAtMs, selectionSource: 'explicit' },
        permissionIntent: { value: 'default', updatedAtMs },
        options: {},
      },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      terminal: { mode: 'plain' },
    }));
    if (spawnedChild.type !== 'success') throw new Error(`Child Session spawn failed: ${JSON.stringify(spawnedChild)}`);
    const childSessionId = spawnedChild.sessionId;
    expect(childSessionId).not.toBe(parentSessionId);

    checkpoint = 'enable Parent answers for its workers through the Session role Action';
    expect(await executeControl('session.role.set', {
      sessionId: parentSessionId,
      answersWorkerQuestions: true,
    })).toMatchObject({ updated: true });

    const assigned = SessionManagerSetResultV1Schema.parse(await executeControl('session.manager.set', {
      sessionId: childSessionId,
      managerSessionId: parentSessionId,
      expectedManagerSessionId: null,
    }));
    expect(assigned).toMatchObject({ ok: true, sessionId: childSessionId, managerSessionId: parentSessionId });

    // =========================================================================
    // Scenario A: Child raises a question -> Parent receives & answers -> Child resumes
    // =========================================================================
    checkpoint = 'Scenario A: Child raises a question via session.needs_you.raise';
    const q1McpId = `child-raise-q1-${randomUUID()}`;
    const q1Prompt = 'Should the heading say Ready for review or Ready to review?';
    const q1Message = `SESSION_MCP_ACTION_JSON:${JSON.stringify({
      requestId: q1McpId,
      actionId: 'session.needs_you.raise',
      input: {
        sessionId: childSessionId,
        mode: 'wait',
        type: 'decision',
        lasting: false,
        questionKind: 'wording',
        title: 'Review heading',
        questions: [{ id: 'review-heading', type: 'text', prompt: q1Prompt }],
      },
    })}`;
    SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
      sessionId: childSessionId, message: q1Message, reply: 'none',
    }, childSessionId));

    const q1RaisedOutcome = await waitForMcpActionResult(q1McpId, 'Child session.needs_you.raise completes');
    expect(q1RaisedOutcome.ok, `Child question raise failed: ${JSON.stringify(q1RaisedOutcome)}`).toBe(true);
    if (!q1RaisedOutcome.ok) throw new Error(`Child question raise failed: ${q1RaisedOutcome.errorCode}`);
    const q1Raised = SessionNeedsYouRaiseOutputV1Schema.parse(q1RaisedOutcome.result);
    if ('withdrawn' in q1Raised) throw new Error('Expected active question requestId');
    const q1RequestId = q1Raised.requestId;

    checkpoint = 'Scenario A: Child source turn ends as waiting with the exact question';
    await waitForApi(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId)).latestTurnStatus === 'waiting',
      { context: 'Claude yields the asking turn', timeoutMs: nativeTurnWaitMs });
    const waitingChild = await account.readSessionCrypto(childSessionId, { includeAgentState: true });
    const sourceTurnId = waitingChild.sessionBefore.latestTurnId;
    expect(typeof sourceTurnId).toBe('string');
    const expectedPending = { requestId: q1RequestId, turnId: sourceTurnId, kind: 'user_action' };
    const waitingStatus = SessionStatusResultSchema.parse(await executeControl('session.status.get', { sessionId: childSessionId }));
    expect(waitingStatus.pendingRequests).toContainEqual(expect.objectContaining(expectedPending));
    expect(waitingChild.agentState).toMatchObject({
      requests: {
        [q1RequestId]: {
          turnId: sourceTurnId,
          questionV1: { mode: 'wait' },
          questionKind: 'wording',
          currentHandler: { kind: 'session', sessionId: parentSessionId },
        },
      },
    });

    const childProcess = (await readFakeClaudeLogEvents(vendorLog)).find(event =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(q1McpId))?.invocationId;
    if (typeof childProcess !== 'string') throw new Error('Child Session turn did not identify its provider process');
    expect(childProcess).not.toBe(parentProcess);

    checkpoint = 'Scenario A: verify live Parent wakes with Child question and zero premature human push';
    await waitForFakeClaudeUserText(
      vendorLog,
      text => text.includes(q1RequestId) || text.includes(q1Prompt),
      { invocationId: parentProcess, timeoutMs: nativeTurnWaitMs },
    );
    await waitForApi(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId))?.latestTurnStatus === 'completed',
      { context: 'Parent processes the Child question wake', timeoutMs: nativeTurnWaitMs });

    // Consume the ready webhook from Parent's own Q1-woken turn and verify ZERO Child alerts reached the human.
    const scenarioAWebhooks = [
      await webhook.nextPayload(nativeTurnWaitMs),
      ...(await drainQueuedWebhooks()),
    ];
    for (const captured of scenarioAWebhooks) {
      expect(captured.payload.topic).not.toBe('user_action_request');
      if ('navigation' in captured.payload && 'sessionId' in captured.payload.navigation) {
        expect(captured.payload.navigation.sessionId).not.toBe(childSessionId);
      }
    }

    checkpoint = 'Scenario A: Parent answers the Child question via session.user_action.answer';
    const retainedChild = await account.readSessionCrypto(childSessionId, { includeAgentState: true });
    expect(retainedChild.sessionBefore).toMatchObject({ latestTurnId: sourceTurnId, latestTurnStatus: 'waiting' });
    expect(retainedChild.agentState).toMatchObject({ requests: { [q1RequestId]: { turnId: sourceTurnId } } });
    const retainedStatus = SessionStatusResultSchema.parse(await executeControl('session.status.get', { sessionId: childSessionId }));
    expect(retainedStatus.pendingRequests).toContainEqual(expect.objectContaining(expectedPending));
    const parentStdinsBeforeAnswer = (await readFakeClaudeLogEvents(vendorLog)).filter(
      event => event.type === 'sdk_stdin' && event.invocationId === parentProcess,
    ).length;
    const parentAnswerMcpId = `parent-answer-q1-${randomUUID()}`;
    const q1AnswerValue = 'Ready for review';
    const parentAnswerMessage = `SESSION_MCP_ACTION_JSON:${JSON.stringify({
      requestId: parentAnswerMcpId,
      actionId: 'session.user_action.answer',
      input: {
        sessionId: childSessionId,
        requestId: q1RequestId,
        answers: [{ question: 'review-heading', values: [q1AnswerValue] }],
      },
    })}`;
    SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
      sessionId: parentSessionId, message: parentAnswerMessage, reply: 'none',
    }));

    const parentAnswerOutcome = await waitForMcpActionResult(parentAnswerMcpId, 'Parent session.user_action.answer completes');
    expect(parentAnswerOutcome.ok, `Parent answer failed: ${JSON.stringify(parentAnswerOutcome)}`).toBe(true);

    checkpoint = 'Scenario A: verify Child receives the Parent answer and resumes';
    await waitForFakeClaudeUserText(
      vendorLog,
      text => text.includes(q1RequestId) && text.includes(q1AnswerValue),
      { invocationId: childProcess, timeoutMs: nativeTurnWaitMs },
    );
    await waitForApi(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId))?.latestTurnStatus === 'completed',
      { context: 'Child completes its resumed turn after Parent answer', timeoutMs: nativeTurnWaitMs });
    const answeredChild = await account.readSessionCrypto(childSessionId, { includeAgentState: true });
    expect(answeredChild.sessionBefore.latestTurnId).not.toBe(sourceTurnId);
    expect(answeredChild.agentState).not.toHaveProperty(['requests', q1RequestId]);
    // Wait for Follow to deliver Child's resumed-turn finish to Parent and for Parent to settle before Scenario B.
    await waitForApi(async () => {
      const parentStdins = (await readFakeClaudeLogEvents(vendorLog)).filter(
        event => event.type === 'sdk_stdin' && event.invocationId === parentProcess,
      ).length;
      const parent = await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId);
      return parentStdins >= parentStdinsBeforeAnswer + 2 && parent.latestTurnStatus === 'completed';
    }, { context: 'Parent settles after Child resumed turn in Scenario A', timeoutMs: nativeTurnWaitMs });
    // Consume Parent's two Scenario A ready webhooks (answer turn + Follow-woken turn), asserting none are for Child.
    const postAWebhooks = [
      await webhook.nextPayload(nativeTurnWaitMs),
      await webhook.nextPayload(nativeTurnWaitMs),
      ...(await drainQueuedWebhooks()),
    ];
    for (const captured of postAWebhooks) {
      expect(captured.payload.topic).not.toBe('user_action_request');
      if ('navigation' in captured.payload && 'sessionId' in captured.payload.navigation) {
        expect(captured.payload.navigation.sessionId).not.toBe(childSessionId);
      }
    }

    // =========================================================================
    // Scenario B: Child finishes -> wakes live Parent once (0 premature human push),
    //             then Parent finishes -> 1 human Finished (ready) alert
    // =========================================================================
    checkpoint = 'Scenario B: Child executes and finishes a work turn';
    const childBeforeB = await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId);
    const parentBeforeB = await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId);
    const parentStdinsBeforeB = (await readFakeClaudeLogEvents(vendorLog)).filter(
      event => event.type === 'sdk_stdin' && event.invocationId === parentProcess,
    ).length;

    const childTaskB = `Work Loop child task B: worker report ${randomUUID()}.`;
    SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
      sessionId: childSessionId, message: childTaskB, reply: 'none',
    }, childSessionId));

    await waitForFakeClaudeUserText(vendorLog, text => text.includes(childTaskB), {
      invocationId: childProcess, timeoutMs: nativeTurnWaitMs,
    });
    await waitForApi(async () => {
      const child = await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId);
      return child.latestTurnId !== childBeforeB.latestTurnId && child.latestTurnStatus === 'completed';
    }, { context: 'Child completes Scenario B work turn', timeoutMs: nativeTurnWaitMs });

    checkpoint = 'Scenario B: verify Follow wakes live Parent once and Parent emits the sole human Finished alert';
    await waitFor(async () => {
      const parentStdins = (await readFakeClaudeLogEvents(vendorLog)).filter(
        event => event.type === 'sdk_stdin' && event.invocationId === parentProcess,
      );
      return parentStdins.length > parentStdinsBeforeB;
    }, { context: 'Follow wakes live Parent after Child finishes', timeoutMs: nativeTurnWaitMs });

    await waitForApi(async () => {
      const parent = await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId);
      return parent.latestTurnId !== parentBeforeB.latestTurnId && parent.latestTurnStatus === 'completed';
    }, { context: 'Parent completes its Follow-woken turn', timeoutMs: nativeTurnWaitMs });

    const parentWakesForB = (await readFakeClaudeLogEvents(vendorLog)).filter(
      event => event.type === 'sdk_stdin' && event.invocationId === parentProcess,
    ).slice(parentStdinsBeforeB);
    expect(parentWakesForB).toHaveLength(1);

    const scenarioBAlert = await webhook.nextPayload(nativeTurnWaitMs);
    expect(scenarioBAlert.payload).toMatchObject({
      topic: 'ready',
      navigation: { sessionId: parentSessionId },
    });
    expect(await drainQueuedWebhooks()).toEqual([]);

    // =========================================================================
    // Scenario C: Dead-lead / offline Parent escalation (question pass-up + finish pass-up)
    // =========================================================================
    checkpoint = 'Scenario C: Child raises Q2 while Parent is still live';
    const q2McpId = `child-raise-q2-${randomUUID()}`;
    const q2Prompt = 'Should the summary heading say Recent changes or Latest changes?';
    const q2Message = `SESSION_MCP_ACTION_JSON:${JSON.stringify({
      requestId: q2McpId,
      actionId: 'session.needs_you.raise',
      input: {
        sessionId: childSessionId,
        mode: 'wait',
        type: 'decision',
        lasting: false,
        questionKind: 'wording',
        title: 'Summary heading',
        questions: [{ id: 'summary-heading', type: 'text', prompt: q2Prompt }],
      },
    })}`;
    SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
      sessionId: childSessionId, message: q2Message, reply: 'none',
    }, childSessionId));

    const q2RaisedOutcome = await waitForMcpActionResult(q2McpId, 'Child Q2 session.needs_you.raise completes');
    expect(q2RaisedOutcome.ok, `Child Q2 raise failed: ${JSON.stringify(q2RaisedOutcome)}`).toBe(true);
    if (!q2RaisedOutcome.ok) throw new Error(`Child Q2 raise failed: ${q2RaisedOutcome.errorCode}`);
    const q2Raised = SessionNeedsYouRaiseOutputV1Schema.parse(q2RaisedOutcome.result);
    if ('withdrawn' in q2Raised) throw new Error('Expected active Q2 requestId');
    const q2RequestId = q2Raised.requestId;

    // Wait for live Parent to receive Q2 first (confirming it was initially routed to Parent, not human).
    await waitForFakeClaudeUserText(
      vendorLog,
      text => text.includes(q2RequestId) || text.includes(q2Prompt),
      { invocationId: parentProcess, timeoutMs: nativeTurnWaitMs },
    );
    await waitForApi(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId))?.latestTurnStatus === 'completed',
      { context: 'Parent completes its Q2 wake turn before going offline', timeoutMs: nativeTurnWaitMs });
    // Consume Parent's ready alert from Q2 wake; verify no human user_action_request was sent yet.
    const preOfflineAlerts = [
      await webhook.nextPayload(nativeTurnWaitMs),
      ...(await drainQueuedWebhooks()),
    ];
    for (const captured of preOfflineAlerts) {
      expect(captured.payload.topic).not.toBe('user_action_request');
    }

    const compatHeaders = {
      Authorization: `Bearer ${account.auth.token}`,
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
    };
    const childBeforeStopRaw = await fetchJson<any>(`${home.server.baseUrl}/v2/sessions/${childSessionId}`, { headers: compatHeaders });

    checkpoint = 'Scenario C: stop Parent Session so it goes offline';
    await executeControl('session.stop', { sessionId: parentSessionId });
    await waitForApi(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId))?.active === false,
      { context: 'Parent Session transitions to offline (active=false)', timeoutMs: nativeTurnWaitMs });

    checkpoint = 'Scenario C: verify pending Q2 escalates to human webhook (user_action_request)';
    let escalatedQuestion: CapturedActivityWebhookRequest | undefined;
    try {
      await waitFor(async () => {
        const next = await webhook.nextPayload(5_000);
        if (next.payload.topic === 'user_action_request'
          && 'navigation' in next.payload && 'sessionId' in next.payload.navigation
          && next.payload.navigation.sessionId === childSessionId) {
          escalatedQuestion = next;
          return true;
        }
        return false;
      }, { context: 'Offline Parent escalates pending Child question to human webhook', timeoutMs: 30_000 });
    } catch (error) {
      const [childRaw, parentRaw] = await Promise.all([
        fetchJson<any>(`${home.server.baseUrl}/v2/sessions/${childSessionId}`, { headers: compatHeaders }),
        fetchJson<any>(`${home.server.baseUrl}/v2/sessions/${parentSessionId}`, { headers: compatHeaders }),
      ]);
      const childSnap = childRaw.data?.session;
      const parentSnap = parentRaw.data?.session;
      let logMatches: string[] = [];
      try {
        const logsDir = join(machine.homeDir, 'logs');
        const files = await readdir(logsDir);
        for (const file of files) {
          if (!file.endsWith('.log')) continue;
          const text = await readFile(join(logsDir, file), 'utf8');
          const lines = text.split('\n').filter(line =>
            /permissionRequestPush|activityNotifications|question-manager-offline|Pending question|Follow request|NotificationChannelCatalog|webhook|push|pass-up|user_action/i.test(line),
          );
          if (lines.length > 0) logMatches.push(`=== ${file} (${lines.length} matches) ===\n${lines.slice(-40).join('\n')}`);
        }
      } catch (logErr) {
        logMatches.push(`log read error: ${String(logErr)}`);
      }
      console.info('Scenario C diagnostics:', JSON.stringify({
        parentActive: parentSnap?.active,
        childActive: childSnap?.active,
        childManager: childSnap?.manager,
        childLatestTurnStatus: childSnap?.latestTurnStatus,
        childPendingUserActionRequestCount: childSnap?.pendingUserActionRequestCount,
        childAgentStateVersionBeforeStop: childBeforeStopRaw.data?.session?.agentStateVersion,
        childAgentStateVersionAfterStop: childSnap?.agentStateVersion,
        childEncryptionMode: childSnap?.encryptionMode,
        childAgentStateRaw: childSnap?.encryptionMode === 'plain' ? childSnap?.agentState : `<encrypted len=${String(childSnap?.agentState ?? '').length}>`,
        pendingWebhookCount: webhook.pendingPayloadCount(),
      }));
      if (logMatches.length > 0) console.info('Scenario C CLI logs:\n' + logMatches.join('\n'));
      throw error;
    }
    expect(escalatedQuestion?.payload).toMatchObject({
      topic: 'user_action_request',
      navigation: { sessionId: childSessionId },
      request: { requestId: q2RequestId, kind: 'user_action' },
    });

    const scenarioCEventOffset = personEvents.getEvents().length;
    const childFinishedForPerson = () => personEvents.getEvents().slice(scenarioCEventOffset).flatMap((event) => {
      if (event.kind !== 'ephemeral' || event.payload.type !== 'session-personal-event') return [];
      const personal = SessionPersonalEventEphemeralV1Schema.parse(event.payload);
      return personal.event === 'ready' && personal.sessionId === childSessionId ? [personal] : [];
    });

    checkpoint = 'Scenario C: later Child turn settles while Q2 still needs the person';
    const q2WaitingChild = await account.readSessionCrypto(childSessionId, { includeAgentState: true });
    expect(q2WaitingChild.sessionBefore.latestTurnStatus).toBe('waiting');
    const q2SourceTurnId = q2WaitingChild.sessionBefore.latestTurnId;
    expect(typeof q2SourceTurnId).toBe('string');
    expect(q2WaitingChild.agentState).toMatchObject({ requests: { [q2RequestId]: { turnId: q2SourceTurnId } } });
    const childReadyTask = `Child task while the summary heading is undecided: ${randomUUID()}.`;
    SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
      sessionId: childSessionId, message: childReadyTask, reply: 'none',
    }, childSessionId));
    await waitForFakeClaudeUserText(vendorLog, text => text.includes(childReadyTask), {
      invocationId: childProcess, timeoutMs: nativeTurnWaitMs,
    });
    await waitForApi(async () => {
      const child = await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId);
      return child.latestTurnId !== q2SourceTurnId && child.latestTurnStatus === 'completed';
    }, { context: 'Child completes the later turn without answering Q2', timeoutMs: nativeTurnWaitMs });
    const q2RetainedChild = await account.readSessionCrypto(childSessionId, { includeAgentState: true });
    expect(q2RetainedChild.sessionBefore.latestTurnStatus).toBe('completed');
    const childBeforeC2TurnId = q2RetainedChild.sessionBefore.latestTurnId;
    expect(childBeforeC2TurnId).not.toBe(q2SourceTurnId);
    expect(q2RetainedChild.agentState).toMatchObject({ requests: { [q2RequestId]: { turnId: q2SourceTurnId } } });
    const q2RetainedStatus = SessionStatusResultSchema.parse(await executeControl('session.status.get', { sessionId: childSessionId }));
    const beforeAnswerAlerts = await drainQueuedWebhooks();
    const childReadyBeforeAnswer = beforeAnswerAlerts.some(({ payload }) =>
      payload.topic === 'ready' && 'navigation' in payload && 'sessionId' in payload.navigation
      && payload.navigation.sessionId === childSessionId);
    console.info('Scenario C later turn:', JSON.stringify({
      turn: q2RetainedChild.sessionBefore.latestTurnStatus,
      pendingQuestion: q2RetainedStatus.pendingRequests?.some(request => request.requestId === q2RequestId),
      operational: q2RetainedStatus.awareness?.operational.primary ?? null,
      readyWebhook: childReadyBeforeAnswer,
      personalFinished: childFinishedForPerson().length,
    }));
    expect(q2RetainedStatus.pendingRequests).toContainEqual(expect.objectContaining({
      requestId: q2RequestId, turnId: q2SourceTurnId, kind: 'user_action',
    }));
    expect(q2RetainedStatus.awareness?.operational.primary).toBe('action_required');
    expect(childReadyBeforeAnswer).toBe(false);
    expect(childFinishedForPerson()).toEqual([]);

    checkpoint = 'Scenario C: human answers escalated Q2 and Child finishes with offline-lead ready escalation';
    const q2AnswerValue = 'Recent changes';
    expect(await account.executeAsPerson('session.user_action.answer', {
      sessionId: childSessionId,
      requestId: q2RequestId,
      answers: [{ question: 'summary-heading', values: [q2AnswerValue] }],
    }, { defaultSessionId: childSessionId })).toMatchObject({ ok: true, result: { ok: true } });

    await waitForFakeClaudeUserText(
      vendorLog,
      text => text.includes(q2RequestId) && text.includes(q2AnswerValue),
      { invocationId: childProcess, timeoutMs: nativeTurnWaitMs },
    );
    await waitForApi(async () => {
      const child = await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId);
      return child.latestTurnId !== childBeforeC2TurnId && child.latestTurnStatus === 'completed';
    }, { context: 'Child completes its resumed turn while Parent is offline', timeoutMs: nativeTurnWaitMs });

    const answeredStatus = SessionStatusResultSchema.parse(await executeControl('session.status.get', { sessionId: childSessionId }));
    expect(answeredStatus.pendingRequests).not.toContainEqual(expect.objectContaining({ requestId: q2RequestId }));
    const settledChild = await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId);
    const beforeAnswerSeq = q2RetainedChild.sessionBefore.latestReadyEventSeq;
    // The parent's offline pass-up is a Home personal Finished, delivered on the App socket.
    // Match the answer turn's occurrence. Other committed sequences do not witness this turn.
    checkpoint = 'Scenario C: person receives the exact Home Finished occurrence after answering Q2';
    let readySeq: number | undefined;
    let lastReadyProjection: unknown;
    try {
      await waitForApi(async () => {
        const current = await fetchSessionV2(home.server.baseUrl, account.auth.token, childSessionId);
        lastReadyProjection = {
          turn: current.latestTurnStatus, isAnswerTurn: current.latestTurnId === settledChild.latestTurnId,
          readySeq: current.latestReadyEventSeq ?? null, priorReadySeq: beforeAnswerSeq ?? null,
        };
        if (current.latestTurnId !== settledChild.latestTurnId || typeof current.latestReadyEventSeq !== 'number'
          || current.latestReadyEventSeq === beforeAnswerSeq) return false;
        readySeq = current.latestReadyEventSeq;
        return childFinishedForPerson().some(event => event.occurrence.messageSeq === readySeq);
      }, { context: 'Offline Parent passes the settled Child Finished to the person', timeoutMs: nativeTurnWaitMs });
    } catch (error) {
      console.info('Scenario C after answer, missing Finished:', JSON.stringify({
        lastReadyProjection, operational: answeredStatus.awareness?.operational.primary ?? null,
        personSocketConnected: personEvents.isConnected(), personalFinished: childFinishedForPerson().length,
      }));
      throw error;
    }
    expect(childFinishedForPerson()).toEqual([expect.objectContaining({
      eventId: String(readySeq),
      occurrence: expect.objectContaining({ messageSeq: readySeq }),
    })]);
    console.info('Scenario C after answer:', JSON.stringify({
      answeredTurnReadySeq: readySeq,
      personalFinishedSequences: childFinishedForPerson().map(event => event.occurrence.messageSeq),
    }));
    checkpoint = 'Scenario C: the configured webhook receives Child Finished while Parent stays stopped';
    const finishedWebhook = await webhook.nextPayload(nativeTurnWaitMs);
    expect(finishedWebhook.payload).toMatchObject({ topic: 'ready', navigation: { sessionId: childSessionId } });
    expect((await fetchSessionV2(home.server.baseUrl, account.auth.token, parentSessionId)).active).toBe(false);
    const additionalChildReadyWebhooks = (await drainQueuedWebhooks()).filter(({ payload }) =>
      payload.topic === 'ready' && 'navigation' in payload && 'sessionId' in payload.navigation
      && payload.navigation.sessionId === childSessionId);
    expect(additionalChildReadyWebhooks).toEqual([]);
    console.info('Scenario C verified:', JSON.stringify({ readySeq, webhookTopic: finishedWebhook.payload.topic, leadOffline: true }));
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors: unknown[] = [];
    personSocket?.close();
    if (fixture) {
      try { await fixture.stop(); } catch (error) { errors.push(error); }
    }
    try { await alerts?.stop(); } catch (error) { errors.push(error); }
    try { await database.stop(); } catch (error) { errors.push(error); }
    if (errors.length > 0) {
      throw new AggregateError(failure ? [failure, ...errors] : errors, 'Work Loop Parent<->Child cleanup failed');
    }
  }
}, 600_000);
