import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  SessionTranscriptGetInputSchema,
  SessionTranscriptGetSemanticSuccessSchema,
} from '@happier-dev/protocol/actions/specs/session/transcript';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionForkRpcSuccessSchema } from '@happier-dev/protocol/sessions/fork';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';

it("lets a Replay copy's Agent read before the cut and reports when its parent is deleted", async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`replay-copy-action-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text-with-session-mcp',
  });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
  await owner.withPersonActionClient(async (execute, _compose, openSession) => {
    const act = async (actionId: Parameters<typeof execute>[0], input: unknown) => {
      const result = await execute(actionId, input);
      if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
      return result.result;
    };
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'read-only', approvalProfileId: null,
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
      }));
    const root = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
    if (root?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    const parentId = root.sessionId;
    const say = async (sessionId: string, message: string) => {
      expect(await act('session.message.send', { sessionId, message, reply: 'wait' }))
        .toMatchObject({ status: 'replied', outcome: { kind: 'answer' } });
    };

    const earlier = `before the Replay cut ${randomUUID()}`;
    const later = `after the Replay cut ${randomUUID()}`;
    await say(parentId, earlier);
    const before = SessionTranscriptGetSemanticSuccessSchema.parse(
      await act(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, { sessionId: parentId }),
    );
    const answer = before.items.findLast(item => item.semanticRole === 'assistant');
    if (answer?.seq === undefined) throw new Error('Parent answer omitted its sequence');
    await say(parentId, later);

    const page = await openSession(parentId);
    let childId: string;
    try {
      childId = SessionForkRpcSuccessSchema.parse(await act('session.fork', {
        sessionId: parentId, forkPoint: { type: 'seq', upToSeqInclusive: answer.seq },
        strategy: 'replay', requestId: randomUUID(),
      })).childSessionId;
    } finally { page.close(); }
    const firstChildMessage = `first turn in the Replay copy ${randomUUID()}`;
    await say(childId, firstChildMessage);
    const firstInput = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(firstChildMessage));
    expect(firstInput).toContain('- Earlier messages:');
    expect(firstInput).not.toContain(later);
    const invocation = /session\.transcript\.get (\{"sessionId":[^\n]+?\})/.exec(firstInput)?.[1];
    if (!invocation) throw new Error('The Replay input omitted the transcript invocation');
    const pointer = SessionTranscriptGetInputSchema.parse(JSON.parse(invocation));
    expect(pointer).toEqual({ sessionId: parentId, cursor: String(answer.seq + 1), direction: 'before' });

    const child = await bindSessionMcpAgent({ sessionId: childId, executeAsPerson: execute, logPath: vendor.logPath, alreadyWarmed: true });
    const read = await child.execute(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, pointer);
    if (!read.ok) throw new Error(`Copy's Agent read refused: ${JSON.stringify(read)}`);
    const history = SessionTranscriptGetSemanticSuccessSchema.parse(read.result);
    expect(history.items).toContainEqual(expect.objectContaining({
      id: answer.id, seq: answer.seq, semanticRole: 'assistant', text: answer.text,
    }));
    expect(history.items).toContainEqual(expect.objectContaining({ semanticRole: 'user', text: earlier }));
    expect(JSON.stringify(history.items)).not.toContain(later);

    await act('session.stop', { sessionId: parentId });
    await waitForApi(async () => !(await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, parentId)).active,
      { context: 'the original Session is stopped before deletion' });
    expect(await act('session.delete', { sessionId: parentId })).toMatchObject({ success: true });
    expect(await child.execute(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, pointer)).toMatchObject({
      ok: false,
      errorCode: 'action_forbidden',
      error: 'Home refused a request outside the scope of this approved Action. If the refusal repeats, report the Action ID.',
    });
  });
}, 600_000);
