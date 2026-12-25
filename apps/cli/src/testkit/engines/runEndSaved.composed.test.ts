import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecords } from '@/daemon/executionRunRegistry';
import { withCodexEngine } from './codex';
import { startRun } from './host';

const disk = vi.hoisted(() => ({ refuseNext: false, slow: async () => {} }));

// Only the disk is simulated: it refuses one write of a Run's saved state, or takes its time.
vi.mock('@/utils/fs/protectedLocalState', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils/fs/protectedLocalState')>();
  return { ...actual, writeProtectedLocalStateFileAtomic: async (...args: Parameters<typeof actual.writeProtectedLocalStateFileAtomic>) => {
    if (disk.refuseNext && basename(args[0]).startsWith('state-')) {
      disk.refuseNext = false;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    if (basename(args[0]).startsWith('state-')) await disk.slow();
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
  disk.slow = async () => {};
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

it('keeps the first answer of a Run whose host ends before the start is noted on the disk', async () => {
  await withCodexEngine(async engine => {
    const written = Promise.withResolvers<void>();
    // The disk is slow from the moment the Agent has the message.
    disk.slow = async () => { if (engine.vendor.prompts.length > 0) await written.promise; };
    const conversation = await startRun(engine, 'First message');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    await engine.vendor.say('Hello');
    await engine.vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
    const ended = conversation.dispose();
    try {
      await vi.waitFor(() => expect(conversation.readRun()?.status).not.toBe('running'));
    } finally {
      written.resolve();
      await ended;
    }
    expect((await readRetainedExecutionRunRecords()).map(({ state }) => ({ status: state.status, answer: state.latestToolResult })))
      .toEqual([{ status: 'succeeded', answer: 'Hello' }]);
  });
});
