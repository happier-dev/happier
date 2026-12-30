import { expect, it, vi } from 'vitest';

import { withCodexAcpEngine } from './acp';
import { withCodexEngine } from './codex';
import { openSession, startRun } from './host';

it.each(['Session', 'Run'] as const)('starts a new read-only Codex %s on a transport that can enforce the ceiling', surface =>
  withCodexEngine(async engine => {
    const selection = { ...engine, configOptions: { codexBackendMode: 'acp' }, workspaceWrites: 'deny' } as const;
    const conversation = surface === 'Session'
      ? await openSession(selection, 'Summarize this workspace.', undefined, undefined, undefined, 'yolo')
      : await startRun(selection, 'Summarize this workspace.', { permissionMode: 'yolo' });
    let reopened;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const [thread] = engine.vendor.permissionRequests('thread/start');
      const [turn] = engine.vendor.permissionRequests('turn/start');
      expect(thread?.permissions ?? thread?.sandbox).toMatch(/^:?read-only$/);
      expect(turn?.permissions ?? (turn?.sandboxPolicy as { type?: string } | undefined)?.type).toMatch(/^(?::read-only|readOnly)$/);
      await engine.vendor.say('Here is the summary.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      if (surface === 'Run') {
        reopened = await conversation.reopen('Continue reading.');
        await vi.waitFor(() => expect(engine.vendor.prompts[1]?.resumed).toBe(engine.vendor.prompts[0]?.conversation));
        const [resume] = engine.vendor.permissionRequests('thread/resume');
        const [, followUp] = engine.vendor.permissionRequests('turn/start');
        expect(resume?.permissions ?? resume?.sandbox).toMatch(/^:?read-only$/);
        expect(followUp?.permissions ?? (followUp?.sandboxPolicy as { type?: string } | undefined)?.type)
          .toMatch(/^(?::read-only|readOnly)$/);
        await engine.vendor.say('Here is the follow-up.');
        await engine.vendor.finishTurn();
        expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
      }
    } finally {
      await (reopened ?? conversation).dispose();
    }
  }));

it('reopens an ordinary retained Codex ACP Run on its existing vendor conversation', () =>
  withCodexAcpEngine(async engine => {
    const selection = { ...engine, configOptions: { codexBackendMode: 'acp' } } as const;
    const run = await startRun(selection, 'Start here.');
    let reopened;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.say('Done.');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      reopened = await run.reopen('Continue here.');
      await vi.waitFor(() => expect(engine.vendor.prompts[1]?.resumed).toBe(engine.vendor.prompts[0]?.conversation));
      await engine.vendor.say('Continued.');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await (reopened ?? run).dispose();
    }
  }));
