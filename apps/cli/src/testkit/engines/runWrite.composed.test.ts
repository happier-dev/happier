import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { expect, it, vi } from 'vitest';

import { withAcpTestTargetWorkspace } from '@/agent/acp/testkit/subprocessHarness';

import { withGrokEngine, withKimiEngine } from './acp';
import { createRunParentSession, openSession, startRun } from './host';
import type { EngineConversation } from './host';
import type { SimulatedEngine } from './types';

const options = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
];

async function withPersonAnswer<T>(conversation: EngineConversation, operation: Promise<T>) {
  let settled = false;
  void operation.then(() => { settled = true; }, () => { settled = true; });
  await vi.waitFor(() => expect(settled || conversation.openAsks > 0).toBe(true), { timeout: 5_000 });
  if (conversation.openAsks) await conversation.answer('approved');
  return await operation;
}

const scopes = ['Session', 'attached Run', 'detached kept Run', 'one-time Run'] as const;
const modes = ['default', 'workspace_write', 'read_only', 'yolo'] as const;
type Scope = typeof scopes[number];
type Mode = typeof modes[number];

function open(engine: SimulatedEngine, scope: Scope, permissionMode: Mode) {
  const text = 'Write a short note';
  if (scope === 'Session') {
    return openSession(engine, text, undefined, undefined, undefined, executionRunPermissionIntentV1(permissionMode));
  }
  return startRun(engine, text, {
    ...(scope === 'attached Run' ? { attached: createRunParentSession(engine) } : {}),
    ...(scope === 'one-time Run' ? { bounded: true } : {}),
    permissionMode,
  });
}

it.each(scopes.flatMap(scope => modes.flatMap(mode =>
  (mode === 'read_only' ? [false] : [true, false]).map(asksFirst => ({ scope, mode, asksFirst })),
)))('$scope handles a target workspace write in $mode (native offer: $asksFirst)', { timeout: 25_000 },
  ({ scope, mode, asksFirst }) => (asksFirst ? withGrokEngine : withKimiEngine)(engine => withAcpTestTargetWorkspace(engine.cwd, async () => {
    const conversation = await open(engine, scope, mode);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const request = engine.vendor.requestAcpExtension!;
      const path = join(engine.cwd, 'notes.txt');
      const content = 'An approved workspace note.\n';
      if (asksFirst) {
        expect(await withPersonAnswer(conversation, request('session/request_permission', {
          toolCall: { toolCallId: 'edit-note', kind: 'edit', title: 'Write notes.txt',
            rawInput: { path }, locations: [{ path }] },
          options,
        }))).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
        if (mode === 'workspace_write' && scope !== 'Session') expect(conversation.asked).toBe(0);
        if (mode === 'default') expect(conversation.asked).toBe(1);
      }
      const previousAsks = conversation.asked;
      const write = request('fs/write_text_file', { path, content });
      if (mode === 'read_only') {
        await expect(write).rejects.toMatchObject({
          code: 403,
          data: { path, reasonCode: 'permission_exceeds_ceiling' },
        });
        await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        await withPersonAnswer(conversation, write);
        expect(await readFile(path, 'utf8')).toBe(content);
      }
      expect(conversation.asked).toBe(previousAsks);
      expect(conversation.openAsks).toBe(0);
      if (mode === 'read_only') {
        if (scope === 'Session') {
          expect(Object.values(conversation.readAppTranscriptSources().agentState.completedRequests ?? {}))
            .toContainEqual(expect.objectContaining({ tool: 'writeTextFile', reason: 'permission_exceeds_ceiling' }));
        } else {
          await engine.vendor.finishTurn();
          await expect(conversation.outcome()).resolves.toMatchObject({
            status: 'failed',
            reason: expect.stringMatching(/writeTextFile.*permission_exceeds_ceiling/),
          });
        }
      }
    } finally {
      await conversation.dispose();
    }
  })),
);
