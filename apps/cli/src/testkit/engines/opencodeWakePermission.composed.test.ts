import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { openSession } from './host';
import { withOpenCodeEngine } from './opencode';

it('OpenCode V2 background shell wake refuses the write after a guest turn', () => withOpenCodeEngine(async engine => {
  const prompt = 'Launch a background command';
  const home = await createProtectedFirstInputHomeHarness();
  try {
    const stored = await home.createSession(prompt, {
      enqueueViaAccountHttp: true,
      enqueueImmediately: false,
      metadata: { path: engine.cwd, flavor: 'opencode' },
    });
    try {
      await stored.enqueueSharedInput(prompt);
      const requestIds = new Set<string>();
      const session = await openSession({ ...engine, onAgentState: state => {
        for (const id of Object.keys(state.requests ?? {})) requestIds.add(id);
      } }, null, undefined, undefined, stored);
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts.map(input => input.text)).toEqual([expect.stringContaining(prompt)]));
        const shell = engine.vendor.launchBackgroundShell('echo SHELL_DONE');
        await engine.vendor.say('The shell has started.');
        await engine.vendor.finishTurn();
        await vi.waitFor(async () => {
          const projection = await stored.client.readSessionTurnsProjection();
          expect(projection?.turns).toMatchObject([{ status: 'completed' }]);
        }, { timeout: 10_000 });

        engine.vendor.finishBackgroundShell(shell, { state: 'completed', exit: 0, output: 'SHELL_DONE\n' }, 'wake');
        const marker = join(engine.cwd, 'wake-write.txt');
        const permission = engine.vendor.askForTool({ name: 'Bash', input: { command: 'echo made > wake-write.txt' } },
          () => writeFile(marker, 'made\n'));
        const first = await Promise.race([
          vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
          permission,
        ]);
        expect(first).toBe('refused');
        expect(requestIds.size).toBe(0);
        await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        expect(engine.vendor.prompts).toHaveLength(1);
      } finally { await session.dispose(); }
    } finally { await stored.close(); }
  } finally { await home.close(); }
}, 'managed-v2'), 60_000);
