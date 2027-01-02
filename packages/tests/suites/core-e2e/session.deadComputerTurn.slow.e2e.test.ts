import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import {
  readFakeClaudeRuntimeContinuityEvidence,
  releaseFakeClaudeRuntimeContinuityTurn,
  waitForFakeClaudeRuntimeContinuityEffect,
} from '../../src/testkit/providers/fakeClaudeContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

it.each([
  { mode: 'encrypted', crash: 'takeover-then-computer' },
  { mode: 'plain', crash: 'takeover-then-computer' },
  { mode: 'encrypted', crash: 'computer' },
  { mode: 'plain', crash: 'computer' },
  { mode: 'encrypted', crash: 'host' },
  { mode: 'encrypted', crash: 'host', answer: 'streaming' },
  { mode: 'encrypted', crash: 'two-takeovers-then-computer' },
  { mode: 'encrypted', crash: 'completed-takeover-then-computer' },
  { mode: 'encrypted', crash: 'update-then-computer' },
  { mode: 'encrypted', crash: 'host-and-agent' },
] as const)('recovers an open turn after a $crash crash ($mode) $answer', async (scenario) => {
  const { mode, crash } = scenario;
  const streaming = 'answer' in scenario;
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`computer-crash-${randomUUID()}`);
  const release = join(testDir, 'release-active-turn');
  const plain = mode === 'plain';
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
    serverEnv: plain ? {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    } : {},
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', plain ? { encryptionMode: 'plain' } : undefined);
  await fixture.claimHomeOwner(owner);
  const agent = await createIsolatedFakeClaudeControlShim({
    testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'daemon-runtime-continuity',
    runtimeContinuityReleaseFile: release,
  });
  const machine = await fixture.enrollDaemon(owner, {
    preserveRuntimeOnRestart: true, env: {
      HAPPIER_CLAUDE_PATH: agent.executablePath, HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '1',
    },
  });

  const started = await runCliJson({
    testDir, label: 'start Session', cliHomeDir: machine.homeDir, serverUrl: fixture.actionServerApiUrl,
    webappUrl: fixture.server.baseUrl, env: machine.cliEnv,
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: [
      'session', 'create', '--machine-id', machine.target.machineId, '--path', machine.workspaceDir,
      '--agent', 'claude', '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}', '--json',
    ],
  });
  const result = started.data as { session?: { id?: string } } | undefined;
  const sessionId = result?.session?.id;
  if (!started.ok || !sessionId) throw new Error('CLI did not start the test Session');
  await owner.withPersonActionClient(async (execute, compose, openSession) => {
    const read = () => fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId);
    const turnReceipts = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
    onTestFinished(() => turnReceipts.close());
    const sessionOpenReceipts = turnReceipts.prepare(
      'SELECT mutationId, turnId, decision FROM SessionTurnMutationReceipt WHERE sessionId = ? AND action = ?',
    );
    const openedMutations = () => sessionOpenReceipts.all(sessionId, 'session_opened');
    const readHostPid = async () => {
      const { httpPort, controlToken } = machine.daemon.state;
      const response = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
        port: httpPort, controlToken, path: '/list',
      });
      expect(response.status).toBe(200);
      return response.data.children.find(child => child.happySessionId === sessionId)?.pid;
    };
    const until = (context: string, ready: () => boolean | Promise<boolean>) => waitFor(ready, { timeoutMs: 65_000, context });
    const send = async (message: string) => {
      expect(await compose(sessionId, message, undefined)).toMatchObject({ type: 'success' });
    };
    const answer = async (page: Awaited<ReturnType<typeof openSession>>, text: string) => {
      const previousTurnId = (await read()).latestTurnId;
      await send(text);
      try {
        await waitForFakeClaudeUserText(agent.logPath, prompt => prompt.includes(text));
      } catch (error) {
        const [session, status, host, pending] = await Promise.all([
          read(), page.status(), readHostPid(),
          listPendingQueueV2({ baseUrl: fixture.server.baseUrl, token: owner.auth.token, sessionId }),
        ]);
        throw new Error(`The Agent missed the follow-up: ${JSON.stringify({
          host, app: status.state, active: session.active, turn: session.latestTurnStatus,
          issue: session.lastRuntimeIssue?.code, pending: pending.data?.pending?.length,
        })}`, { cause: error });
      }
      await until('Home records the new answer', async () => {
        const session = await read();
        return session.latestTurnStatus === 'completed' && session.latestTurnId !== previousTurnId;
      });
    };
    const opening = `DAEMON_RUNTIME_CONTINUITY_HOLD_${randomUUID()}`;
    const page = await openSession(sessionId);
    try {
      await until('Home has acknowledged the first Session host', () => openedMutations().length > 0);
      await send(streaming ? opening + ' lsl 3 35 1000' : opening);
      const effect = await waitForFakeClaudeRuntimeContinuityEffect({ logPath: agent.logPath, promptMarker: opening, timeoutMs: 65_000 });
      await until('Home says the first turn is open', async () => (await read()).latestTurnStatus === 'in_progress');
      const openingTurnId = (await read()).latestTurnId;
      if (typeof openingTurnId !== 'string') throw new Error('Home did not identify the open turn');
      const firstHostPid = await readHostPid();
      if (typeof firstHostPid !== 'number' || firstHostPid < 2 || firstHostPid === effect.pid) {
        throw new Error('Expected separate Session host and Agent processes');
      }
      let hostPid: number = firstHostPid;
      const markerDirectory = join(machine.homeDir, 'tmp', 'daemon-sessions');
      const readMarkers = async () => (await Promise.all(
        (await readdir(markerDirectory)).filter(name => name.endsWith('.json')).map(async name => {
          const raw = await readFile(join(markerDirectory, name), 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          return raw === null ? null : JSON.parse(raw) as {
            happySessionId?: string;
            pid: number;
            activeTurnId?: string;
            heldAgentsV1?: readonly { agentPid: number; holderPid: number }[];
          };
        }),
      )).filter(marker => marker?.happySessionId === sessionId);
      const initialMarkers = await readMarkers();
      const holderPid = initialMarkers.flatMap(marker => marker?.heldAgentsV1 ?? [])
        .find(agent => agent.agentPid === effect.pid)?.holderPid;
      if (!holderPid) throw new Error('Expected the held Agent to have reported its holder');
      const killAgent = () => {
        process.kill(effect.pid, 'SIGKILL');
        try { process.kill(holderPid, 'SIGKILL'); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      };
      const takeover = async (previousHostPid: number): Promise<number> => {
        const before = new Set(openedMutations().map(receipt => receipt.mutationId));
        process.kill(previousHostPid, 'SIGKILL');
        let replacementPid: number | undefined;
        await until('the replacement opens the retained Agent session and reports it to Home', async () => {
          replacementPid = await readHostPid();
          return typeof replacementPid === 'number' && replacementPid !== previousHostPid
            && openedMutations().some(receipt => !before.has(receipt.mutationId)
              && receipt.turnId === openingTurnId && receipt.decision === 'stale-terminal');
        });
        expect(await read()).toMatchObject({ latestTurnId: openingTurnId, latestTurnStatus: 'in_progress' });
        process.kill(effect.pid, 0);
        return replacementPid!;
      };
      const completeRetainedTurn = async () => {
        await releaseFakeClaudeRuntimeContinuityTurn(release);
        await until('the retained Agent answers its original turn', async () => {
          const session = await read();
          return session.latestTurnId === openingTurnId && session.latestTurnStatus === 'completed';
        }).catch(async error => {
          const session = await read();
          const wire = (await readFile(agent.logPath, 'utf8')).split('\n').filter(Boolean)
            .map(line => JSON.parse(line) as { type?: string; messageType?: string; controlSubtype?: string });
          throw new Error(`The retained answer did not finish: ${JSON.stringify({
            sameTurn: session.latestTurnId === openingTurnId, turn: session.latestTurnStatus,
            issue: session.lastRuntimeIssue?.code,
            initializes: wire.filter(entry => entry.type === 'sdk_stdin' && entry.controlSubtype === 'initialize').length,
            results: wire.filter(entry => entry.type === 'sdk_stdout' && entry.messageType === 'result').length,
          })}`, { cause: error });
        });
      };
      const failedTurn = {
        latestTurnId: openingTurnId, latestTurnStatus: 'failed', lastRuntimeIssue: { code: 'session_host_lost' },
      };
      if (crash === 'host-and-agent') {
        process.kill(hostPid, 'SIGKILL');
        killAgent();
        await until('the daemon ends the exact turn when both host and Agent died', async () =>
          (await read()).latestTurnStatus === 'failed');
        expect(await read()).toMatchObject(failedTurn);
      } else {
        const takesOver = crash === 'host' || crash.includes('takeover');
        if (streaming) {
          await releaseFakeClaudeRuntimeContinuityTurn(release);
          await until('the open App sees the first answer before host loss', () => page.text().includes('item 0.0'));
        }
        if (takesOver) hostPid = await takeover(hostPid);
        if (streaming) {
          await until('the open App sees the second answer after host replacement', () => page.text().includes('item 1.0'));
          await until('the open App sees the end of the streamed answer', () => page.text().includes('item 2.24'));
        }
        if (crash === 'two-takeovers-then-computer') hostPid = await takeover(hostPid);
        if (crash === 'update-then-computer') {
          await machine.restart('graceful');
          await until('the replacement daemon attaches the surviving host', async () => (await readHostPid()) === hostPid);
          expect(await read()).toMatchObject({ latestTurnId: openingTurnId, latestTurnStatus: 'in_progress' });
          process.kill(effect.pid, 0);
        }
        const completesBeforeCut = crash === 'completed-takeover-then-computer';
        if (crash === 'host' || completesBeforeCut) await completeRetainedTurn();
        if (crash !== 'host') {
          const markerDiagnostics = (await readMarkers()).map(marker => ({
            replacement: marker?.pid === hostPid, holdsExactTurn: marker?.activeTurnId === openingTurnId,
          }));
          await machine.restart(async () => {
            process.kill(hostPid, 'SIGKILL');
            killAgent();
          });
          await until('the Session becomes stopped after loss of the computer', async () => !(await read()).active);
          if (!completesBeforeCut) {
            await until(`Home ends the exact turn after restart (marker diagnostics: ${JSON.stringify(markerDiagnostics)})`,
              async () => {
                const session = await read();
                return session.latestTurnId === openingTurnId && session.latestTurnStatus === 'failed';
              });
          }
          const snapshotAfterRestart = await read();
          const terminalTurn = completesBeforeCut
            ? { latestTurnId: openingTurnId, latestTurnStatus: 'completed' }
            : failedTurn;
          expect(snapshotAfterRestart).toMatchObject(terminalTurn);
        }
      }
      const terminalStatus = crash === 'host' || crash === 'completed-takeover-then-computer' ? 'completed' : 'failed';
      await until('the open App sees the old turn end', async () => (await page.status()).latestTurnStatus === terminalStatus);
      await answer(page, `first-after-crash-${randomUUID()}`);
      if (crash === 'completed-takeover-then-computer') {
        expect(turnReceipts.prepare(
          'SELECT mutationId FROM SessionTurnMutationReceipt WHERE sessionId = ? AND turnId = ? AND action = ?',
        ).all(sessionId, openingTurnId, 'fail')).toEqual([]);
      }
    } finally { page.close(); }

    const reopened = await openSession(sessionId);
    try {
      if (streaming) {
        await until('the reopened App sees the retained answer through its last block', () =>
          reopened.text().includes('item 2.24'));
      }
      await answer(reopened, `second-after-crash-${randomUUID()}`);
      const pending = await listPendingQueueV2({ baseUrl: fixture.server.baseUrl, token: owner.auth.token, sessionId });
      expect(pending.status).toBe(200);
      expect(pending.data.pending).toEqual([]);
      expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
      await until('Stop closes the Session', async () => !(await read()).active);
    } finally { reopened.close(); }

    const { providerEffectEntries } = await readFakeClaudeRuntimeContinuityEvidence(agent.logPath);
    expect(providerEffectEntries.filter(entry => entry.userTextPreview.includes(opening))).toHaveLength(1);
  }, { surface: 'appShell' });
}, 600_000);
