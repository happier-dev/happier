import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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
  ['Codex', withCodexEngine],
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

// The computer sends the Agent's own history of this conversation. The Run can't prove which one that is, so its own report would count twice.
it.each(engines)('leaves the use of a direct %s Run to the history its computer sends', async (_name, withEngine) => {
  const posted: string[] = [];
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/v2/usage-events')) posted.push(request.url);
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await withEngine(async engine => {
      const run = await answerOnce(engine, { homeUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
      await run.dispose();
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  expect(posted).toEqual([]);
});
