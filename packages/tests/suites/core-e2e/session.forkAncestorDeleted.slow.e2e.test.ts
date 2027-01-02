import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import * as personActionClient from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionForkRpcSuccessSchema } from '@happier-dev/protocol/sessions/fork';
import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { renderSessionInputContextBlockV1, renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const reply = z.object({
  status: z.literal('replied'),
  localId: z.string(),
  outcome: z.object({ kind: z.literal('answer'), text: z.string() }),
});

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
        const { localId, outcome: { text } } = reply.parse(sent.data);
        expect(text).toContain(message);
        const ordinaryAnswer = 'Answer to ' + renderSessionInputContextPromptV1({
          provenanceBlock: renderSessionInputContextBlockV1({
            provenance: { v: 1, kind: 'cli' },
            replyObligation: { sessionId, requestLocalId: localId, mode: 'wait' },
          }),
          transformedUserText: message,
        });
        return { text, message, ordinaryAnswer };
      };
      const fork = async (sessionId: string, cutoff?: number) => {
        const page = await openSession(sessionId);
        try {
          return SessionForkRpcSuccessSchema.parse(await act('session.fork', {
            sessionId,
            forkPoint: cutoff === undefined ? { type: 'latest' } : { type: 'seq', upToSeqInclusive: cutoff },
            strategy: 'replay',
            requestId: randomUUID(),
          })).childSessionId;
        } finally { page.close(); }
      };
      const stop = async (sessionId: string) => {
        await act('session.stop', { sessionId });
        await waitForApi(async () => !(await readSession(sessionId)).active,
          { timeoutMs: 40_000, context: 'the stopped Session is inactive' });
      };

      const readPointer = (text: string) => {
        const invocation = /session\.transcript\.get (\{"sessionId":[^\n]+?\})/.exec(text);
        if (!invocation?.[1]) throw new Error('First Agent input did not carry the parent transcript invocation');
        return z.object({ sessionId: z.string(), cursor: z.string(), direction: z.literal('before') })
          .parse(JSON.parse(invocation[1]));
      };
      const readTranscript = async (input: unknown) => SessionTranscriptGetSemanticSuccessSchema.parse(
        await act(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, input),
      );
      const firstRootTurn = await say(root.sessionId, 'root');
      expect(firstRootTurn.text).toBe(firstRootTurn.ordinaryAnswer);
      const cutRootTurn = await say(root.sessionId, 'root at the cut');
      const rootHistory = await readTranscript({ sessionId: root.sessionId });
      const cutoff = rootHistory.items.find(item => item.semanticRole === 'assistant' && item.text === cutRootTurn.text)?.seq;
      if (cutoff === undefined) throw new Error('First answer did not have a transcript sequence');
      const laterRootTurn = await say(root.sessionId, 'root after the first answer');
      const middle = await fork(root.sessionId, cutoff);
      const firstMiddleTurn = await say(middle, 'middle fork');
      const rootPointer = readPointer(firstMiddleTurn.text);
      expect(rootPointer.sessionId).toBe(root.sessionId);
      const lastRootPage = await readTranscript({ ...rootPointer, limit: 1, roles: ['assistant'] });
      expect(lastRootPage.items).toMatchObject([{ semanticRole: 'assistant', text: cutRootTurn.text }]);
      const nextCursor = lastRootPage.nextCursor;
      expect(lastRootPage.hasMore).toBe(true);
      if (!nextCursor) throw new Error('First page omitted its continuation');
      const firstRootPage = await readTranscript({ ...rootPointer, cursor: nextCursor, roles: ['assistant'] });
      expect(firstRootPage.items).toMatchObject([{ semanticRole: 'assistant', text: firstRootTurn.text }]);
      expect(firstRootPage.hasMore).toBe(false);
      expect(firstMiddleTurn.text).not.toContain(laterRootTurn.message);

      const nested = await fork(middle);
      const firstNestedTurn = await say(nested, 'nested fork before deletion');
      const middlePointer = readPointer(firstNestedTurn.text);
      expect(middlePointer.sessionId).toBe(middle);
      await stop(nested);
      await stop(middle);
      await act('session.archive', { sessionId: middle });
      expect((await readTranscript(middlePointer)).items)
        .toEqual(expect.arrayContaining([expect.objectContaining({ semanticRole: 'assistant', text: firstMiddleTurn.text })]));
      expect(await act('session.delete', { sessionId: middle })).toMatchObject({ success: true });
      expect(await execute(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, middlePointer))
        .toMatchObject({ ok: false, errorCode: 'not_found' });
      const resumed = await say(nested, 'resumed nested fork after deleting its parent');
      expect(resumed.text).toBe(resumed.ordinaryAnswer);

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
