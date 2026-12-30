import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { withTempDir } from '@/testkit/fs/tempDir';
import { withGeminiEngine } from './acp';
import { startRun } from './host';

it('keeps ACP text around a tool call in separate paragraphs in a Run', () => withTempDir('acp-tool-text-', async home => {
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  reloadConfiguration();
  try {
    await withGeminiEngine(async engine => {
      const run = await startRun(engine, 'First prompt');
      try {
        await vi.waitFor(() => expect({ prompts: engine.vendor.prompts.length, error: run.readRun()?.error?.message })
          .toEqual({ prompts: 1, error: undefined }), { timeout: 15_000 });
        await engine.vendor.say('I checked the file.');
        const permission = engine.vendor.askForTool({ name: 'Bash', input: { command: 'cat example.txt' } });
        await vi.waitFor(() => expect(run.openAsks).toBe(1));
        await run.answer('approved');
        await permission;
        await engine.vendor.say('Done.');
        await engine.vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
        expect(run.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'I checked the file.\n\nDone.' });
      } finally { await run.dispose(); }
    });
  } finally {
    vi.unstubAllEnvs();
    reloadConfiguration();
  }
}), 30_000);
