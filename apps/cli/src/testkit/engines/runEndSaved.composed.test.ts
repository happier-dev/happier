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
    await vi.waitFor(async () => expect((await readRetainedExecutionRunRecords())[0]?.state.latestToolResult).toBeDefined(), { timeout: 15_000 });
    const savedStatuses = async () => (await readRetainedExecutionRunRecords()).map(record => record.state.status);
    expect(await savedStatuses()).toEqual(['running']);
    disk.refuseNext = true;
    await conversation.dispose();
    // The Run had answered, so its end keeps that result.
    await vi.waitFor(async () => expect(await savedStatuses()).toEqual(['succeeded']), { timeout: 15_000 });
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
      await vi.waitFor(() => expect(conversation.readRun()?.status).not.toBe('running'), { timeout: 15_000 });
    } finally {
      written.resolve();
      await ended;
    }
    expect((await readRetainedExecutionRunRecords()).map(({ state }) => ({ status: state.status, answer: state.latestToolResult })))
      .toEqual([{ status: 'succeeded', answer: 'Hello' }]);
  });
});

it('saves an interrupted Run as host loss and resumes its vendor conversation', async () => {
  await withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    await engine.vendor.say('Partial answer');
    await vi.waitFor(async () => expect((await readRetainedExecutionRunRecords())[0]?.state.resumeHandle).toBeTruthy(), { timeout: 15_000 });
    const resumeHandle = (await readRetainedExecutionRunRecords())[0]?.state.resumeHandle;
    await conversation.dispose();
    expect((await readRetainedExecutionRunRecords())[0]?.state).toMatchObject({
      status: 'failed',
      error: { code: 'execution_run_host_lost' },
      resumeHandle,
    });

    const reopened = await conversation.reopenAfterHostExit('Continue the work');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      expect(engine.vendor.prompts[1]?.resumed).toBe(engine.vendor.prompts[0]?.conversation);
      await engine.vendor.say('Resumed answer');
      await engine.vendor.finishTurn();
      expect((await reopened.outcome()).status).toBe('completed');
    } finally {
      await reopened.dispose();
    }
  });
});

it('saves an explicitly stopped working Run as cancelled', async () => {
  await withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      expect(await conversation.stopRun()).toMatchObject({ ok: true, status: 'cancelled' });
      expect((await readRetainedExecutionRunRecords())[0]?.state.status).toBe('cancelled');
    } finally {
      await conversation.dispose();
    }
  });
});
