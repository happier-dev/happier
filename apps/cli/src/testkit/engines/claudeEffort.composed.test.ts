import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { withTempDir } from '@/testkit/fs/tempDir';
import { withClaudeEngine } from './claude';
import { openSession, startRun } from './host';

it.each([
  { surface: 'Session', start: openSession, model: 'claude-sonnet-5-5' },
  { surface: 'Run', start: startRun, model: 'claude-sonnet-5-5' },
  { surface: 'Session', start: openSession, model: 'claude-haiku-5-5' },
  { surface: 'Run', start: startRun, model: 'claude-haiku-5-5' },
])('sends the chosen effort from a Claude $surface with $model', ({ start, model }) =>
  withTempDir('happier-claude-effort-home-', async home => {
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    try {
      await withClaudeEngine(async engine => {
        const conversation = await start({ ...engine, model, effort: 'xhigh' }, 'Explain this change');
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
          expect(engine.vendor.prompts[0]).toMatchObject({ model, effort: 'xhigh' });
          await engine.vendor.finishTurn();
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        } finally {
          await conversation.dispose();
        }
      });
    } finally {
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }),
);
