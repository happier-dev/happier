import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleAttachCommand } from '@/cli/commands/attach';
import { managedHerdrCoreTerminal, withHerdrCoreApi, type HerdrCoreApi } from '@/integrations/herdrCore/herdrCoreApi.testkit';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withSocketTempDir } from '@/testkit/fs/tempDir';

const SESSION_ID = 'core-attach-session';
const SESSION_NAME = 'happier-claude-1';

function terminalOn(socketPath: string) {
  return { mode: 'herdr_core' as const, herdrCore: { sessionName: SESSION_NAME, socketPath, terminalId: 't7' } };
}

function attachLocal(socketPath: string): Promise<void> {
  return handleAttachCommand([SESSION_ID], {
    readCredentialsFn: async () => null,
    readTerminalAttachmentInfoFn: async () => ({
      version: 1, sessionId: SESSION_ID, updatedAt: 1, terminal: terminalOn(socketPath),
    }),
  });
}

/** Use the actual Core socket client and external viewer process boundary. */
async function withCoreViewer(run: (core: HerdrCoreApi, viewerCalls: string) => Promise<void>): Promise<void> {
  await withHerdrCoreApi(async (core) => {
    await withSocketTempDir(async (dir) => {
      const viewerCalls = join(dir, 'viewer-calls');
      await writeFile(join(dir, 'hc'), '#!/bin/sh\nprintf \'%s\\n\' "$HC_SOCKET" "$@" >> "$HAPPIER_TEST_HC_CALL"\n', { mode: 0o700 });
      vi.stubEnv('PATH', dir);
      vi.stubEnv('HAPPIER_TEST_HC_CALL', viewerCalls);
      await run(core, viewerCalls);
    });
  });
}

describe.skipIf(process.platform === 'win32')('happier attach to herdr-core', () => {
  beforeEach(() => {
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`CLI requested exit ${code}`); });
    vi.stubEnv('HC_TERMINAL_ID', undefined);
    vi.stubEnv('HC_TERMINAL_SOCKET', undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('uses the recorded core socket even when that core is unavailable', async () => {
    await withSocketTempDir(async (dir) => {
      await expect(attachLocal(join(dir, 'unavailable.sock'))).rejects.toMatchObject({ kind: 'unreachable' });
    });
  });

  it('opens the exact live terminal from same-machine Session metadata', async () => {
    await withCoreViewer(async (core, viewerCalls) => {
      core.addTerminal({ address: 't7', ...managedHerdrCoreTerminal(SESSION_NAME) });
      // A matching terminal id on another Core can attach here. The selected socket outranks the ambient default.
      vi.stubEnv('HC_TERMINAL_ID', 't7');
      vi.stubEnv('HC_TERMINAL_SOCKET', join(core.socketPath, '..', 'other.sock'));
      vi.stubEnv('HC_SOCKET', '/ambient.sock');
      const rawSession = createSessionRecordFixture({
        id: SESSION_ID,
        active: true,
        encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId: 'local-machine', path: '/repo', flavor: 'claude', terminal: terminalOn(core.socketPath) }),
      });
      await handleAttachCommand([SESSION_ID], {
        readCredentialsFn: async () => ({ token: 'test-token', encryption: null }),
        readActiveMachineIdFn: async () => 'local-machine',
        fetchSessionByIdFn: async () => rawSession,
        getAccountEncryptionCurrentnessFn: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
        readTerminalAttachmentInfoFn: async () => null,
      });
      await expect(readFile(viewerCalls, 'utf8')).resolves.toBe(`${core.socketPath}\nattach\nt7\n`);
    });
  });

  it('names a running session terminal on the same core without opening a second viewer', async () => {
    await withCoreViewer(async (core, viewerCalls) => {
      core.addTerminal({ address: 't7', ...managedHerdrCoreTerminal(SESSION_NAME) });
      vi.stubEnv('HC_TERMINAL_SOCKET', core.socketPath);
      vi.stubEnv('HC_TERMINAL_ID', 't3');
      await expect(attachLocal(core.socketPath)).rejects.toThrow(/terminal t7.*switch to that terminal/i);
      vi.stubEnv('HC_TERMINAL_ID', 't7');
      await expect(attachLocal(core.socketPath)).rejects.toThrow(/already is the session terminal/);
      await expect(readFile(viewerCalls)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it('refuses a core address reused for another session, finished, or missing', async () => {
    await withCoreViewer(async (core, viewerCalls) => {
      const terminal = core.addTerminal({ address: 't7', ...managedHerdrCoreTerminal('happier-claude-other') });
      await expect(attachLocal(core.socketPath)).rejects.toThrow(/no longer runs this session/);
      Object.assign(terminal, managedHerdrCoreTerminal(SESSION_NAME), { state: 'finished' });
      await expect(attachLocal(core.socketPath)).rejects.toThrow(/no longer runs this session/);
      core.terminals.delete('t7');
      await expect(attachLocal(core.socketPath)).rejects.toThrow(/no longer runs this session/);
      await expect(readFile(viewerCalls)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it('refuses to point an in-core user at a shell that retained the session label', async () => {
    await withCoreViewer(async (core, viewerCalls) => {
      core.addTerminal({ address: 't7', labels: { 'happier.session': SESSION_NAME }, argv: ['/bin/bash'] });
      vi.stubEnv('HC_TERMINAL_ID', 't3');
      vi.stubEnv('HC_TERMINAL_SOCKET', core.socketPath);
      await expect(attachLocal(core.socketPath)).rejects.toThrow(/no longer runs this session/);
      await expect(readFile(viewerCalls)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });
});
