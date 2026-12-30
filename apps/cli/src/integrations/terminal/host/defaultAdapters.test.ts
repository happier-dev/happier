import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { createHerdrTerminalHostAdapter } from '@/integrations/herdr/adapter';

import type { TerminalHostAdapter } from './_types';
import { createDefaultTerminalHostAdapterInventory } from './defaultAdapters';
import { resolveTerminalHost } from './resolveTerminalHost';

function adapter(kind: TerminalHostAdapter['kind']): TerminalHostAdapter {
  return {
    kind,
    createOrAttachHost: vi.fn(),
    injectUserPrompt: vi.fn(),
    interruptTurn: vi.fn(),
    evaluateLiveness: vi.fn(),
    dispose: vi.fn(),
  };
}

describe('default terminal host adapter inventory', () => {
  it('registers a supported Herdr adapter for an explicit Herdr preference', async () => {
    const herdr = adapter('herdr');
    const createHerdr = vi.fn(() => herdr);
    const result = await createDefaultTerminalHostAdapterInventory({
      happyHomeDir: '/tmp/happier',
      platform: 'linux',
      preference: 'herdr',
      dependencies: {
        isTmuxAvailable: async () => false,
        resolveZellijRuntimeBinary: async () => null,
        prepareZellijSocketDir: async () => undefined,
        resolveZellijSocketDir: () => '/tmp/happier/zellij',
        createTmuxTerminalHostAdapter: vi.fn(() => adapter('tmux')),
        createZellijTerminalHostAdapter: vi.fn(() => adapter('zellij')),
        createPtyTerminalHostAdapter: vi.fn(() => adapter('pty')),
        resolveHerdrRuntimeBinary: vi.fn(async () => '/managed/herdr'),
        createHerdrTerminalHostAdapter: createHerdr,
      },
    });
    expect(result.adapters.herdr).toBe(herdr);
    expect(createHerdr).toHaveBeenCalledWith(expect.objectContaining({ binary: '/managed/herdr' }));
  });

  it('recovers an existing Herdr attachment with a binary that is looked up when needed', async () => {
    const resolveHerdrRuntimeBinary = vi.fn(async () => '/managed/herdr');
    const createHerdr = vi.fn<typeof createHerdrTerminalHostAdapter>(() => adapter('herdr'));
    await createDefaultTerminalHostAdapterInventory({
      happyHomeDir: '/tmp/happier',
      platform: 'linux',
      preference: 'herdr',
      forExistingAttachments: true,
      dependencies: {
        isTmuxAvailable: async () => false,
        resolveZellijRuntimeBinary: async () => null,
        prepareZellijSocketDir: async () => undefined,
        resolveZellijSocketDir: () => '/tmp/happier/zellij',
        createTmuxTerminalHostAdapter: vi.fn(() => adapter('tmux')),
        createZellijTerminalHostAdapter: vi.fn(() => adapter('zellij')),
        createPtyTerminalHostAdapter: vi.fn(() => adapter('pty')),
        resolveHerdrRuntimeBinary,
        createHerdrTerminalHostAdapter: createHerdr,
      },
    });
    const binary = createHerdr.mock.calls[0]?.[0].binary;
    await expect(typeof binary === 'function' ? binary() : binary).resolves.toBe('/managed/herdr');
  });

  it.each([
    { failure: 'socket setup', preference: 'zellij', forExistingAttachments: false },
    { failure: 'binary lookup', preference: 'auto', forExistingAttachments: true },
  ] as const)('keeps tmux available when Zellij fails at $failure', async ({
    failure, preference, forExistingAttachments,
  }) => {
    const tmux = adapter('tmux');
    const denied = new Error('Zellij setup denied', { cause: { code: 'EACCES' } });
    const inventory = await createDefaultTerminalHostAdapterInventory({
      happyHomeDir: '/tmp/happier',
      platform: 'linux',
      preference,
      forExistingAttachments,
      dependencies: {
        isTmuxAvailable: async () => true,
        resolveZellijRuntimeBinary: async () => {
          if (failure === 'binary lookup') throw denied;
          return '/managed/zellij';
        },
        prepareZellijSocketDir: async () => { throw denied; },
        resolveZellijSocketDir: () => '/tmp/happier/zellij',
        createTmuxTerminalHostAdapter: () => tmux,
        createZellijTerminalHostAdapter: () => adapter('zellij'),
        createPtyTerminalHostAdapter: () => adapter('pty'),
        resolveHerdrRuntimeBinary: async () => null,
        createHerdrTerminalHostAdapter: () => adapter('herdr'),
      },
    });

    const platform = { os: 'linux', arch: 'x64' } as const;
    expect(resolveTerminalHost({ ...inventory, platform, preference: 'tmux' })).toMatchObject({
      status: 'resolved', adapter: tmux,
    });
    expect(resolveTerminalHost({ ...inventory, platform, preference: { kind: 'zellij' } })).toMatchObject({
      status: 'disabled', reason: 'zellij_unavailable', message: denied.message,
    });
  });

  it('builds one shared Unix inventory for plugin selection and daemon recovery', async () => {
    const tmux = adapter('tmux');
    const zellij = adapter('zellij');
    const createTmux = vi.fn(() => tmux);
    const createZellij = vi.fn(() => zellij);

    const result = await createDefaultTerminalHostAdapterInventory({
      happyHomeDir: '/tmp/happier',
      platform: 'linux',
      preference: 'auto',
      dependencies: {
        isTmuxAvailable: async () => true,
        resolveZellijRuntimeBinary: async () => '/managed/zellij',
        prepareZellijSocketDir: async () => undefined,
        resolveZellijSocketDir: () => '/tmp/happier/zellij',
        createTmuxTerminalHostAdapter: createTmux,
        createZellijTerminalHostAdapter: createZellij,
        createPtyTerminalHostAdapter: vi.fn(() => adapter('pty')),
        resolveHerdrRuntimeBinary: vi.fn(async () => null),
        createHerdrTerminalHostAdapter: vi.fn(() => adapter('herdr')),
      },
    });

    expect(result).toEqual({
      adapters: { tmux, zellij },
      tmuxAvailable: true,
      zellijAvailable: true,
    });
    expect(createTmux).toHaveBeenCalledOnce();
    expect(createZellij).toHaveBeenCalledWith({
      zellijBinary: '/managed/zellij',
      socketDir: '/tmp/happier/zellij',
    });
  });

  it.skipIf(process.platform === 'win32')('does not use a Session-only Agent Manager installation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-agent-manager-installation-'));
    const sessionBinary = join(directory, 'agent-manager');
    try {
      await writeFile(sessionBinary, '#!/bin/sh\nprintf "agent-manager 0.50.0\\n"\n', { mode: 0o700 });
      vi.stubEnv('AGENT_MANAGER_BIN_PATH', process.execPath);

      const inventory = await createDefaultTerminalHostAdapterInventory({
        happyHomeDir: directory,
        preference: 'agent_manager',
        environment: { AGENT_MANAGER_BIN_PATH: sessionBinary },
        dependencies: {
          isTmuxAvailable: async () => true,
          resolveZellijRuntimeBinary: async () => null,
          prepareZellijSocketDir: async () => undefined,
          resolveZellijSocketDir: () => directory,
          createTmuxTerminalHostAdapter: () => adapter('tmux'),
          createZellijTerminalHostAdapter: () => adapter('zellij'),
          createPtyTerminalHostAdapter: () => adapter('pty'),
          resolveHerdrRuntimeBinary: async () => null,
          createHerdrTerminalHostAdapter: () => adapter('herdr'),
        },
      });

      expect(inventory.adapters.agent_manager).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('uses the Windows console adapter and skips unrequested zellij discovery on Windows', async () => {
    const windowsConsole = adapter('pty');
    const resolveZellijRuntimeBinary = vi.fn(async () => '/managed/zellij.exe');
    const createPtyTerminalHostAdapter = vi.fn(() => windowsConsole);
    const promptSubmitVerification = {
      shouldVerifyAfterSubmit: vi.fn(() => true),
      verifyAfterSubmit: vi.fn(() => false),
    };

    const result = await createDefaultTerminalHostAdapterInventory({
      happyHomeDir: 'C:\\happier',
      platform: 'win32',
      preference: 'auto',
      promptSubmitVerification,
      dependencies: {
        isTmuxAvailable: vi.fn(async () => true),
        resolveZellijRuntimeBinary,
        prepareZellijSocketDir: vi.fn(async () => undefined),
        resolveZellijSocketDir: vi.fn(() => 'C:\\happier\\zellij'),
        createTmuxTerminalHostAdapter: vi.fn(() => adapter('tmux')),
        createZellijTerminalHostAdapter: vi.fn(() => adapter('zellij')),
        createPtyTerminalHostAdapter,
        resolveHerdrRuntimeBinary: vi.fn(async () => null),
        createHerdrTerminalHostAdapter: vi.fn(() => adapter('herdr')),
      },
    });

    expect(result).toEqual({
      adapters: { pty: windowsConsole },
      tmuxAvailable: false,
      zellijAvailable: false,
    });
    expect(createPtyTerminalHostAdapter).toHaveBeenCalledWith({ promptSubmitVerification });
    expect(resolveZellijRuntimeBinary).not.toHaveBeenCalled();
  });
});
