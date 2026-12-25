import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecords } from '@/daemon/executionRunRegistry';
import { withCodexEngine } from './codex';
import { startRun } from './host';

const disk = vi.hoisted(() => ({ refuseNext: false }));

// Only the disk is simulated: it refuses one write of a Run's saved state.
vi.mock('@/utils/fs/protectedLocalState', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils/fs/protectedLocalState')>();
  return { ...actual, writeProtectedLocalStateFileAtomic: async (...args: Parameters<typeof actual.writeProtectedLocalStateFileAtomic>) => {
    if (disk.refuseNext && basename(args[0]).startsWith('state-')) {
      disk.refuseNext = false;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return await actual.writeProtectedLocalStateFileAtomic(...args);
  } };
});
// Isolate only the OS-user startup lock of the Codex client.
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: process.env.TMPDIR || actual.userInfo().homedir }) };
});

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-run-end-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

it('saves the end of a Run again when the disk refused it the first time', async () => {
  await withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    await engine.vendor.say('Hello');
    await engine.vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
    // The answer is saved a moment after the turn ends.
    await vi.waitFor(async () => expect((await readRetainedExecutionRunRecords())[0]?.state.latestToolResult).toBeDefined());
    const savedStatuses = async () => (await readRetainedExecutionRunRecords()).map(record => record.state.status);
    expect(await savedStatuses()).toEqual(['running']);
    disk.refuseNext = true;
    await conversation.dispose();
    // The Run had answered, so its end keeps that result.
    await vi.waitFor(async () => expect(await savedStatuses()).toEqual(['succeeded']));
    expect(disk.refuseNext).toBe(false);
  });
});
