import { expect, it, vi } from 'vitest';

import { withAntigravityEngine } from './acp';
import { createRunParentSession, startRun } from './host';

it.each(['detached', 'attached'] as const)('allows the recorded shell command in read-only Antigravity Runs (%s)', scope => withAntigravityEngine(async engine => {
  const run = await startRun(engine, 'Inspect recent changes', {
    bounded: scope === 'detached', permissionMode: 'read_only',
    ...(scope === 'attached' ? { attached: createRunParentSession(engine) } : {}),
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // Review runner permission log and Antigravity journal step 3. Replace the call and Session IDs.
    const toolCall = {
      toolCallId: 'shell-call',
      kind: 'execute',
      title: 'List workspace and git status',
      rawInput: {
        CommandLine: 'ls -la && git status --short && git log -n 3 --oneline',
        WaitMsBeforeAsync: 5000,
        toolSummary: 'List workspace and git status',
      },
    };
    await engine.vendor.replay!([{
      method: 'session/update',
      params: { sessionId: '$conversation', update: { ...toolCall, sessionUpdate: 'tool_call_update', status: 'pending' } },
    }]);
    let reply: unknown;
    const answering = engine.vendor.requestAcpExtension!('session/request_permission', {
      toolCall,
      options: [
        { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
        { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      ],
    }).then(result => { reply = result; });
    try {
      await vi.waitFor(() => expect(reply !== undefined || run.openAsks > 0).toBe(true));
      expect(run.openAsks, 'The read-only command should require no person to respond').toBe(0);
      expect(reply).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
    } finally {
      if (run.openAsks > 0) {
        await run.answer('denied');
        await answering;
      }
      await engine.vendor.finishTurn();
    }
  } finally { await run.dispose(); }
}));
