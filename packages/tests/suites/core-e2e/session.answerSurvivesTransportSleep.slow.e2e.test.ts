import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { installPersonFirstUseAnswerBoundary, connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import {
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_OPEN_ACTION_ID_V1,
  SESSION_PERMISSION_RESPOND_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STATUS_GET_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import {
  SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT,
  SessionHumanPresenceVisibleReplaceResultV1Schema,
} from '@happier-dev/protocol/sessions/presence/sessionHumanPresenceV1';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { readTrackedRunnerPid } from '../../src/testkit/providers/harness/daemonRunnerContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'answer-survives-transport-sleep' });
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
const connectedServices = { v: 2, bindingsByServiceId: {} } as const;
const questionArguments = z.object({
  questions: z.tuple([z.object({ id: z.string(), options: z.array(z.object({ id: z.string(), label: z.string() })) })]),
});
const nativeRecord = z.object({
  event: z.string(),
  port: z.number(),
  sessionId: z.string().optional(),
  text: z.string().optional(),
  path: z.string().optional(),
  reply: z.string().nullable().optional(),
});

type NativeRecord = z.infer<typeof nativeRecord>;
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Machine = Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>;
type AnswerCase = Readonly<{
  label: string;
  kind: 'permission' | 'question';
  prompt: string;
  decision?: 'allow' | 'deny';
  expectedNativeReply?: 'once' | 'reject';
}>;

const answers: readonly AnswerCase[] = [
  { label: 'Allow once', kind: 'permission', prompt: 'open permission', decision: 'allow', expectedNativeReply: 'once' },
  { label: 'Deny', kind: 'permission', prompt: 'open permission', decision: 'deny', expectedNativeReply: 'reject' },
  { label: 'a question', kind: 'question', prompt: 'open question' },
];

describe.each(['e2ee', 'plain'] as const)('native replies on a %s Account', accountMode => {
  const envelope = accountMode === 'e2ee' ? 'encrypted' : 'plain';
  let home: ProjectDaemonFixture | undefined;
  let database: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
  let owner: Person;
  let machine: Machine;
  let bin: string;
  let guestIngress: HttpRequestRecordingProxy | undefined;
  let removeFirstUseBoundary: (() => void) | undefined;
  let ingressGate: Readonly<{ released: Promise<void>; release: () => void }> | undefined;
  let ingressGateReached = false;

  beforeAll(async () => {
    const testDir = run.testDir(`home-${accountMode}`);
    bin = join(testDir, 'bin');
    await mkdir(bin, { recursive: true });
    await writeOpenCodeResponsesBoundary(bin, {
      echo: true,
      asks: { words: 'open question', question: 'Which colour?', options: ['Blue', 'Green'], callId: 'call_answer_survives' },
      stopOpenRequest: true,
    });
    removeFirstUseBoundary = installPersonFirstUseAnswerBoundary();
    database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    home = await startProjectDaemonFixture({
      testDir,
      dbProvider: 'postgres',
      ...(accountMode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
      serverEnv: {
        DATABASE_URL: database.homeDatabaseUrl,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: accountMode,
        HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
      },
    });
    // The guest uses a same-Home local route. The App keeps the actual Home address.
    const ingress = guestIngress = await startHttpRequestRecordingProxy({
      targetBaseUrl: home.server.baseUrl,
      beforeForwardUpgrade: async () => {
        const gate = ingressGate;
        if (!gate) return;
        ingressGateReached = true;
        await gate.released;
      },
    });
    owner = await home.createAccount('answer-survives-owner', accountMode === 'plain' ? { encryptionMode: 'plain' } : {});
    machine = await home.enrollDaemon(owner, { env: {
      HAPPIER_PUBLIC_SERVER_URL: home.actionServerApiUrl,
      HAPPIER_LOCAL_SERVER_URL: ingress.baseUrl,
      HAPPIER_SOCKET_TRANSPORTS: 'websocket',
      HAPPIER_OPENCODE_BACKEND_MODE: 'server',
      HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
    } });
    await waitFor(() => ingress.entries().some(entry => entry.upgraded && entry.upgradedResponseWireBytes > 0), {
      timeoutMs: 60_000,
      context: 'the enrolled daemon reaches Home through its independent local route',
    });
  }, 420_000);

  afterAll(async () => {
    try { await home?.stop(); }
    finally {
      try { await guestIngress?.stop(); }
      finally {
        try { await database?.stop(); }
        finally { removeFirstUseBoundary?.(); }
      }
    }
  }, 90_000);

  async function nativeHistory(): Promise<NativeRecord[]> {
    const contents = await readFile(join(bin, 'native-opencode-stop.log'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    return contents.split('\n').filter(Boolean).map(line => nativeRecord.parse(JSON.parse(line)));
  }

  function connectOwnerApp() {
    return connectUiPersonActionClient({
      ...home!.personActionConnection,
      accountSecret: owner.auth.accountSigningSeed,
      ...(accountMode === 'plain' ? { accountEncryptionMode: 'plain' as const } : {}),
    });
  }

  function holdDaemonIngress() {
    let resolve!: () => void;
    const released = new Promise<void>(next => { resolve = next; });
    const gate = {
      released,
      release: () => {
        if (ingressGate !== gate) return;
        ingressGate = undefined;
        resolve();
      },
    };
    ingressGateReached = false;
    ingressGate = gate;
    return gate;
  }

  async function startOpenRequest(answer: AnswerCase) {
    const fixture = home!;
    const started = await joinSessionStart(owner, fixture.serverId, await owner.executeAsPerson(SESSION_SPAWN_NEW_ACTION_ID_V1, {
      executionTarget: machine.target,
      directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget,
      permissionMode: 'default',
      approvalProfileId: null,
      connectedServices,
      terminal: { mode: 'plain' },
    }));
    if (!started.ok) throw new Error(`Session start refused: ${started.errorCode}`);
    const created = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (created.type !== 'success') throw new Error(`Session start did not settle: ${JSON.stringify(created)}`);
    const prompt = `${answer.prompt} ${randomUUID()}`;
    await owner.withPersonActionClient(async (_execute, compose) => {
      expect(await compose(created.sessionId, prompt)).toMatchObject({ type: 'success', persistence: 'pending' });
    }, { confirmation: 'direct' });
    return { sessionId: created.sessionId, prompt };
  }

  async function readRetainedAnswer(sessionId: string, choiceMarker?: string) {
    // The ID comes from Home. This query reads the exact fixture DB, including
    // rows an older client cannot request from the Pending list.
    const escapedSessionId = sessionId.replaceAll("'", "''");
    const escapedMarker = choiceMarker?.replaceAll("'", "''");
    const visibleChoice = escapedMarker === undefined ? '' : `,
      strpos(to_jsonb(pending)::text, '${escapedMarker}') > 0 AS "choiceVisible"`;
    const sql = await database!.sql('happier', `
      SELECT coalesce(json_agg(answer), '[]'::json)::text
      FROM (
        SELECT status, "deliveryState", "discardedReason", content->>'t' AS envelope${visibleChoice}
        FROM "SessionPendingMessage" AS pending
        WHERE "sessionId" = '${escapedSessionId}' AND "requestedAction"->>'kind' = 'respond_to_agent'
      ) AS answer;
    `);
    return z.array(z.object({
      status: z.string(), deliveryState: z.string().nullable(), discardedReason: z.string().nullable(), envelope: z.string(),
      choiceVisible: z.boolean().optional(),
    })).parse(JSON.parse(sql));
  }

  async function answerJourney(answer: AnswerCase, delivery: 'awake' | 'recover' | 'stop' | 'restart') {
    const fixture = home!;
    const { sessionId, prompt } = await startOpenRequest(answer);
    const sleepDaemon = delivery !== 'awake';
    const residue = `answer-survives-${answer.kind}-${randomUUID()}`;
    const queuedPrompt = delivery === 'recover' ? `ordinary compose waits for native answer ${randomUUID()}` : undefined;
    const ui = await connectOwnerApp();
    let page: Awaited<ReturnType<typeof ui.openSession>> | undefined;
    let uiClosed = false;
    let primaryFailure: unknown;
    let released = false;
    let gate: ReturnType<typeof holdDaemonIngress> | undefined;
    let editingDevice: SocketCollector | undefined;
    try {
      await waitFor(() => ui.isAccountReady() && ui.isMachineActive(machine.target.machineId), {
        timeoutMs: 60_000,
        context: 'the App observes the awake daemon before answering',
      });
      page = await ui.openSession(sessionId);
      const actionContext = {
        surface: 'ui' as const,
        authority: 'present_user' as const,
        actionCaller: { kind: 'host' as const },
        serverId: ui.serverId,
        serverIdentityId: fixture.serverId,
        actionRequestId: randomUUID(),
        defaultSessionId: sessionId,
      };
      const requests = async (client = ui) => {
        const current = await client.execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId }, { ...actionContext, serverId: client.serverId });
        expect(current, JSON.stringify(current)).toMatchObject({ ok: true });
        if (!current.ok) throw new Error(`Session status refused: ${current.errorCode}`);
        return SessionStatusResultSchema.parse(current.result).pendingRequests ?? [];
      };
      const requestKind = answer.kind === 'permission' ? 'permission' : 'user_action';
      await waitFor(async () => (await requests()).some(item => item.kind === requestKind), {
        timeoutMs: 60_000,
        context: `Home presents the native ${answer.kind} request`,
      });
      const request = (await requests()).find(item => item.kind === requestKind);
      if (!request) throw new Error(`The presented ${answer.kind} request disappeared`);
      const native = (await nativeHistory()).find(entry => entry.event === 'prompt' && entry.text?.includes(prompt));
      if (!native?.sessionId) throw new Error('The native OpenCode request has no live Session');

      if (queuedPrompt) {
        const queued = await ui.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
          sessionId, message: queuedPrompt, requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none',
        }, { ...actionContext, actionRequestId: randomUUID() });
        expect(queued, JSON.stringify(queued)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect((await nativeHistory()).some(entry => entry.event === 'prompt'
          && entry.sessionId === native.sessionId && entry.text?.includes(queuedPrompt))).toBe(false);
      }

      if (sleepDaemon) {
        gate = holdDaemonIngress();
        guestIngress!.dropConnections();
        await waitFor(() => ingressGateReached, {
          timeoutMs: 60_000,
          context: 'the live daemon reconnect is held at the external transport boundary',
        });
        await waitFor(() => !ui.isMachineActive(machine.target.machineId), {
          timeoutMs: 60_000,
          context: 'Home reports the daemon offline while its native request remains live',
        });
        expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toHaveLength(0);
        if (queuedPrompt && accountMode === 'e2ee' && answer.decision === 'allow') {
          // This device keeps the real presence hold after the answering App closes.
          editingDevice = createUserScopedSocketCollector(fixture.server.baseUrl, owner.auth.token, {
            autoReconnect: false, declareCurrentAccountStoredContentCompatibility: true,
          });
          editingDevice.connect();
          await waitFor(() => editingDevice!.isConnected(), {
            timeoutMs: 60_000, context: 'the separate editing device connects to Home',
          });
          const hold = { sessionId, holdId: `answer-survives-edit-${randomUUID()}` };
          const admission = await editingDevice.emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, {
            v: 1, sessionIds: [], pendingMessageEdits: [hold],
          });
          expect(SessionHumanPresenceVisibleReplaceResultV1Schema.parse(admission))
            .toMatchObject({ ok: true, admittedPendingMessageEdits: [hold] });
        }
      }

      const accepted = answer.kind === 'permission'
        ? await ui.executeConfirmed(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
          sessionId,
          requestId: request.requestId,
          turnId: request.turnId,
          decision: answer.decision,
          reason: residue,
        }, actionContext)
        : await ui.executeConfirmed(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
          sessionId,
          requestId: request.requestId,
          turnId: request.turnId,
          answers: [{ question: questionArguments.parse(request.arguments).questions[0].id, values: [], freeText: residue }],
        }, actionContext);
      // This is the real Home receipt. It must arrive while the guest transport is still held.
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true });
      if (sleepDaemon) {
        expect(await readRetainedAnswer(sessionId, residue)).toEqual([
          { status: 'queued', deliveryState: null, discardedReason: null, envelope, choiceVisible: accountMode === 'plain' },
        ]);
        expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toHaveLength(0);
      } else {
        expect(await readRetainedAnswer(sessionId)).toEqual([]);
      }
      expect(page.text()).not.toContain(residue);

      page.close();
      page = undefined;
      await ui.close();
      uiClosed = true;
      if (delivery === 'stop') {
        const { httpPort, controlToken } = machine.daemon.state;
        const stopped = await daemonControlPostJson<{ status: string }>({
          port: httpPort, controlToken, path: '/stop-session', body: { sessionId },
        });
        expect(stopped).toMatchObject({ status: 200, data: { status: 'stopped' } });
      }
      if (delivery === 'restart') {
        const runnerPid = await readTrackedRunnerPid({ daemon: machine.daemon.state, sessionId });
        await machine.restart(async () => {
          process.kill(runnerPid, 'SIGKILL');
          gate!.release();
          released = true;
        });
      } else if (gate) {
        gate.release();
        released = true;
      }

      if (delivery === 'stop' || delivery === 'restart') {
        const reopened = await connectOwnerApp();
        let reopenFailed = false;
        try {
          await waitFor(() => reopened.isAccountReady() && reopened.isMachineActive(machine.target.machineId), {
            timeoutMs: 60_000,
            context: 'the computer is reachable again after Stop or restart',
          });
          await waitFor(async () => (await readRetainedAnswer(sessionId)).some(row => row.status === 'discarded'), {
            timeoutMs: 60_000,
            context: 'the ended answer is settled automatically',
          });
          expect(await readRetainedAnswer(sessionId)).toEqual([
            { status: 'discarded', discardedReason: 'permission_request_not_found', deliveryState: null, envelope },
          ]);
          expect(await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).toMatchObject({ active: false });
          const { httpPort, controlToken } = machine.daemon.state;
          const listed = await daemonControlPostJson<{ children: Array<{ happySessionId: string }> }>({
            port: httpPort, controlToken, path: '/list',
          });
          expect(listed.status).toBe(200);
          expect(listed.data?.children.some(child => child.happySessionId === sessionId)).toBe(false);
          expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toEqual([]);
          if (delivery === 'restart') {
            const resumed = await reopened.executeConfirmed(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, {
              ...actionContext, serverId: reopened.serverId, actionRequestId: randomUUID(),
            });
            expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
            const nextPrompt = `${answer.prompt} after restart ${randomUUID()}`;
            expect(await reopened.submitSessionMessage(sessionId, nextPrompt)).toMatchObject({ type: 'success', persistence: 'pending' });
            await waitFor(async () => (await requests(reopened)).some(item => item.kind === requestKind && item.turnId !== request.turnId), {
              timeoutMs: 60_000,
              context: 'the restarted Session presents a new turn with its own native question',
            });
            const nextRequest = (await requests(reopened)).find(item => item.kind === requestKind && item.turnId !== request.turnId);
            const restartedNative = (await nativeHistory()).find(entry => entry.event === 'prompt' && entry.text?.includes(nextPrompt));
            expect(restartedNative?.port).toBeDefined();
            expect(restartedNative?.port).not.toBe(native.port);
            expect(nextRequest?.requestId).toBe(request.requestId);
            expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.port === restartedNative?.port)).toEqual([]);
            const currentChoice = await reopened.executeConfirmed(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
              sessionId, requestId: nextRequest!.requestId, turnId: nextRequest!.turnId,
              answers: [{ question: questionArguments.parse(nextRequest!.arguments).questions[0].id, values: [], freeText: `new-choice-${randomUUID()}` }],
            }, { ...actionContext, serverId: reopened.serverId, actionRequestId: randomUUID() });
            expect(currentChoice, JSON.stringify(currentChoice)).toMatchObject({ ok: true });
            expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.port === restartedNative?.port)).toHaveLength(1);
          }
        } catch (error) {
          reopenFailed = true;
          throw error;
        } finally {
          try { await reopened.close(); } catch (error) {
            if (reopenFailed) console.error('Reopened App cleanup failed', error);
            else throw error;
          }
        }
        return;
      }

      await waitFor(async () => (await nativeHistory()).some(entry => entry.event === 'request response' && entry.sessionId === native.sessionId), {
        timeoutMs: 60_000,
        context: 'the still-running native provider receives the Home-accepted answer after the App closes',
      });
      const replies = (await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId);
      expect(replies).toHaveLength(1);
      if (answer.expectedNativeReply) expect(replies[0]).toMatchObject({ reply: answer.expectedNativeReply });
      await waitFor(async () => (await nativeHistory()).some(entry => entry.event === 'answer'
        && entry.sessionId === native.sessionId && (answer.kind === 'permission' || entry.text === `Chosen ${residue}`)), {
        timeoutMs: 60_000,
        context: 'the native provider completes after its delayed answer',
      });
      if (queuedPrompt) {
        if (editingDevice) {
          expect((await nativeHistory()).some(entry => entry.event === 'prompt'
            && entry.sessionId === native.sessionId && entry.text?.includes(queuedPrompt))).toBe(false);
          const releaseEdit = await editingDevice.emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, {
            v: 1, sessionIds: [], pendingMessageEdits: [],
          });
          expect(SessionHumanPresenceVisibleReplaceResultV1Schema.parse(releaseEdit))
            .toMatchObject({ ok: true, admittedPendingMessageEdits: [] });
        }
        const isQueuedPrompt = (entry: NativeRecord) => entry.event === 'prompt'
          && entry.sessionId === native.sessionId && entry.text?.includes(queuedPrompt);
        await waitFor(async () => (await nativeHistory()).some(isQueuedPrompt), {
          timeoutMs: 60_000,
          context: 'the ordinary compose stays queued until the native answer reaches the provider',
        });
        const events = await nativeHistory();
        const responseIndex = events.findIndex(entry => entry.event === 'request response' && entry.sessionId === native.sessionId);
        expect(responseIndex).toBeGreaterThanOrEqual(0);
        expect(events.findIndex(isQueuedPrompt)).toBeGreaterThan(responseIndex);
      }
    } catch (error) {
      primaryFailure = error;
      throw error;
    } finally {
      const cleanupFailures: unknown[] = [];
      if (!released) {
        try { gate?.release(); } catch (error) { cleanupFailures.push(error); }
      }
      try { editingDevice?.close(); } catch (error) { cleanupFailures.push(error); }
      try { page?.close(); } catch (error) { cleanupFailures.push(error); }
      if (!uiClosed) try { await ui.close(); } catch (error) { cleanupFailures.push(error); }
      try { await owner.executeAsPerson(SESSION_STOP_ACTION_ID_V1, { sessionId }); } catch (error) { cleanupFailures.push(error); }
      if (cleanupFailures.length) {
        if (primaryFailure) console.error('answer-survives transport cleanup failures', cleanupFailures);
        else throw new AggregateError(cleanupFailures, 'Answer-survives transport cleanup failed');
      }
    }
  }

  async function conflictingAppAnswersJourney() {
    const fixture = home!;
    const { sessionId, prompt } = await startOpenRequest(answers[0]);
    let firstApp: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
    let secondApp: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
    let gate: ReturnType<typeof holdDaemonIngress> | undefined;
    let released = false;
    let primaryFailure: unknown;
    try {
      // The headless UI testkit owns one in-process App runtime. Closing this freshly
      // mounted App before mounting the next gives each answer a separate real App
      // lifecycle, socket, and Action client without faking the Action boundary.
      firstApp = await connectOwnerApp();
      await waitFor(() => firstApp!.isAccountReady() && firstApp!.isMachineActive(machine.target.machineId), {
        timeoutMs: 60_000,
        context: 'the first App device is ready to answer',
      });
      const firstContext = {
        surface: 'ui' as const,
        authority: 'present_user' as const,
        actionCaller: { kind: 'host' as const },
        serverId: firstApp.serverId,
        serverIdentityId: fixture.serverId,
        actionRequestId: randomUUID(),
        defaultSessionId: sessionId,
      };
      const readPermission = async () => {
        const pending = await firstApp!.execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId }, firstContext);
        if (!pending.ok) throw new Error(`The first App could not read the pending request: ${pending.errorCode}`);
        return SessionStatusResultSchema.parse(pending.result).pendingRequests?.find(item => item.kind === 'permission');
      };
      await waitFor(async () => !!await readPermission(), {
        timeoutMs: 60_000,
        context: 'the first App sees the held native permission before losing the daemon connection',
      });
      const request = await readPermission();
      if (!request) throw new Error('The first App did not receive the native permission request');
      const native = (await nativeHistory()).find(entry => entry.event === 'prompt' && entry.text?.includes(prompt));
      if (!native?.sessionId) throw new Error('The contested native permission has no live Session');

      gate = holdDaemonIngress();
      guestIngress!.dropConnections();
      await waitFor(() => ingressGateReached, {
        timeoutMs: 60_000,
        context: 'the live daemon reconnect is held before either App answers',
      });
      await waitFor(() => !firstApp!.isMachineActive(machine.target.machineId), {
        timeoutMs: 60_000,
        context: 'the first App sees the daemon offline while Home retains the native request',
      });
      const first = await firstApp.executeConfirmed(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
        sessionId, requestId: request.requestId, turnId: request.turnId, decision: 'allow', reason: `first-device-${randomUUID()}`,
      }, firstContext);
      // This is the first Home receipt. The provider cannot receive it before recovery.
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true });
      expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toHaveLength(0);
      await firstApp.close();
      firstApp = undefined;

      secondApp = await connectOwnerApp();
      await waitFor(() => secondApp!.isAccountReady(), {
        timeoutMs: 60_000,
        context: 'the second independent App device is ready',
      });
      const second = await secondApp.executeConfirmed(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
        sessionId, requestId: request.requestId, turnId: request.turnId, decision: 'deny', reason: `second-device-${randomUUID()}`,
      }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: secondApp.serverId,
        serverIdentityId: fixture.serverId, actionRequestId: randomUUID(), defaultSessionId: sessionId,
      });
      // This is a separate Home receipt for the same admitted request. Native ownership resolves it after recovery.
      expect(second, JSON.stringify(second)).toMatchObject({ ok: true });
      expect(await readRetainedAnswer(sessionId)).toHaveLength(2);
      expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toHaveLength(0);
      await secondApp.close();
      secondApp = undefined;

      gate.release();
      released = true;
      await waitFor(async () => (await nativeHistory()).some(entry => entry.event === 'request response' && entry.sessionId === native.sessionId), {
        timeoutMs: 60_000,
        context: 'the first Home-committed answer reaches the native provider after both Apps close',
      });
      await waitFor(async () => (await readRetainedAnswer(sessionId)).every(row => row.status !== 'queued'), {
        timeoutMs: 60_000,
        context: 'the losing answer is settled before verifying the native reply count',
      });
      expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId))
        .toEqual([expect.objectContaining({ reply: 'once' })]);
    } catch (error) {
      primaryFailure = error;
      throw error;
    } finally {
      const cleanupFailures: unknown[] = [];
      if (!released) try { gate?.release(); } catch (error) { cleanupFailures.push(error); }
      if (firstApp) try { await firstApp.close(); } catch (error) { cleanupFailures.push(error); }
      if (secondApp) try { await secondApp.close(); } catch (error) { cleanupFailures.push(error); }
      try { await owner.executeAsPerson(SESSION_STOP_ACTION_ID_V1, { sessionId }); } catch (error) { cleanupFailures.push(error); }
      if (cleanupFailures.length) {
        if (primaryFailure) console.error('conflicting App answer cleanup failures', cleanupFailures);
        else throw new AggregateError(cleanupFailures, 'Conflicting App answer cleanup failed');
      }
    }
  }

  async function sharedEditorAnswerJourney() {
    const fixture = home!;
    const { baseUrl } = fixture.server;
    const guest = await fixture.createAccount('answer-survives-guest');
    const [ownerId, guestId] = await Promise.all([owner, guest].map(person => fetchAccountId(baseUrl, person.auth.token)));
    await Promise.all([
      setUsername(baseUrl, owner.auth.token, 'answer_survives_owner'),
      setUsername(baseUrl, guest.auth.token, 'answer_survives_guest'),
    ]);
    await addFriend(baseUrl, owner.auth.token, guestId);
    await addFriend(baseUrl, guest.auth.token, ownerId);
    const { sessionId, prompt } = await startOpenRequest(answers[0]);
    let gate: ReturnType<typeof holdDaemonIngress> | undefined;
    let primaryFailure: unknown;
    try {
      const grant = (canApprovePermissions: boolean) => owner.executeAsPerson('session.access.grant.set', {
        sessionId, subject: { kind: 'account', accountId: guestId }, accessLevel: 'edit', canApprovePermissions,
      });
      expect(await grant(false)).toMatchObject({ ok: true });
      const request = await owner.withPersonActionClient(async execute => {
        const readRequest = async () => {
          const status = await execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId });
          if (!status.ok) throw new Error(`Session status refused: ${status.errorCode}`);
          return SessionStatusResultSchema.parse(status.result).pendingRequests?.find(item => item.kind === 'permission');
        };
        await waitFor(async () => !!await readRequest(), { timeoutMs: 60_000, context: 'the owner sees the pending permission' });
        return (await readRequest())!;
      });
      const native = (await nativeHistory()).find(entry => entry.event === 'prompt' && entry.text?.includes(prompt));
      if (!native?.sessionId) throw new Error('The shared native permission has no live Session');
      gate = holdDaemonIngress();
      guestIngress!.dropConnections();
      await waitFor(() => ingressGateReached, { timeoutMs: 60_000, context: 'the guest connection is held before the shared answer' });

      const reply = (decision: 'allow' | 'deny') => guest.withPersonActionClient(execute => execute(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
        sessionId, requestId: request.requestId, turnId: request.turnId, decision,
      }), { confirmation: 'direct' });
      const refused = await reply('deny');
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
      expect(await readRetainedAnswer(sessionId)).toEqual([]);
      expect(await grant(true)).toMatchObject({ ok: true });
      const accepted = await reply('allow');
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true });
      expect(await readRetainedAnswer(sessionId)).toHaveLength(1);
      gate.release();
      await waitFor(async () => (await nativeHistory()).some(entry => entry.event === 'request response'
        && entry.sessionId === native.sessionId), { timeoutMs: 60_000, context: 'the delegated answer reaches the native provider' });
      expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId))
        .toEqual([expect.objectContaining({ reply: 'once' })]);
    } catch (error) {
      primaryFailure = error;
      throw error;
    } finally {
      gate?.release();
      try { await owner.executeAsPerson(SESSION_STOP_ACTION_ID_V1, { sessionId }); } catch (error) {
        if (primaryFailure) console.error('shared answer cleanup failed', error);
        else throw error;
      }
    }
  }

  it('keeps the existing direct Allow-once response awake', async () => {
    await answerJourney(answers[0], 'awake');
  }, 180_000);

  if (accountMode === 'plain') {
    it('retains a native question answer in the plain envelope', async () => {
      await answerJourney(answers[2], 'recover');
    }, 180_000);
    return;
  }

  it.each(answers)('Home retains $label after the App closes while daemon transport sleeps', async answer => {
    await answerJourney(answer, 'recover');
  }, 180_000);

  it('keeps the Session stopped after a previously accepted answer and reconnect', async () => {
    await answerJourney(answers[0], 'stop');
  }, 180_000);

  it('retires the answer from the previous turn and leaves a reused native request ID open after Session restart', async () => {
    await answerJourney(answers[2], 'restart');
  }, 240_000);

  it('applies only the first Home-committed answer from independent App devices after recovery', async () => {
    await conflictingAppAnswersJourney();
  }, 180_000);

  it('refuses a shared editor until the owner delegates approval', sharedEditorAnswerJourney, 180_000);
});
