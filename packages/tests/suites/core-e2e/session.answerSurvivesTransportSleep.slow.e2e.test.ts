import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { installPersonFirstUseAnswerBoundary, connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import {
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_OPEN_ACTION_ID_V1,
  SESSION_PENDING_WITHDRAW_ACTION_ID_V1,
  SESSION_PERMISSION_RESPOND_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STATUS_GET_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/rpc/socketTransport';
import { SessionPendingWithdrawResultV1Schema } from '@happier-dev/protocol/sessions/control/pendingWithdrawV1';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import {
  SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT,
  SessionHumanPresenceVisibleReplaceResultV1Schema,
} from '@happier-dev/protocol/sessions/presence/sessionHumanPresenceV1';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { resolveDaemonStartupPhaseTimeoutMs } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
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
const daemonReplacementPhaseTimeoutMs = resolveDaemonStartupPhaseTimeoutMs(process.env, undefined);
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
const connectedServices = { v: 2, bindingsByServiceId: {} } as const;
const questionArguments = z.object({
  questions: z.tuple([z.object({ id: z.string(), options: z.array(z.object({ id: z.string(), label: z.string() })), allowCustom: z.boolean().optional() })]),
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
  let interruptDelivery: Parameters<typeof startHttpRequestRecordingProxy>[0]['disconnectBeforeWebSocketMessage'];

  beforeAll(async () => {
    const testDir = run.testDir(`home-${accountMode}`);
    bin = join(testDir, 'bin');
    await mkdir(bin, { recursive: true });
    await writeOpenCodeResponsesBoundary(bin, {
      echo: true,
      asks: { words: 'open question', question: 'Which colour?', options: ['Blue', 'Green'] },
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
      disconnectBeforeWebSocketMessage: (...args) => interruptDelivery?.(...args) ?? false,
      beforeForwardUpgrade: async () => {
        const gate = ingressGate;
        if (!gate) return;
        ingressGateReached = true;
        await gate.released;
      },
    });
    owner = await home.createAccount('answer-survives-owner', accountMode === 'plain' ? { encryptionMode: 'plain' } : {});
    machine = await home.enrollDaemon(owner, { preserveRuntimeOnRestart: true, env: {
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

  async function homeSeesMachineActive() {
    const census = await fetchJson<Array<{ id: string; active?: boolean }>>(`${home!.server.baseUrl}/v1/machines`, {
      headers: {
        Authorization: `Bearer ${owner.auth.token}`,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
      },
      timeoutMs: 5_000,
    });
    return census.status === 200 && census.data.some(entry => entry.id === machine.target.machineId && entry.active === true);
  }

  async function startOpenRequest(answer: AnswerCase) {
    const fixture = home!;
    // A Session can reconnect before the Machine is ready to start another Session.
    await waitFor(homeSeesMachineActive, {
      timeoutMs: 60_000, intervalMs: 250, context: 'Home sees the fixture Machine online before Session spawn',
    });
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

  async function readDisplayedCreationTime(client: Awaited<ReturnType<typeof connectUiPersonActionClient>>, sessionId: string,
    request: Readonly<{ requestId: string; turnId?: string }>): Promise<number> {
    let createdAt: number | undefined;
    await waitFor(() => {
      const shown = client.readSessionAgentState(sessionId)?.requests?.[request.requestId];
      if (!shown || shown.turnId !== request.turnId) return false;
      createdAt = shown.createdAt ?? undefined;
      return typeof createdAt === 'number';
    }, { timeoutMs: 60_000, context: 'the App projects the exact native request creation time' });
    if (createdAt === undefined) throw new Error('The App lacks the native request creation time');
    return createdAt;
  }

  async function answerJourney(answer: AnswerCase, delivery: 'awake' | 'recover' | 'inactive' | 'stop' | 'local-stop' | 'local-stop-withdraw' | 'restart' | 'lost' | 'before-vendor' | 'after-vendor') {
    const fixture = home!;
    const { sessionId, prompt } = await startOpenRequest(answer).catch((cause: unknown) => {
      throw new Error('Could not start the fixture Session', { cause });
    });
    const locallyStopped = delivery === 'local-stop' || delivery === 'local-stop-withdraw';
    const resumes = delivery === 'restart' || delivery === 'local-stop';
    const cut = delivery === 'before-vendor' || delivery === 'after-vendor';
    const sleepDaemon = delivery !== 'awake' && !cut;
    // Read as a message after a restart, these words make the native provider ask its question again.
    const residue = `${resumes ? 'open question again: ' : ''}answer-survives-${answer.kind}-${randomUUID()}`;
    const queuedPrompt = delivery === 'recover' ? `ordinary compose waits for native answer ${randomUUID()}` : undefined;
    const ui = await connectOwnerApp().catch((cause: unknown) => {
      throw new Error('Could not connect the answering App', { cause });
    });
    let page: Awaited<ReturnType<typeof ui.openSession>> | undefined;
    let uiClosed = false;
    let primaryFailure: unknown;
    let stage = 'opening the native request';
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
      const requestCreatedAt = await readDisplayedCreationTime(ui, sessionId, request);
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

      stage = 'preparing the transport and sending the answer';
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
        if (delivery === 'inactive') {
          await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).active === false, {
            timeoutMs: 240_000,
            context: 'the computer stays away until Home also reads its Session as inactive',
          });
        }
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

      const sendAnswer = () => answer.kind === 'permission'
        ? ui.executeConfirmed(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
          sessionId,
          requestId: request.requestId,
          turnId: request.turnId,
          requestCreatedAt,
          decision: answer.decision,
          reason: residue,
        }, actionContext)
        : ui.executeConfirmed(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
          sessionId,
          requestId: request.requestId,
          turnId: request.turnId,
          requestCreatedAt,
          answers: [{ question: questionArguments.parse(request.arguments).questions[0].id, values: [], freeText: residue }],
        }, actionContext);
      let cutConnection = false;
      let matching: { ack: string; connection: object } | undefined;
      if (cut) {
        const method = answer.kind === 'permission' ? SESSION_PERMISSION_RESPOND_ACTION_ID_V1 : SESSION_USER_ACTION_ANSWER_ACTION_ID_V1;
        interruptDelivery = (direction, packet, connection) => {
          if (cutConnection) return false;
          if (direction === 'toGuest' && packet.includes(`"${SOCKET_RPC_EVENTS.REQUEST}"`) && packet.includes(`"${sessionId}:${method}"`)) {
            const ack = /^42(\d+)\[/.exec(packet)?.[1];
            if (ack) matching = { ack, connection };
            if (delivery !== 'before-vendor') return false;
          } else if (direction !== 'fromGuest' || !matching || matching.connection !== connection
            || !packet.startsWith(`43${matching.ack}[`)) {
            return false;
          }
          gate = holdDaemonIngress();
          cutConnection = true;
          return true;
        };
      }
      const verifyHomeReceipt = async () => {
        const accepted = await sendAnswer();
        // This is the real Home receipt. It must arrive while the guest transport is still held.
        expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true });
        if (cut) {
          expect(cutConnection, 'Home first submitted the answer to the live Session connection').toBe(true);
          expect(accepted).toMatchObject({ ok: true, result: { pendingAnswerLocalId: expect.any(String) } });
          expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId))
            .toHaveLength(delivery === 'before-vendor' ? 0 : 1);
        }
        if (sleepDaemon || cut) {
          expect(await readRetainedAnswer(sessionId, residue)).toEqual([
            { status: 'queued', deliveryState: null, discardedReason: null, envelope, choiceVisible: accountMode === 'plain' },
          ]);
          if (sleepDaemon) expect((await nativeHistory()).filter(entry => entry.event === 'request response'
            && entry.sessionId === native.sessionId)).toHaveLength(0);
        } else {
          expect(await readRetainedAnswer(sessionId)).toEqual([]);
        }
        // Check the held interval, before releasing the connection to the Session.
        if (delivery !== 'after-vendor') expect(page!.text()).not.toContain(residue);
      };
      if (cut) {
        const runnerPid = await readTrackedRunnerPid({ daemon: machine.daemon.state, sessionId });
        let receiptFailure: { cause: unknown } | undefined;
        try {
          await machine.restart(async () => {
            try {
              process.kill(runnerPid, 0);
              await verifyHomeReceipt();
            } catch (error) {
              // Restore the shared fixture before reporting a failed receipt assertion.
              receiptFailure = { cause: error };
            } finally {
              gate?.release();
              released = true;
            }
          });
        } catch (error) {
          if (!receiptFailure) throw error;
          console.error('Daemon replacement failed after the receipt assertion', error);
        }
        if (receiptFailure) throw receiptFailure.cause;
      } else if (delivery !== 'lost') {
        await verifyHomeReceipt();
      }
      stage = 'reconnecting after the Home receipt';
      page.close();
      page = undefined;
      await ui.close();
      uiClosed = true;
      if (locallyStopped) {
        const { httpPort, controlToken } = machine.daemon.state;
        const stopped = await daemonControlPostJson<{ status: string }>({
          port: httpPort, controlToken, path: '/stop-session', body: { sessionId },
        });
        expect(stopped).toMatchObject({ status: 200, data: { status: 'stopped' } });
      }
      if (delivery === 'stop') {
        // Home can reach the machine over its control socket while the Session cannot take the kept answer.
        interruptDelivery = (direction, packet) => direction === 'fromGuest' && packet.startsWith('40')
          && packet.includes('"clientType":"session-scoped"') && packet.includes(`"sessionId":${JSON.stringify(sessionId)}`);
      }
      if (delivery === 'restart' || delivery === 'lost') {
        const runnerPid = await readTrackedRunnerPid({ daemon: machine.daemon.state, sessionId });
        await machine.restart(async () => {
          process.kill(runnerPid, 'SIGKILL');
          gate!.release();
          released = true;
        });
      } else if (gate && !released) {
        gate.release();
        released = true;
      }

      if (delivery === 'stop' || locallyStopped || resumes || delivery === 'lost') {
        const reopened = await connectOwnerApp();
        let reopenFailed = false;
        try {
          await waitFor(async () => reopened.isAccountReady() && await homeSeesMachineActive(), {
            timeoutMs: 60_000, intervalMs: 250,
            context: 'the App account is ready and Home sees the computer after Stop or restart',
          });
          const kept = { status: 'queued', deliveryState: null, discardedReason: null, envelope };
          const ended = { ...kept, status: 'discarded', discardedReason: 'permission_request_not_found' };
          if (delivery === 'stop') {
            await waitFor(() => reopened.isMachineControlReady(machine.target.machineId), {
              timeoutMs: 60_000, context: 'the App can Stop the Session through Home',
            });
            expect(await readRetainedAnswer(sessionId)).toEqual([kept]);
            const stopped = await reopened.executeConfirmed(SESSION_STOP_ACTION_ID_V1, { sessionId }, {
              ...actionContext, serverId: reopened.serverId, actionRequestId: randomUUID(),
            });
            expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: { sessionId, stopped: true } });
            await waitFor(async () => (await readRetainedAnswer(sessionId)).some(row => row.status === 'discarded'), {
              timeoutMs: 60_000,
              context: 'the ended answer is settled automatically',
            });
            expect(await readRetainedAnswer(sessionId)).toEqual([ended]);
          } else if (locallyStopped) {
            await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).active === false, {
              timeoutMs: 60_000, context: 'Home learns that the Session stopped on its own computer',
            });
            expect(await readRetainedAnswer(sessionId)).toEqual([kept]);
          } else {
            await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).latestTurnStatus === 'failed', {
              timeoutMs: 60_000, intervalMs: 250,
              context: 'Home learns that the Session lost its process',
            });
            expect(await readRetainedAnswer(sessionId)).toEqual(delivery === 'restart' ? [kept] : []);
          }
          expect(await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).toMatchObject({ active: false });
          const { httpPort, controlToken } = machine.daemon.state;
          const listed = await daemonControlPostJson<{ children: Array<{ happySessionId: string }> }>({
            port: httpPort, controlToken, path: '/list',
          });
          expect(listed.status).toBe(200);
          expect(listed.data?.children.some(child => child.happySessionId === sessionId)).toBe(false);
          expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toEqual([]);
          if (delivery === 'lost') {
            // The question is still open in the App, takes an answer, and only Archive ends it.
            const lost = await reopened.openSession(sessionId);
            try {
              await waitFor(async () => (await lost.questions()).some(question => question.id === request.requestId), {
                timeoutMs: 60_000, context: 'the App still offers the question of the lost process',
              });
            } finally { lost.close(); }
            const given = await reopened.executeConfirmed(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
              sessionId, requestId: request.requestId, turnId: request.turnId, requestCreatedAt,
              answers: [{ question: questionArguments.parse(request.arguments).questions[0].id, values: [], freeText: residue }],
            }, { ...actionContext, serverId: reopened.serverId, actionRequestId: randomUUID() });
            expect(given, JSON.stringify(given)).toMatchObject({ ok: true, result: { pendingAnswerLocalId: expect.any(String) } });
            expect(await readRetainedAnswer(sessionId)).toEqual([kept]);
            const archived = await owner.executeAsPerson('session.archive', { sessionId });
            expect(archived, JSON.stringify(archived)).toMatchObject({ ok: true });
            expect(await readRetainedAnswer(sessionId)).toEqual([ended]);
            expect((await nativeHistory()).some(entry => entry.event === 'prompt' && entry.text?.includes(residue))).toBe(false);
          }
          if (locallyStopped) {
            const stoppedPage = await reopened.openSession(sessionId);
            try {
              const answeredRequest = { id: request.requestId, turnId: request.turnId, createdAt: requestCreatedAt };
              await Promise.all([stoppedPage.readAgain(), stoppedPage.readPending()]);
              const waiting = () => stoppedPage.keptAnswerId(answeredRequest);
              await waitFor(async () => (await waiting()) !== null, {
                timeoutMs: 60_000, context: 'the reopened App reads the kept answer while the Session is stopped',
              });
              const localId = await waiting();
              const rendered = await stoppedPage.renderKeptAnswer(answeredRequest);
              expect.soft(rendered.waiting, JSON.stringify(rendered)).toBe(true);
              expect.soft(rendered.text).toContain(residue);
              if (!localId) throw new Error('The kept answer lost its Home receipt');
              if (delivery === 'local-stop-withdraw') {
                const withdrawn = await reopened.executeConfirmed(SESSION_PENDING_WITHDRAW_ACTION_ID_V1, {
                  sessionId, localId,
                }, { ...actionContext, serverId: reopened.serverId, actionRequestId: randomUUID() });
                expect(withdrawn, JSON.stringify(withdrawn)).toMatchObject({ ok: true });
                if (!withdrawn.ok) throw new Error(`Withdraw refused: ${withdrawn.errorCode}`);
                expect(SessionPendingWithdrawResultV1Schema.parse(withdrawn.result)).toEqual({ outcome: 'removed' });
                await waitFor(async () => (await waiting()) === null, {
                  timeoutMs: 60_000, context: 'the App removes the withdrawn answer while the Session remains stopped',
                });
                expect(await readRetainedAnswer(sessionId)).toEqual([{ ...ended, discardedReason: 'cancelled' }]);
                expect((await stoppedPage.renderKeptAnswer(answeredRequest)).waiting).toBe(false);
                expect(await stoppedPage.status()).toMatchObject({ active: false });
              }
            } finally { stoppedPage.close(); }
          }
          if (resumes) {
            const resumed = await reopened.executeConfirmed(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, {
              ...actionContext, serverId: reopened.serverId, actionRequestId: randomUUID(),
            });
            expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
            await waitFor(async () => (await readRetainedAnswer(sessionId)).some(row => row.status === 'discarded'), {
              timeoutMs: 60_000, context: 'the resumed runner settles the kept answer at Home',
            });
            expect(await readRetainedAnswer(sessionId)).toEqual([{ ...ended, discardedReason: 'native_answer_applied' }]);
            const arrived = async () => (await nativeHistory()).filter(entry => entry.event === 'prompt' && entry.text?.includes(residue));
            await waitFor(async () => (await arrived()).length > 0, {
              timeoutMs: 60_000,
              context: 'the resumed Agent gets the kept words as a message',
            });
            const [message] = await arrived();
            expect(message.port).not.toBe(native.port);
            expect(message.text).toContain('Which colour?');
            await waitFor(async () => (await requests(reopened)).some(item => item.kind === requestKind), {
              timeoutMs: 60_000,
              context: 'the resumed Agent asks the same question again',
            });
            const open = (await requests(reopened)).filter(item => item.kind === requestKind);
            expect(open).toHaveLength(1);
            expect(open[0]!.requestId).not.toBe(request.requestId);
            // The kept words answered the old question only; the new one waits for its own answer.
            const repliesAfterRestart = async () => (await nativeHistory()).filter(entry =>
              entry.event === 'request response' && entry.port === message.port);
            expect(await repliesAfterRestart()).toEqual([]);
            // The App learns a request's creation time from the Session a person has open.
            const asked = await reopened.openSession(sessionId);
            const newCreatedAt = await readDisplayedCreationTime(reopened, sessionId, open[0]!).finally(() => asked.close());
            const currentChoice = await reopened.executeConfirmed(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
              sessionId, requestId: open[0]!.requestId, turnId: open[0]!.turnId,
              requestCreatedAt: newCreatedAt,
              answers: [{ question: questionArguments.parse(open[0]!.arguments).questions[0].id, values: [], freeText: `new-choice-${randomUUID()}` }],
            }, { ...actionContext, serverId: reopened.serverId, actionRequestId: randomUUID() });
            expect(currentChoice, JSON.stringify(currentChoice)).toMatchObject({ ok: true });
            await waitFor(async () => (await repliesAfterRestart()).length > 0, {
              timeoutMs: 60_000,
              context: 'the new native provider receives the answer for its own request after restart',
            });
            expect(await repliesAfterRestart()).toHaveLength(1);
            expect(await arrived()).toHaveLength(1);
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

      try {
        await waitFor(async () => (await nativeHistory()).some(entry => entry.event === 'request response' && entry.sessionId === native.sessionId), {
          timeoutMs: 60_000,
          context: 'the still-running native provider receives the Home-accepted answer after the App closes',
        });
      } catch (error) {
        const [kept] = await Promise.allSettled([readRetainedAnswer(sessionId)]);
        console.error('Provider receipt not observed', { accountMode, delivery, kind: answer.kind, kept });
        throw error;
      }
      const replies = (await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId);
      expect(replies).toHaveLength(1);
      if (answer.expectedNativeReply) expect(replies[0]).toMatchObject({ reply: answer.expectedNativeReply });
      await waitFor(async () => (await nativeHistory()).some(entry => entry.event === 'answer'
        && entry.sessionId === native.sessionId && (answer.kind === 'permission' || entry.text === `Chosen ${residue}`)), {
        timeoutMs: 60_000,
        context: 'the native provider completes after its delayed answer',
      });
      if (cut) {
        await waitFor(async () => (await readRetainedAnswer(sessionId)).some(row => row.status !== 'queued'), {
          timeoutMs: 60_000,
          context: 'the returned Session settles the kept answer without another press',
        });
        const settled = await readRetainedAnswer(sessionId);
        expect(settled).toEqual([{
          status: 'discarded', deliveryState: null, envelope, discardedReason: expect.any(String),
        }]);
        // A stored answer may acknowledge the same decision without calling the Agent again.
        expect(settled[0]?.discardedReason).toBe('native_answer_applied');
        expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toHaveLength(1);
      }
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
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`The journey was aborted while ${stage}`, { cause: error });
      }
      throw error;
    } finally {
      if (cut || delivery === 'stop') interruptDelivery = undefined;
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
      const firstPage = await firstApp.openSession(sessionId);
      let requestCreatedAt: number;
      try {
        requestCreatedAt = await readDisplayedCreationTime(firstApp, sessionId, request);
      } finally {
        firstPage.close();
      }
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
        sessionId, requestId: request.requestId, turnId: request.turnId, requestCreatedAt, decision: 'allow', reason: `first-device-${randomUUID()}`,
      }, firstContext);
      // This is the first Home receipt. The provider cannot receive it before recovery.
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true });
      expect((await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native.sessionId)).toHaveLength(0);
      await firstApp.close();
      firstApp = undefined;

      const secondDevice = await connectOwnerApp();
      secondApp = secondDevice;
      await waitFor(() => secondDevice.isAccountReady(), {
        timeoutMs: 60_000,
        context: 'the second independent App device is ready',
      });
      // Reuse the occurrence both answers target, even while the computer is unreachable.
      const second = await secondDevice.executeConfirmed(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
        sessionId, requestId: request.requestId, turnId: request.turnId, requestCreatedAt,
        decision: 'deny', reason: `second-device-${randomUUID()}`,
      }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: secondDevice.serverId,
        serverIdentityId: fixture.serverId, actionRequestId: randomUUID(), defaultSessionId: sessionId,
      });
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
      const { request, requestCreatedAt } = await owner.withPersonActionClient(async (execute, _compose, openSession) => {
        const readRequest = async () => {
          const status = await execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId });
          if (!status.ok) throw new Error(`Session status refused: ${status.errorCode}`);
          return SessionStatusResultSchema.parse(status.result).pendingRequests?.find(item => item.kind === 'permission');
        };
        const page = await openSession(sessionId);
        try {
          await waitFor(async () => !!await readRequest(), { timeoutMs: 60_000, context: 'the owner sees the pending permission' });
          const request = (await readRequest())!;
          let requestCreatedAt: number | undefined;
          await waitFor(() => {
            requestCreatedAt = page.requestCreatedAt(request.requestId, request.turnId);
            return requestCreatedAt !== undefined;
          }, { timeoutMs: 60_000, context: 'the owner sees the exact native request creation time' });
          if (requestCreatedAt === undefined) throw new Error('The owner App lacks the native request creation time');
          return { request, requestCreatedAt };
        } finally {
          page.close();
        }
      });
      const native = (await nativeHistory()).find(entry => entry.event === 'prompt' && entry.text?.includes(prompt));
      if (!native?.sessionId) throw new Error('The shared native permission has no live Session');
      gate = holdDaemonIngress();
      guestIngress!.dropConnections();
      await waitFor(() => ingressGateReached, { timeoutMs: 60_000, context: 'the guest connection is held before the shared answer' });

      // Give both guest attempts the exact displayed identity so Home's approval access decides the outcome.
      const reply = (decision: 'allow' | 'deny') => guest.withPersonActionClient(execute => execute(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
        sessionId, requestId: request.requestId, turnId: request.turnId, requestCreatedAt, decision,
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

  /** The question goes by its own message; only the grant opens the Session. */
  async function givenQuestionJourney() {
    const fixture = home!;
    const { baseUrl } = fixture.server;
    const sam = await fixture.createAccount('question-handover-sam', accountMode === 'plain' ? { encryptionMode: 'plain' } : {});
    const [ownerId, samId] = await Promise.all([owner, sam].map(person => fetchAccountId(baseUrl, person.auth.token)));
    await Promise.all([
      setUsername(baseUrl, owner.auth.token, 'question_owner'),
      setUsername(baseUrl, sam.auth.token, 'question_sam'),
    ]);
    await addFriend(baseUrl, owner.auth.token, samId);
    await addFriend(baseUrl, sam.auth.token, ownerId);
    const { sessionId, prompt } = await startOpenRequest(answers[2]);
    try {
      expect(await owner.executeAsPerson('session.access.grant.set', {
        sessionId, subject: { kind: 'account', accountId: samId }, accessLevel: 'edit', canApprovePermissions: true,
      })).toMatchObject({ ok: true });
      const text = `Which colour? Blue or Green ${randomUUID()}`;
      const localId = randomUUID();
      const given = await owner.withPersonActionClient(async (_execute, _compose, openSession) => {
        const page = await openSession(sessionId);
        try {
          await waitFor(async () => (await page.questions()).length === 1, { timeoutMs: 60_000, context: 'the owner sees the question' });
          const question = (await page.questions())[0]!;
          if (question.createdAt === null) throw new Error('The question has no creation time');
          const outcome = await page.giveQuestion({
            requestId: question.id, ...(question.turnId ? { turnId: question.turnId } : {}), requestCreatedAt: question.createdAt,
            to: { kind: 'person', accountId: samId }, text, questions: [], localId,
            discussion: { creationLocalId: randomUUID(), title: 'A colour' },
          });
          expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: 'told', message: { localId, discussionId: expect.any(String) } });
          await waitFor(async () => (await page.questions())[0]?.currentHandler?.kind === 'person'
            && JSON.stringify((await page.questions())[0]?.currentHandler).includes(localId), {
            timeoutMs: 60_000, context: 'the question shows who has it now',
          });
          expect((await page.questions())[0]?.currentHandler).toEqual({ kind: 'person', accountId: samId,
            handover: { localId, discussionId: expect.any(String), byAccountId: ownerId } });
          if (outcome.state !== 'told' || !outcome.message.discussionId) throw new Error('No Discussion carries the question');
          return { question, discussionId: outcome.message.discussionId };
        } finally { page.close(); }
      });
      const native = (await nativeHistory()).find(entry => entry.event === 'prompt' && entry.text?.includes(prompt));
      const replies = async () => (await nativeHistory()).filter(entry => entry.event === 'request response' && entry.sessionId === native?.sessionId);
      expect(await replies(), 'giving a question away does not answer it').toEqual([]);

      const read = await sam.withPersonActionClient(async execute => {
        expect(await execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId })).toMatchObject({ ok: true });
        return await execute('discussion.read', { discussionId: given.discussionId });
      });
      expect(read, JSON.stringify(read)).toMatchObject({ ok: true });
      expect(JSON.stringify(read)).toContain(text);

      const freeText = `Blue, says Sam ${randomUUID()}`;
      await sam.withPersonActionClient(async (execute, _compose, openSession) => {
        const page = await openSession(sessionId);
        try {
          await waitFor(async () => (await page.questions()).some(row => row.id === given.question.id), {
            timeoutMs: 60_000, context: 'Sam sees the given question in the shared Session' });
          const samQuestion = (await page.questions()).find(row => row.id === given.question.id)!;
          const [field] = questionArguments.parse(samQuestion.arguments).questions;
          expect(field.allowCustom).toBe(true);
          const answered = await execute(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
            sessionId, requestId: samQuestion.id, ...(samQuestion.turnId ? { turnId: samQuestion.turnId } : {}),
            handoverLocalId: localId,
            answers: [{ question: field.id, values: [], freeText }],
          });
          expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
          await waitFor(async () => (await page.questions()).length === 0, { timeoutMs: 60_000, context: 'the answered question is settled' });
        } finally { page.close(); }
      });
      await waitFor(async () => JSON.stringify(await nativeHistory()).includes(freeText), {
        timeoutMs: 60_000, context: 'the Agent goes on with the answer of the person it was given to' });
      expect(await replies()).toHaveLength(1);
    } finally {
      await owner.executeAsPerson(SESSION_STOP_ACTION_ID_V1, { sessionId });
    }
  }

  it('gives a question to a person with access, who answers it in the Session', givenQuestionJourney, 300_000);

  it('keeps the existing direct Allow-once response awake', async () => {
    await answerJourney(answers[0], 'awake');
  }, 180_000);

  for (const answer of [answers[0]!, answers[2]!]) {
    it.each(['before-vendor', 'after-vendor'] as const)(
      `keeps ${answer.kind} if the live answer transport is cut %s`,
      delivery => answerJourney(answer, delivery),
      180_000 + daemonReplacementPhaseTimeoutMs,
    );
  }

  it('gives an answer kept before the process was lost to the resumed Agent once, as a message, and leaves the question it asks again open', async () => {
    await answerJourney(answers[2], 'restart');
  }, 300_000 + daemonReplacementPhaseTimeoutMs);

  it('keeps an answer given after the process was lost until the Session is archived', async () => {
    await answerJourney(answers[2], 'lost');
  }, 300_000 + daemonReplacementPhaseTimeoutMs);

  if (accountMode === 'plain') {
    it('retains a native question answer in the plain envelope', async () => {
      await answerJourney(answers[2], 'recover');
    }, 180_000);
    return;
  }

  it.each(answers)('Home retains $label after the App closes while daemon transport sleeps', async answer => {
    await answerJourney(answer, 'recover');
  }, 180_000);

  it.each([answers[0], answers[2]])('delivers $label once, though it was given after the Session became inactive', async answer => {
    await answerJourney(answer, 'inactive');
  }, 420_000);

  it('resumes a locally stopped Session with its kept answer once', async () => {
    await answerJourney(answers[2], 'local-stop');
  }, 300_000);

  it('lets the person withdraw a kept answer while the locally stopped Session stays stopped', async () => {
    await answerJourney(answers[2], 'local-stop-withdraw');
  }, 180_000);

  it('keeps the Session stopped and ends its kept answer when the person Stops through Home', async () => {
    await answerJourney(answers[0], 'stop');
  }, 180_000);

  it('applies only the first Home-committed answer from independent App devices after recovery', async () => {
    await conflictingAppAnswersJourney();
  }, 180_000);

  it('refuses a shared editor until the owner delegates approval', sharedEditorAnswerJourney, 180_000);
});
