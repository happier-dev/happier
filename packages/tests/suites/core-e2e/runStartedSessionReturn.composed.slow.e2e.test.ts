import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveStartedSessionTurnReturnLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { readSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isRecord } from '@happier-dev/protocol/common/records';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { resolveTestDbProvider } from '../../src/testkit/process/serverLight';
import { decryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { unwrapSerializedJsonValue } from '../../src/testkit/unwrapSerializedJsonValue';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const testDir = createRunDirs({ runLabel: 'core' }).testDir('run-started-session-return');
const turnWaitMs = 60_000;
const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;

function succeeded(result: ActionExecuteResult, actionId: string): unknown {
  if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
  return result.result;
}

function readSessionId(result: unknown): string {
  const created = SessionSpawnNewActionResultV1Schema.parse(result);
  if (created.type === 'error') throw new Error(`Session birth refused: ${created.code}`);
  if (created.type === 'pending') throw new Error('Session birth returned no terminal result');
  return created.sessionId;
}

describe('Session results from another computer', { tags: ['decisive'] }, () => {
  let fixture: TeamSetupFFixture;
  let owner: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
  let machine: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
  let person: typeof owner.execute;
  let nativeLog: string;
  let childMachine: typeof machine;
  let childLog: string;
  const releaseFile = join(testDir, 'child', 'release-child-turn');

  beforeAll(async () => {
    const dbProvider = resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }) === 'postgres' ? 'postgres' : 'sqlite';
    fixture = await startTeamSetupFFixture({ testDir, dbProvider, personActionSurface: 'coreAction' });
    owner = await fixture.createAccount('run-starter');
    expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, 'starter'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'delegate-evidence-json',
      runtimeContinuityReleaseFile: join(testDir, 'release-starting-run'), keepLaunchConfigDir: true,
    });
    nativeLog = native.logPath;
    machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    person = (await owner.actionsFromEnrolledCli(machine)).execute;
    const childProvider = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, 'child'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'daemon-runtime-continuity',
      runtimeContinuityReleaseFile: releaseFile, keepLaunchConfigDir: true,
    });
    childLog = childProvider.logPath;
    childMachine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: childProvider.executablePath } });
  }, 600_000);

  afterAll(async () => { await fixture?.stop(); });

  async function nativeAction(sessionId: string, actionId: ActionId, input: unknown) {
    const previous = await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId);
    const result = await fixture.executeSessionMcpAction(owner, { sessionId, logPath: nativeLog }, actionId, input, { sendPrompt: person });
    await waitForApi(async () => {
      const current = await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId);
      return current.latestTurnId !== previous.latestTurnId && current.latestTurnStatus === 'completed';
    }, { context: 'native caller Turn commits', timeoutMs: turnWaitMs });
    return result;
  }

  async function openParent() {
    const sessionLaunch = (computer: typeof machine) => ({
      executionTarget: computer.target, directory: { kind: 'path' as const, path: computer.workspaceDir },
      agentTarget: claude, terminal: { mode: 'plain' as const },
    });
    const startSession = async (computer: typeof machine, initialInput?: { text: string }) =>
      readSessionId(succeeded(await joinSessionStart({ executeAsPerson: person }, computer.target.serverId,
        await person('session.spawn_new', { ...sessionLaunch(computer), initialInput }),
      ), 'start Session'));
    const parentId = await startSession(machine);
    const readSession = (id: string) => fetchSessionV2(fixture.server.baseUrl, owner.auth.token, id);
    const waitForChild = (id: string) =>
      waitForApi(async () => (await readSession(id)).latestTurnStatus === 'completed',
        { context: 'the child commits its terminal Turn on the other Machine', timeoutMs: turnWaitMs });

    const startChild = async (prompt: string, options: {
      retentionPolicy?: 'resumable' | 'ephemeral'; transcriptStorage?: 'direct'; holdStartingRun?: true;
    } = {}) => {
      const { retentionPolicy = 'resumable' } = options;
      const requestId = randomUUID();
      const request = {
        requestId, actionRequestId: requestId, native: true, actionId: 'session.spawn_new',
        holdStartingRun: options.holdStartingRun,
        input: {
          ...sessionLaunch(childMachine), initialInput: { text: prompt },
          ...(options.transcriptStorage ? { transcriptStorage: options.transcriptStorage } : {}),
        },
      };
      const run = ExecutionRunStartResponseSchema.parse(succeeded(await nativeAction(parentId, 'execution.run.start', {
        sessionId: parentId, backendTarget: claude, intent: 'delegate', permissionMode: 'default',
        instructions: 'SESSION_MCP_ACTION_JSON:' + JSON.stringify(request),
        retentionPolicy, runClass: 'bounded', ioMode: 'request_response', notifyParentOnCompletion: false,
      }), 'start Run'));
      let action: ActionExecuteResult | undefined;
      await waitForApi(async () => {
        const events = await readFakeClaudeLogEvents(nativeLog);
        const failure = events.find(event => event.type === 'session_mcp_tool_outcome' && event.commandId === requestId);
        if (isRecord(failure?.failure)) throw new Error('The child Session start relay failed: ' + JSON.stringify(failure.failure));
        const event = events.find(event => event.type === 'session_mcp_action_result' && event.requestId === requestId);
        if (!event) return false;
        action = ActionExecuteResultSchema.parse(event.result);
        return true;
      }, { timeoutMs: turnWaitMs, context: 'the Run receives the child Session start answer', failFast: true });
      if (!action) throw new Error('Missing Run Session Action result');
      const joined = await joinSessionStart({ executeAsPerson: person }, childMachine.target.serverId, action);
      const childId = readSessionId(succeeded(joined, 'Run starts child Session'));
      const { manager } = await readSession(childId);
      expect(isRecord(manager) ? manager.sessionId ?? null : null).toBeNull();
      return { childId, runId: run.runId };
    };

    const returnsFor = async (childId: string) =>
      (await readFakeClaudeLogEvents(nativeLog)).filter(event =>
        event.type === 'sdk_stdin' && typeof event.userText === 'string'
        && event.userText.includes('worker_kind="session"') && event.userText.includes('worker_id=' + JSON.stringify(childId)));
    const sessionReturnsFor = async (childId: string) => {
      const encodedWorker = JSON.stringify('worker_id=' + JSON.stringify(childId)).slice(1, -1);
      return (await readFakeClaudeLogEvents(nativeLog)).filter(event =>
        event.type === 'sdk_stdin' && typeof event.userText === 'string'
        && event.userText.includes('<happier_returned_answer v="1">') && event.userText.includes(encodedWorker));
    };
    const runRead = async (runId: string) => {
      const result = await person('execution.run.get', { sessionId: parentId, runId, includeStructured: true });
      return result.ok ? ExecutionRunGetResponseSchema.parse(result.result) : undefined;
    };
    const waitForReturn = async (child: { childId: string; runId: string }, prompt: string) => {
      await waitForChild(child.childId);
      const childInput = (await readFakeClaudeLogEvents(childLog)).find(event =>
        event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(prompt))?.userText;
      if (typeof childInput !== 'string') throw new Error('Missing child provider input');
      await waitFor(async () => (await returnsFor(child.childId)).length > 0,
        { context: 'the starting Run receives the addressed child result', timeoutMs: turnWaitMs });
      expect((await returnsFor(child.childId)).map(event => event.userText)).toEqual([
        expect.stringContaining(fakeClaudeEchoResponseText(childInput)),
      ]);
      await waitForApi(async () => {
        const run = await runRead(child.runId);
        const result = run?.structuredMeta?.payload;
        return run?.run.status === 'succeeded' && isRecord(result) && result.summary === 'Child Session result handled';
      }, { context: 'the exact starting Run finishes handling its result', timeoutMs: turnWaitMs });
    };

    const waitForRestingStarter = async (runId: string) => {
      await waitForApi(async () => {
        const run = (await runRead(runId))?.run;
        if (run?.status === 'failed' || (run?.status === 'succeeded' && run.lifecycle?.state === 'unavailable')) {
          throw new Error('Starting Run cannot receive input: ' + JSON.stringify({
            status: run.status, lifecycle: run.lifecycle?.state, error: run.error?.code,
          }));
        }
        return run?.status === 'succeeded' && run.lifecycle?.state === 'recoverable_with_input';
      }, { context: 'the starting Run can receive another input', timeoutMs: turnWaitMs, failFast: true });
    };

    return { parentId, startSession, startChild, readSession, waitForChild, returnsFor, sessionReturnsFor, runRead, waitForReturn, waitForRestingStarter };
  }

  it('returns a Direct child result once to its starting Run across a computer restart', async () => {
    const { parentId, startSession, startChild, readSession, waitForChild, returnsFor, sessionReturnsFor, waitForReturn, waitForRestingStarter } = await openParent();
    const heldPrompt = 'DAEMON_RUNTIME_CONTINUITY_HOLD_RETURN_TO_RUN';
    const held = await startChild(heldPrompt, { transcriptStorage: 'direct' });
    expect((await readSession(held.childId)).currentStorageState).toBe('machine_only');
    await waitForApi(async () => (await readSession(held.childId)).latestTurnStatus === 'in_progress',
      { context: 'the remote child is holding an open Turn', timeoutMs: turnWaitMs });
    const unrelatedId = await startSession(childMachine, { text: 'UNRELATED_SESSION_RESULT' });
    await waitForChild(unrelatedId);
    expect(await returnsFor(unrelatedId)).toHaveLength(0);
    await waitForRestingStarter(held.runId);
    const beforeRestart = (await readSession(parentId)).latestTurnId;
    expect(await person('session.stop', { sessionId: parentId })).toMatchObject({ ok: true });
    await waitForApi(async () => !(await readSession(parentId)).active,
      { context: 'the Run host Session is inactive before the computer restarts', timeoutMs: turnWaitMs });
    await machine.restart(async () => {
      await writeFile(releaseFile, 'complete the child Turn while its starter is offline');
      await waitForApi(async () => (await readSession(held.childId)).latestTurnStatus === 'completed',
        { context: 'the child finishes while the other Machine is down', timeoutMs: turnWaitMs });
      await unlink(releaseFile);
    });
    expect(await returnsFor(held.childId)).toHaveLength(0);
    succeeded(await owner.executeAsPerson('session.open', { sessionId: parentId, intent: 'resume' }), 'reopen the Run host Session');
    await waitForReturn(held, heldPrompt);
    expect((await readSession(parentId)).latestTurnId).toBe(beforeRestart);
    expect(await returnsFor(held.childId)).toHaveLength(1);
    expect(await sessionReturnsFor(held.childId)).toHaveLength(0);
    expect(await returnsFor(unrelatedId)).toHaveLength(0);
  }, 360_000);

  it.each([
    { title: 'uses the surviving Session when the starting Run has ended', heldByStop: false },
    { title: 'returns to the surviving Session with the first message after Stop', heldByStop: true },
  ])('$title', async ({ heldByStop }) => {
    const { parentId, startChild, readSession, waitForChild, returnsFor, sessionReturnsFor, runRead } = await openParent();
    const ended = await startChild('DAEMON_RUNTIME_CONTINUITY_HOLD_ENDED_STARTER', { retentionPolicy: 'ephemeral' });
    await waitForApi(async () => (await readSession(ended.childId)).latestTurnStatus === 'in_progress',
      { context: 'the remote child is holding an open Turn', timeoutMs: turnWaitMs });
    await waitForApi(async () => (await runRead(ended.runId))?.run.status === 'succeeded',
      { context: 'the ephemeral starter is finished before the child', timeoutMs: turnWaitMs });

    const send = async (message: string) => {
      succeeded(await owner.executeAsPerson('session.message.send', { sessionId: parentId, message, reply: 'none' }), 'send to the surviving Session');
    };
    if (heldByStop) {
      const previousTurn = (await readSession(parentId)).latestTurnId;
      await send('lsl 1 1000 1000');
      await waitForApi(async () => {
        const current = await readSession(parentId);
        return current.latestTurnId !== previousTurn && current.latestTurnStatus === 'in_progress';
      }, { context: 'the surviving Session has an active Turn', timeoutMs: turnWaitMs });
      const stoppedTurn = (await readSession(parentId)).latestTurnId;
      succeeded(await owner.executeAsPerson('session.turn.cancel', { sessionId: parentId }), 'stop the surviving Session Turn');
      await waitForApi(async () => {
        const current = await readSession(parentId);
        return current.latestTurnId === stoppedTurn && current.latestTurnStatus === 'cancelled';
      }, { context: 'the person stopped the surviving Session Turn', timeoutMs: turnWaitMs });
    }

    const beforeFallback = (await readSession(parentId)).latestTurnId;
    await writeFile(releaseFile, 'finish with only the host Session available');
    await waitForChild(ended.childId);
    await unlink(releaseFile);
    const childTurnId = (await readSession(ended.childId)).latestTurnId;
    if (typeof childTurnId !== 'string') throw new Error('Missing completed child Turn');
    const childTurns = await fetchJson<unknown>(fixture.server.baseUrl +
      '/v1/sessions/' + encodeURIComponent(ended.childId) + '/turns?turnIds=' + encodeURIComponent(childTurnId), {
      headers: { Authorization: 'Bearer ' + owner.auth.token },
    });
    expect(childTurns.status).toBe(200);
    const finishedAtMs = SessionTurnsProjectionV1Schema.parse(childTurns.data).turns.find(turn => turn.turnId === childTurnId)?.terminalAt;
    expect(finishedAtMs).toEqual(expect.any(Number));

    const source = { sourceSessionId: ended.childId, sourceTurn: { id: childTurnId, status: 'completed' } } as const;
    const localId = deriveStartedSessionTurnReturnLocalIdV1(source);
    const firstHumanMessage = 'Please continue with the result from the other computer.';
    if (heldByStop) {
      await waitForApi(async () => (await fetchAllMessages(fixture.server.baseUrl, owner.auth.token, parentId))
        .some(message => message.localId === localId),
      { context: 'Home materializes the fallback before the next human message', timeoutMs: turnWaitMs });
      expect(await sessionReturnsFor(ended.childId)).toHaveLength(0);
      expect((await readSession(parentId)).latestTurnId).toBe(beforeFallback);
      await send(firstHumanMessage);
    }
    await waitForApi(async () => {
      const current = await readSession(parentId);
      return current.latestTurnId !== beforeFallback && current.latestTurnStatus === 'completed';
    }, { context: 'the host Session receives the outcome after the Run ends', timeoutMs: turnWaitMs });
    const fallback = await sessionReturnsFor(ended.childId);
    expect(fallback).toHaveLength(1);
    expect(fallback[0]?.userText).toContain(ended.runId);
    if (heldByStop) expect(fallback[0]?.userText).toContain(firstHumanMessage);
    const { selectedSecret, selectedUsesDataKeyVariant } = await readDecryptedSessionMetadataV2({
      baseUrl: fixture.server.baseUrl, token: owner.auth.token, sessionId: parentId,
      machineKeys: [owner.auth.accountMachineKey],
      accountEncryptionMaterials: [{ type: 'legacy', secret: owner.auth.accountSigningSeed,
        contentRoot: deriveAccountContentRootV2(owner.auth.accountSigningSeed) }],
    });
    if (!selectedSecret) throw new Error('Missing host Session content key');
    const rows = (await fetchAllMessages(fixture.server.baseUrl, owner.auth.token, parentId)).filter(message => message.localId === localId);
    expect(rows).toHaveLength(1);
    const body = unwrapSerializedJsonValue((selectedUsesDataKeyVariant ? decryptDataKeyBase64 : decryptLegacyBase64)(rows[0]!.content.c, selectedSecret));
    expect(readSessionInputAuthority(isRecord(body) ? body.meta : undefined, 'stored')).toMatchObject({
      returnedAnswer: {
        startedWork: { kind: 'session', sessionId: parentId, localId, ...source },
        meantFor: { kind: 'execution_run', sessionId: parentId, runId: ended.runId },
        delivery: 'wake', outcome: 'answer', finishedAtMs,
      },
    });
    if (heldByStop) {
      const previousTurn = (await readSession(parentId)).latestTurnId;
      await send('Confirm that the Session can continue.');
      await waitForApi(async () => {
        const current = await readSession(parentId);
        return current.latestTurnId !== previousTurn && current.latestTurnStatus === 'completed';
      }, { context: 'the second human message completes', timeoutMs: turnWaitMs });
      expect(await sessionReturnsFor(ended.childId)).toHaveLength(1);
    }
    expect(await returnsFor(ended.childId)).toHaveLength(0);
    const endedAnswer = (await runRead(ended.runId))?.structuredMeta?.payload;
    expect(endedAnswer).not.toMatchObject({ summary: 'Child Session result handled' });
  }, 360_000);

  it('suppresses a report first seen after Stop', async () => {
    const { parentId, startChild, readSession, waitForChild, returnsFor, sessionReturnsFor, runRead } = await openParent();
    const stopped = await startChild('DAEMON_RUNTIME_CONTINUITY_HOLD_STOPPED_STARTER', { holdStartingRun: true });
    const beforeStoppedReport = (await readSession(parentId)).latestTurnId;
    expect(await person('execution.run.stop', { sessionId: parentId, runId: stopped.runId })).toMatchObject({ ok: true });
    await waitForApi(async () => (await runRead(stopped.runId))?.run.status === 'cancelled',
      { context: 'the person stopped the starting Run before the child reports', timeoutMs: turnWaitMs });
    await writeFile(releaseFile, 'finish with the starter explicitly stopped');
    await waitForChild(stopped.childId);
    expect(await returnsFor(stopped.childId)).toHaveLength(0);
    expect(await sessionReturnsFor(stopped.childId)).toHaveLength(0);
    expect((await readSession(parentId)).latestTurnId).toBe(beforeStoppedReport);
    expect((await runRead(stopped.runId))?.run.status).toBe('cancelled');
    await unlink(releaseFile);
  }, 360_000);

});
