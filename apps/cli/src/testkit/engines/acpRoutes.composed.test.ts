import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { withCodexAcpEngine, withCodexAcpEnvironmentEngine, withOpenCodeAcpEngine } from './acp';
import { openSession } from './host';

it.each([
  ['Codex', withCodexAcpEngine],
  ['OpenCode', withOpenCodeAcpEngine],
] as const)('%s answers a Session prompt over ACP', (_agent, withEngine) => withEngine(async engine => {
  const prompt = 'Reply with the ACP smoke answer.';
  const session = await openSession(engine, prompt);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts.map(entry => entry.text)).toEqual([expect.stringContaining(prompt)]));
    await engine.vendor.say('The ACP smoke answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    expect(session.shown()).toContain('The ACP smoke answer.');
  } finally {
    await session.dispose();
  }
}));

it.each(['inherit', 'override'] as const)('starts Codex ACP with its shim and without parent variables when the request uses %s', launch => withCodexAcpEnvironmentEngine(async engine => {
  const requestPath = join(engine.cwd, 'requested-bin');
  const env = { ...engine.env, ...(launch === 'override' ? {
    [process.platform === 'win32' ? 'Path' : 'PATH']: requestPath, CODEX_THREAD_ID: 'requested-thread',
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'requested-originator', CODEX_SHELL: 'requested-shell',
  } : {}) };
  if (launch === 'inherit') {
    delete env.PATH;
    delete env.CODEX_THREAD_ID;
    delete env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
    delete env.CODEX_SHELL;
  }
  const session = await openSession({ ...engine, env }, 'Reply over ACP.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.readLaunchEnvironment()).toEqual({
      PATH: [join(engine.cwd, 'scripts', 'shims'), launch === 'override' ? requestPath : 'fixture-inherited-bin'].filter(Boolean).join(delimiter),
    });
    await engine.vendor.say('The ACP answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}));
