import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { expect, it } from 'vitest';

import { bindSessionMcpAgent, settleReviewedSessionMcpAction } from './sessionMcpAgent';

it('reads the matching tool outcome when the signed Session turn settles', async () => {
  const testDir = await mkdtemp(join(tmpdir(), 'session-mcp-settlement-'));
  try {
    const logPath = join(testDir, 'fake-claude.jsonl');
    const agent = await bindSessionMcpAgent({
      sessionId: 'session',
      logPath,
      async executeAsPerson(_actionId, input) {
        const { message, localId, reply } = input as { message: string; localId?: string; reply?: string };
        if (message.startsWith('{')) {
          if (reply !== 'wait') {
            return { ok: false, errorCode: 'action_failed', error: 'The signed caller did not request the terminal receipt' };
          }
          const command = JSON.parse(message) as { id: string; arguments: { input: { transcript?: string } } };
          const transcript = command.arguments.input.transcript;
          if (transcript) {
            const event = {
              type: 'session_mcp_tool_outcome',
              commandId: command.id,
              result: { content: [{ type: 'text', text: JSON.stringify({ summary: transcript }) }] },
            };
            await appendFile(logPath, JSON.stringify(event) + '\n');
          }
        }
        return { ok: true, result: { status: 'replied', localId, outcome: { kind: 'pass' } } };
      },
    });

    await expect(agent.execute('plugin/review-summary', { transcript: 'Earlier result' }))
      .resolves.toEqual({ ok: true, result: { summary: 'Earlier result' } });
    await expect(agent.execute('plugin/review-summary', { transcript: 'Current result' }))
      .resolves.toEqual({ ok: true, result: { summary: 'Current result' } });
    await expect(agent.execute('plugin/review-summary', {}, async message => {
      const command = JSON.parse(message) as { id: string };
      await appendFile(logPath, JSON.stringify({ type: 'session_mcp_tool_outcome', commandId: command.id,
        result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ errorCode: 'refused', error: 'Refused' }) }] } }) + '\n');
    })).resolves.toMatchObject({ ok: false, errorCode: 'refused' });
    await expect(agent.execute('plugin/review-summary', {}))
      .rejects.toThrow('completed without a tool outcome');
  } finally {
    await rm(testDir, { recursive: true, force: true });
  }
});

it('returns a recorded result only after the App that decided it has closed', async () => {
  const actionId = 'secrets.request';
  const artifactId = 'decided-in-the-app';
  // The Home records the outcome while that App still closes.
  const receipt = ApprovalRequestGetResultV1Schema.parse({ artifactId, canAllow: false,
    queryPlan: { kind: 'approval_artifact_id_lookup', backingStore: 'ArtifactStore',
      boundedBy: artifactId, hydratedTranscripts: false }, request: {
      v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId,
      actionArgs: { purpose: 'Authenticate this command', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } },
      summary: 'Request a secret', approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId, requestId: 'secret-request' },
      execution: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false, executedAtMs: 2 },
    } });
  const order: string[] = [];
  let recorded!: () => void;
  const outcomeRead = new Promise<void>(resolve => { recorded = resolve; });
  const settled = settleReviewedSessionMcpAction({ ok: true, result: { kind: 'approval_request_created', artifactId, actionId } }, {
    serverId: 'home', serverHttpBaseUrl: 'http://127.0.0.1:9', token: 'header.eyJzdWIiOiJvd25lciJ9.signature',
    execute: async () => { recorded(); return { ok: true, result: receipt }; },
    decide: async () => {
      await outcomeRead;
      await new Promise(resolve => setTimeout(resolve, 200));
      order.push('App closed');
      return { ok: true, result: {} };
    },
  }).then(result => { order.push('result'); return result; });

  expect(await settled).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
  expect(order).toEqual(['App closed', 'result']);
});
