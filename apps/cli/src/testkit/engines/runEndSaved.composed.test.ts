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
  disk.refuseNext = false;
  disk.slow = async () => {};
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

it('saves the answer at shutdown after the disk refused a checkpoint', async () => {
  await withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.say('Hello');
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecords())[0]?.state.resumeHandle).toBeTruthy(), { timeout: 15_000 });
      disk.refuseNext = true;
      await engine.vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
      await vi.waitFor(() => expect(disk.refuseNext).toBe(false), { timeout: 15_000 });
    } finally {
      await conversation.dispose();
    }
    await expectSavedAnswer();
  });
});

it('keeps the first answer of a Run whose host ends while a startup checkpoint is waiting on the disk', async () => {
  await withCodexEngine(async engine => {
    const written = Promise.withResolvers<void>();
    let writeWaiting = false;
    disk.slow = async () => {
      if (engine.vendor.prompts.length === 0) return;
      writeWaiting = true;
      await written.promise;
    };
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await vi.waitFor(() => expect(writeWaiting).toBe(true), { timeout: 5_000 });
      await engine.vendor.say('Hello');
      await engine.vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
    } finally {
      const ended = conversation.dispose();
      written.resolve();
      await ended;
    }
    await expectSavedAnswer();
  });
});

async function expectSavedAnswer() {
  const saved = await readRetainedExecutionRunRecords();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    ownerPid: null,
    state: {
      status: 'running', turnInFlight: false, latestToolResult: 'Hello',
      inputTurns: { last: { state: 'completed' } },
    },
  });
}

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
