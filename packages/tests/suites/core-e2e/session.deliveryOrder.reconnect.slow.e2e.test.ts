import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { readFakeClaudeRuntimeContinuityEvidence } from '../../src/testkit/providers/fakeClaudeContinuity';
import { waitFor, waitForApi } from '../../src/testkit/timing';

async function makeOwnedDirectoriesWritable(path: string): Promise<void> {
  await chmod(path, 0o700);
  for (const directory of await readdir(path, { withFileTypes: true })) {
    if (directory.isDirectory()) await makeOwnedDirectoriesWritable(join(path, directory.name));
  }
}

it.each([
  { cut: 'admission', title: 'drains two accepted inputs when the first claim reply arrived' },
  { cut: 'claim', title: 'keeps the first input uncertain when its claim reply never arrived' },
] as const)('$title', async ({ cut }) => {
  const testDir = await mkdtemp(join(process.env.HAPPIER_E2E_LOGS_DIR ?? tmpdir(), 'happier-deliveryorder31-'));
  try {
    const agent = await createIsolatedFakeClaudeControlShim({ testDir, logFullStdin: true, captureEnvironmentKeys: [] });
    const firstLocalId = 'delivery-order31-0';
    const requests = new WeakMap<object, Set<string>>();
    const eventName = cut === 'claim' ? 'pending-materialize-next' : SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1;
    let droppedConnection: object | undefined;
    const fixture = await startProjectDaemonFixture({
      testDir,
      dbProvider: 'sqlite',
      daemonAuthentication: 'existing-terminal',
      serverEnv: {
        HAPPIER_API_RATE_LIMITS_ENABLED: '0',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
      requestObservation: {
        disconnectBeforeWebSocketMessage(direction, packet, connection) {
          if (droppedConnection) return false;
          if (direction === 'fromGuest') {
            const request = /^42(\d+)(\[.*)$/s.exec(packet);
            if (!request) return false;
            const [event, input]: [string, { localId?: string; decision?: { kind?: string } }?] = JSON.parse(request[2]!);
            if (event !== eventName || (cut === 'admission'
              && (input?.localId !== firstLocalId || input.decision?.kind !== 'admit'))) return false;
            const ids = requests.get(connection) ?? new Set<string>();
            ids.add(request[1]!);
            requests.set(connection, ids);
            return false;
          }
          const reply = /^43(\d+)(\[.*)$/s.exec(packet);
          if (!reply || !requests.get(connection)?.delete(reply[1]!)) return false;
          const [result]: [{
            ok?: boolean; didMaterialize?: boolean; message?: { localId?: string };
            v?: number; result?: { status?: string; localId?: string };
          }] = JSON.parse(reply[2]!);
          const committed = cut === 'claim'
            ? result?.ok && result.didMaterialize && result.message?.localId === firstLocalId
            : result?.v === 1 && result.result?.status === 'accepted' && result.result.localId === firstLocalId;
          if (!committed) return false;
          droppedConnection = connection;
          return true;
        },
      },
    });
    let stopSession: (() => Promise<void>) | undefined;
    try {
      const proxy = fixture.requestProxy;
      if (!proxy) throw new Error('Home connection recorder unavailable');
      const person = await fixture.createAccount('owner', { encryptionMode: 'plain' });
      const machine = await fixture.enrollDaemon(person, {
        env: { HAPPIER_CLAUDE_PATH: agent.executablePath, CLAUDE_CONFIG_DIR: agent.configDir },
      });
      const client = await person.actionsFromEnrolledCli(machine);
      const { sessionId } = await fixture.assertKnownGoodSessionControl(person, machine, { permissionMode: 'default' });
      const readTarget = { baseUrl: fixture.server.baseUrl, token: person.auth.token, sessionId };
      const readPending = () => fetchJson<{ pending: Array<{
        localId: string; status: string; deliveryState?: string; deliveryBlockedReason?: string;
      }> }>(`${readTarget.baseUrl}/v2/sessions/${sessionId}/pending`, {
        headers: { Authorization: `Bearer ${readTarget.token}` },
      });
      const readTranscript = async () => {
        const response = await fetchJson<{ messages: { localId: string | null }[] }>(
          `${readTarget.baseUrl}/v1/sessions/${sessionId}/messages?limit=50&afterSeq=0`,
          { headers: { Authorization: `Bearer ${readTarget.token}` } },
        );
        expect(response.status).toBe(200);
        return response.data.messages;
      };
      const processIds = async (): Promise<number[]> => {
        const { httpPort, controlToken } = machine.daemon.state;
        const response = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
          port: httpPort, controlToken, path: '/list',
        });
        expect(response.status).toBe(200);
        return response.data.children.filter(child => child.happySessionId === sessionId).map(child => child.pid).sort((a, b) => a - b);
      };
      const processId = async () => (await processIds())[0];
      const assertOneRunner = async (label: string): Promise<number | undefined> => {
        const pids = await processIds();
        console.info(`DELIVERYORDER31 runner-count ${label} pids=${JSON.stringify(pids)}`);
        expect(pids, `expected exactly one Session runner at ${label}`).toHaveLength(1);
        return pids[0];
      };
      const wake = async () => {
        expect(await client.execute('session.open', { sessionId, intent: 'resume' })).toMatchObject({ ok: true });
        await waitFor(async () => (await processId()) !== undefined, { context: 'Session process after Resume' });
      };
      stopSession = async () => {
        expect(await client.execute('session.stop', { sessionId, stopIntent: 'explicit_stop' })).toMatchObject({ ok: true });
        await waitFor(async () => (await processId()) === undefined, { context: 'Session process after Stop' });
      };
      const accepted = [firstLocalId, 'delivery-order31-1'];
      const readDeliveredLocalIds = async (): Promise<string[]> => {
        const { userPromptPreviews } = await readFakeClaudeRuntimeContinuityEvidence(agent.logPath);
        return userPromptPreviews.flatMap(prompt => [...prompt.matchAll(/delivery-order31-\d+/g)].map(match => match[0]))
          .filter(localId => accepted.includes(localId));
      };
      const waitForTurnToSettle = () => waitForApi(async () => {
        const state = await fetchSessionV2(readTarget.baseUrl, readTarget.token, sessionId);
        return state.latestTurnStatus === 'completed';
      }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Home observed Agent reply completion' });
      const runner = await assertOneRunner('before-send');
      const before = new Set(proxy.entries().map(entry => entry.id));
      for (const localId of accepted) {
        const reply = await client.execute('session.message.send', {
          sessionId, localId, message: localId, reply: 'none', requestedAction: { v: 1, kind: 'enqueue' },
        });
        expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      }
      await waitFor(() => droppedConnection !== undefined, { context: `proxy cut the committed ${cut} reply` });
      await waitFor(() => proxy.entries().some(entry => entry !== droppedConnection && entry.upgraded
        && entry.endedAtMs === null && entry.upgradedResponseWireBytes > 0 && !before.has(entry.id)),
      { context: 'wire reconnect' });
      expect(await assertOneRunner('after-network-reconnect')).toBe(runner);
      await wake();

      const firstIsUncertain = async () => {
        const pending = await readPending();
        expect(pending.status).toBe(200);
        return pending.data.pending?.some(row => row.localId === firstLocalId
          && row.deliveryBlockedReason === 'delivery_outcome_uncertain') ?? false;
      };
      if (cut === 'claim') {
        await waitFor(firstIsUncertain, { context: 'Home exposes uncertain delivery' });
        const pending = await readPending();
        expect(pending.data.pending).toEqual(expect.arrayContaining([
          expect.objectContaining({ localId: firstLocalId, deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' }),
          expect.objectContaining({ localId: accepted[1], status: 'queued' }),
        ]));
        expect(await readDeliveredLocalIds()).toEqual([]);
        return;
      }

      await waitFor(async () => (await readDeliveredLocalIds()).length >= accepted.length || await firstIsUncertain(), {
        timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Agent receives both inputs',
      });
      expect(await readDeliveredLocalIds()).toEqual(accepted);
      await waitForTurnToSettle();
      await waitForApi(async () => {
        const settled = await listPendingQueueV2(readTarget);
        expect(settled.status).toBe(200);
        return settled.data.pending?.every(row => !accepted.includes(row.localId)) === true;
      }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Home Pending drained' });
      expect(await readDeliveredLocalIds()).toEqual(accepted);
      const transcript = await readTranscript();
      expect(transcript.filter(row => row.localId && accepted.includes(row.localId)).map(row => row.localId)).toEqual(accepted);
    } finally {
      await stopSession?.().catch(error => console.error('DELIVERYORDER31 Session cleanup:', error));
      await fixture.stop().catch(error => console.error('DELIVERYORDER31 fixture cleanup:', error));
    }
  } finally {
    await makeOwnedDirectoriesWritable(testDir).then(() => rm(testDir, { recursive: true, force: true })).catch(error => {
      console.error('DELIVERYORDER31 directory cleanup:', error);
    });
  }
}, 3_300_000);
