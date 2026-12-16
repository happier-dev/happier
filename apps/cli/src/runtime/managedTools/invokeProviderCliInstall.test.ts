import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { InstallProviderCliResult } from '@happier-dev/cli-common/providers';

import { waitForCondition } from '@/testkit/async/waitFor';

import { invokeProviderCliInstall } from './invokeProviderCliInstall';

describe('invokeProviderCliInstall', () => {
  it.skipIf(process.platform === 'win32').each(['abort', 'timeout'] as const)('waits for the vendor installer to stop after %s', async (stop) => {
    const root = mkdtempSync(join(tmpdir(), 'happier-provider-install-cancel-'));
    const shellInit = join(root, 'bash-env');
    const vendorScript = join(root, 'vendor.cjs');
    const ready = join(root, 'ready.json');
    // Stub the vendor download at its shell boundary, leaving its real Bash pipeline and child intact.
    writeFileSync(shellInit, `curl() { printf '%s\\n' 'exec "$HAPPIER_TEST_NODE" "$HAPPIER_TEST_VENDOR_SCRIPT"'; }\n`);
    writeFileSync(vendorScript, `
      const { writeFileSync, renameSync } = require('node:fs');
      const server = require('node:net').createServer(socket => socket.end());
      server.listen(0, '127.0.0.1', () => {
        const path = process.env.HAPPIER_TEST_VENDOR_READY;
        writeFileSync(path + '.tmp', JSON.stringify({ pid: process.pid, port: server.address().port }));
        renameSync(path + '.tmp', path);
      });
    `);
    const controller = new AbortController();
    const cancelled = new Error('test cancelled provider install');
    let terminated = false;
    const install = invokeProviderCliInstall({
      agentId: 'goose',
      params: { skipIfInstalled: false },
      signal: controller.signal,
      env: {
        ...process.env,
        HOME: root,
        HAPPIER_HOME_DIR: root,
        BASH_ENV: shellInit,
        HAPPIER_TEST_NODE: process.execPath,
        HAPPIER_TEST_VENDOR_SCRIPT: vendorScript,
        HAPPIER_TEST_VENDOR_READY: ready,
        HAPPIER_VENDOR_INSTALL_TIMEOUT_MS: stop === 'timeout' ? '5000' : '0',
      },
    });
    try {
      await waitForCondition(() => existsSync(ready), { timeoutMs: 4500, label: 'vendor listening socket' });
      const vendor: { pid: number; port: number } = JSON.parse(readFileSync(ready, 'utf8'));
      if (stop === 'abort') controller.abort(cancelled);
      const result = await install;
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Stopped installer reported success');
      expect(result.errorMessage).toContain(stop === 'abort' ? cancelled.message : 'timed out');
      const socket = connect(vendor.port, '127.0.0.1');
      try {
        await expect(once(socket, 'connect')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
        terminated = true;
      } finally {
        socket.destroy();
      }
    } finally {
      controller.abort(cancelled);
      await install.catch(() => {});
      if (!terminated && existsSync(ready)) {
        const vendor: { pid: number } = JSON.parse(readFileSync(ready, 'utf8'));
        try {
          process.kill(vendor.pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns unsupported-platform when the current platform cannot install provider CLIs', async () => {
    const result = await invokeProviderCliInstall({
      agentId: 'codex',
      nodePlatform: 'aix',
      installProviderCli: vi.fn(),
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'unsupported-platform',
      errorMessage: 'Unsupported platform: aix',
      logPath: null,
    });
  });

  it('keeps vendor recipe execution disabled for dry-run installs', async () => {
    const installProviderCli = vi.fn<(...args: any[]) => Promise<InstallProviderCliResult>>().mockResolvedValue({
      ok: true,
      alreadyInstalled: false,
      logPath: '/tmp/install.log',
      plan: {
        providerId: 'codex',
        title: 'OpenAI Codex CLI',
        binaries: ['codex'],
        platform: 'linux',
        docsUrl: 'https://github.com/openai/codex',
        commands: [],
        requiresAdmin: false,
        installMode: 'github_release_binary',
        managedInstall: {
          kind: 'github_release_binary',
          githubRepo: 'openai/codex',
          binaryName: 'codex',
        },
      },
    });

    const result = await invokeProviderCliInstall({
      agentId: 'codex',
      nodePlatform: 'linux',
      params: { dryRun: true },
      env: { TEST_ENV: '1' },
      installProviderCli,
    });

    expect(installProviderCli).toHaveBeenCalledWith({
      providerId: 'codex',
      platform: 'linux',
      dryRun: true,
      skipIfInstalled: true,
      allowVendorRecipeExecution: false,
      env: { TEST_ENV: '1' },
    });
    expect(result).toEqual({
      ok: true,
      alreadyInstalled: false,
      logPath: '/tmp/install.log',
      plan: expect.objectContaining({
        providerId: 'codex',
        installMode: 'github_release_binary',
      }),
    });
  });

  it('defaults vendor recipe execution on for explicit real installs', async () => {
    const installProviderCli = vi.fn<(...args: any[]) => Promise<InstallProviderCliResult>>().mockResolvedValue({
      ok: true,
      alreadyInstalled: false,
      logPath: '/tmp/claude-install.log',
      plan: {
        providerId: 'claude',
        title: 'Claude Code CLI',
        binaries: ['claude'],
        platform: 'linux',
        docsUrl: 'https://claude.ai',
        commands: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://claude.ai/install.sh | bash'], requiresAdmin: false, note: null }],
        requiresAdmin: false,
        installMode: 'vendor_recipe',
        managedInstall: null,
      },
    });

    await invokeProviderCliInstall({
      agentId: 'claude',
      nodePlatform: 'linux',
      installProviderCli,
    });

    expect(installProviderCli).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'claude',
        dryRun: false,
        allowVendorRecipeExecution: true,
      }),
    );
  });

  it('treats force installs as skipIfInstalled false', async () => {
    const installProviderCli = vi.fn<(...args: any[]) => Promise<InstallProviderCliResult>>().mockResolvedValue({
      ok: true,
      alreadyInstalled: false,
      logPath: null,
      plan: {
        providerId: 'gemini',
        title: 'Google Gemini CLI',
        binaries: ['gemini'],
        platform: 'linux',
        docsUrl: 'https://goo.gle/gemini-cli-auth-docs',
        commands: [],
        requiresAdmin: false,
        installMode: 'managed_package',
        managedInstall: {
          kind: 'managed_package',
          packageName: '@google/gemini-cli',
          binaryName: 'gemini',
        },
      },
    });

    await invokeProviderCliInstall({
      agentId: 'gemini',
      nodePlatform: 'linux',
      params: { skipIfInstalled: false },
      installProviderCli,
    });

    expect(installProviderCli).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'gemini',
        skipIfInstalled: false,
        allowVendorRecipeExecution: true,
      }),
    );
  });

  it('passes allowVendorRecipeExecution through when explicitly set', async () => {
    const installProviderCli = vi.fn<(...args: any[]) => Promise<InstallProviderCliResult>>().mockResolvedValue({
      ok: true,
      alreadyInstalled: false,
      logPath: '/tmp/claude-install.log',
      plan: {
        providerId: 'claude',
        title: 'Claude Code CLI',
        binaries: ['claude'],
        platform: 'linux',
        docsUrl: 'https://claude.ai',
        commands: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://claude.ai/install.sh | bash'], requiresAdmin: false, note: null }],
        requiresAdmin: false,
        installMode: 'vendor_recipe',
        managedInstall: null,
      },
    });

    await invokeProviderCliInstall({
      agentId: 'claude',
      nodePlatform: 'linux',
      params: { allowVendorRecipeExecution: true },
      installProviderCli,
    });

    expect(installProviderCli).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'claude',
        allowVendorRecipeExecution: true,
      }),
    );
  });

  it('maps no-recipe failures to install-not-available', async () => {
    const installProviderCli = vi.fn<(...args: any[]) => Promise<InstallProviderCliResult>>().mockResolvedValue({
      ok: false,
      errorCode: 'no-recipe',
      errorMessage: 'No auto-install recipe available for kiro on linux.',
      plan: null,
      logPath: null,
    });

    const result = await invokeProviderCliInstall({
      agentId: 'kiro',
      nodePlatform: 'linux',
      installProviderCli,
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'install-not-available',
      errorMessage: 'No auto-install recipe available for kiro on linux.',
      logPath: null,
    });
  });
});
