import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { startRun } from './host';
import { withPiEngine } from './pi';
import type { SimulatedEngine } from './types';

// Isolate only the OS-user startup lock of the Codex client.
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: actual.tmpdir() }) };
});

type WithEngine = (run: (engine: SimulatedEngine) => Promise<void>) => Promise<void>;
const engines: readonly (readonly [string, WithEngine])[] = [
  ['Claude', withClaudeEngine],
  ['Codex', run => withCodexEngine(run, start => expect(start.experimentalRawEvents).toBe(true))],
  ['Pi', withPiEngine],
];
const USE = { input: 8, output: 4 };

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-run-usage-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

async function answerOnce(engine: SimulatedEngine, options: Parameters<typeof startRun>[2]) {
  const run = await startRun(engine, 'Do the work', { bounded: true, ...options });
  await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
  await engine.vendor.say('Done', USE);
  await engine.vendor.finishTurn();
  await vi.waitFor(() => expect(run.readRun()?.status).toBe('succeeded'), { timeout: 5_000 });
  return run;
}

it.each(engines)('tells a Workflow what its %s Run used', async (_name, withEngine) => {
  await withEngine(async engine => {
    const run = await answerOnce(engine, { workflowRunId: 'workflow' });
    expect(await run.readUsage()).toEqual({ inputTokens: USE.input, outputTokens: USE.output });
    await run.dispose();
  });
});
