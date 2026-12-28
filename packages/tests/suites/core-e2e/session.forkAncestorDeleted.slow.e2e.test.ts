import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import * as personActionClient from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionForkRpcSuccessSchema } from '@happier-dev/protocol/sessions/fork';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const reply = z.object({ status: z.literal('replied'), outcome: z.object({ kind: z.literal('answer'), text: z.string() }) });

it.each(['plain', 'encrypted'] as const)('resumes direct and nested OpenCode forks after deleting their parent (%s)', async mode => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-fork-ancestor-'));
  let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  try {
    const bin = join(directory, 'bin');
    await mkdir(bin);
    await writeOpenCodeResponsesBoundary(bin, { echo: true });
    const project = await startProjectDaemonFixture({
      testDir: directory, dbProvider: 'sqlite', personActionSurface: 'coreAction', personActionClient,
      daemonAuthentication: 'existing-terminal',
      serverEnv: mode === 'plain' ? {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      } : undefined,
    });
    home = project;
    const owner = await project.createAccount('owner', mode === 'plain' ? { encryptionMode: 'plain' } : {});
    const computer = await project.enrollDaemon(owner, { env: {
      HAPPIER_OPENCODE_BACKEND_MODE: 'server',
      HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
    } });
    const started = await joinSessionStart(owner, computer.target.serverId, await owner.executeAsPerson('session.spawn_new', {
      executionTarget: computer.target, directory: { kind: 'path', path: computer.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
      permissionMode: 'default', approvalProfileId: null,
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    }));
    const root = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
    if (root?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    const readSession = (sessionId: string) => fetchSessionV2(project.server.baseUrl, owner.auth.token, sessionId);
    expect((await readSession(root.sessionId)).encryptionMode).toBe(mode === 'plain' ? 'plain' : 'e2ee');

    await owner.withPersonActionClient(async (execute, _compose, openSession) => {
      const act = async (id: Parameters<typeof execute>[0], input: unknown) => {
        const response = await execute(id, input);
        if (!response.ok) throw new Error(`${id} refused: ${response.errorCode}`);
        return response.result;
      };
      const say = async (sessionId: string, label: string) => {
        const message = `${label} ${randomUUID()}`;
        const sent = await runCliJson({
          testDir: directory, cliHomeDir: computer.homeDir,
          serverUrl: project.server.baseUrl, webappUrl: project.server.baseUrl, label,
          env: { ...process.env, NODE_OPTIONS: project.sourceOptions },
          launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
          acceptedExitCodes: [1], timeoutMs: 150_000,
          args: ['session', 'send', sessionId, message, '--wait', '--timeout', '90', '--json'],
        });
        if (!sent.ok) {
          const { active, pendingCount, latestTurnStatus, lastRuntimeIssue, pendingActivationStatus, pendingActivationFailureCode } =
            await readSession(sessionId);
          throw new Error(`${label}: ${JSON.stringify({
            error: sent.error, active, pendingCount, latestTurnStatus, issue: lastRuntimeIssue?.code,
            pendingActivationStatus, pendingActivationFailureCode,
          })}`);
        }
        const { text } = reply.parse(sent.data).outcome;
        expect(text).toMatch(/^Answer to /);
        expect(text).toContain(message);
      };
      const fork = async (sessionId: string) => {
        const page = await openSession(sessionId);
        try {
          return SessionForkRpcSuccessSchema.parse(await act('session.fork', {
            sessionId, forkPoint: { type: 'latest' }, strategy: 'replay', requestId: randomUUID(),
          })).childSessionId;
        } finally { page.close(); }
      };
      const stop = async (sessionId: string) => {
        await act('session.stop', { sessionId });
        await waitForApi(async () => !(await readSession(sessionId)).active,
          { timeoutMs: 40_000, context: 'the stopped Session is inactive' });
      };

      await say(root.sessionId, 'root');
      const middle = await fork(root.sessionId);
      await say(middle, 'middle fork');
      const nested = await fork(middle);
      await say(nested, 'nested fork before deletion');
      await stop(nested);
      await stop(middle);
      expect(await act('session.delete', { sessionId: middle })).toMatchObject({ success: true });
      await say(nested, 'resumed nested fork after deleting its parent');

      const direct = await fork(root.sessionId);
      await say(direct, 'direct fork before deletion');
      await stop(direct);
      await stop(root.sessionId);
      expect(await act('session.delete', { sessionId: root.sessionId })).toMatchObject({ success: true });
      await say(direct, 'resumed direct fork after deleting its parent');
    });
  } finally {
    try { await home?.stop(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
}, 900_000);
