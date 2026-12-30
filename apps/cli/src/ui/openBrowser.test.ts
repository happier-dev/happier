import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { logger } from '@/ui/logger';
import { openBrowser } from './openBrowser';

const openMock = vi.hoisted(() => vi.fn());

vi.mock('open', () => ({ default: openMock }));

const envScope = createEnvKeyScope([
  'CI',
  'DISPLAY',
  'HAPPIER_NO_BROWSER_OPEN',
  'HEADLESS',
  'PATH',
  'WAYLAND_DISPLAY',
  'WSL_DISTRO_NAME',
  'WSL_INTEROP',
]);

function overrideProcessRuntime({ platform, bunVersion }: { platform: NodeJS.Platform; bunVersion?: string }): () => void {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const versionsDescriptor = Object.getOwnPropertyDescriptor(process, 'versions');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  Object.defineProperty(process, 'versions', {
    value: { ...process.versions, ...(bunVersion ? { bun: bunVersion } : {}) },
    configurable: true,
  });
  return () => {
    if (platformDescriptor) Object.defineProperty(process, 'platform', platformDescriptor);
    if (versionsDescriptor) Object.defineProperty(process, 'versions', versionsDescriptor);
  };
}

function trySetStdoutIsTty(value: boolean): (() => void) | null {
  const desc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  try {
    Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true });
    return () => {
      try {
        if (desc) {
          Object.defineProperty(process.stdout, 'isTTY', desc);
        }
      } catch {
        // ignore restore failures
      }
    };
  } catch {
    return null;
  }
}

describe('openBrowser', () => {
  it('returns false on interactive Linux without a graphical session', async () => {
    const restoreTty = trySetStdoutIsTty(true);
    const restoreRuntime = overrideProcessRuntime({ platform: 'linux', bunVersion: '1.3.5' });
    envScope.patch({
      CI: undefined,
      DISPLAY: undefined,
      HAPPIER_NO_BROWSER_OPEN: undefined,
      HEADLESS: undefined,
      WAYLAND_DISPLAY: undefined,
      WSL_DISTRO_NAME: undefined,
      WSL_INTEROP: undefined,
    });
    openMock.mockResolvedValue(undefined);

    try {
      const ok = await openBrowser('https://example.com');
      expect(ok).toBe(false);
      expect(openMock).not.toHaveBeenCalled();
    } finally {
      openMock.mockReset();
      envScope.restore();
      restoreRuntime();
      restoreTty?.();
    }
  });

  it('returns false when the bundled Linux runtime cannot execute xdg-open', async () => {
    const pathDir = await mkdtemp(join(tmpdir(), 'happier-browser-no-opener-'));
    const restoreTty = trySetStdoutIsTty(true);
    const restoreRuntime = overrideProcessRuntime({ platform: 'linux', bunVersion: '1.3.5' });
    envScope.patch({
      CI: undefined,
      DISPLAY: ':0',
      HAPPIER_NO_BROWSER_OPEN: undefined,
      HEADLESS: undefined,
      PATH: pathDir,
      WAYLAND_DISPLAY: undefined,
      WSL_DISTRO_NAME: undefined,
      WSL_INTEROP: undefined,
    });
    openMock.mockResolvedValue(undefined);

    try {
      const ok = await openBrowser('https://example.com');
      expect(ok).toBe(false);
      expect(openMock).not.toHaveBeenCalled();
    } finally {
      openMock.mockReset();
      envScope.restore();
      restoreRuntime();
      restoreTty?.();
      await rm(pathDir, { recursive: true, force: true });
    }
  });

  it('opens normally when the bundled Linux runtime has a graphical session and xdg-open', async () => {
    const pathDir = await mkdtemp(join(tmpdir(), 'happier-browser-opener-'));
    const openerPath = join(pathDir, 'xdg-open');
    await writeFile(openerPath, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(openerPath, 0o755);
    const restoreTty = trySetStdoutIsTty(true);
    const restoreRuntime = overrideProcessRuntime({ platform: 'linux', bunVersion: '1.3.5' });
    envScope.patch({
      CI: undefined,
      DISPLAY: ':0',
      HAPPIER_NO_BROWSER_OPEN: undefined,
      HEADLESS: undefined,
      PATH: pathDir,
      WAYLAND_DISPLAY: undefined,
      WSL_DISTRO_NAME: undefined,
      WSL_INTEROP: undefined,
    });
    openMock.mockResolvedValue(undefined);

    try {
      const ok = await openBrowser('https://example.com');
      expect(ok).toBe(true);
      expect(openMock).toHaveBeenCalledWith('https://example.com');
    } finally {
      openMock.mockReset();
      envScope.restore();
      restoreRuntime();
      restoreTty?.();
      await rm(pathDir, { recursive: true, force: true });
    }
  });

  it.each(['opened', 'failed'] as const)('keeps the sign-in link out of the debug log when the browser %s', async (result) => {
    const link = 'https://home.example.test/terminal/connect#key=sign-in-secret';
    const restoreTty = trySetStdoutIsTty(true);
    const restoreRuntime = overrideProcessRuntime({ platform: 'darwin' });
    envScope.patch({ CI: undefined, HAPPIER_NO_BROWSER_OPEN: undefined, HEADLESS: undefined });
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    if (result === 'opened') openMock.mockResolvedValue(undefined);
    else openMock.mockRejectedValue(Object.assign(new Error(`spawn open ${link} ENOENT`), { code: 'ENOENT', spawnargs: [link] }));

    try {
      expect(await openBrowser(link)).toBe(result === 'opened');
      expect(openMock).toHaveBeenCalledWith(link);
      const logged = inspect(debug.mock.calls, { depth: null, showHidden: true });
      expect(logged).toContain('[browser]');
      expect(logged).not.toContain('home.example.test');
      expect(logged).not.toContain('sign-in-secret');
      if (result === 'failed') expect(logged).toContain('ENOENT');
    } finally {
      debug.mockRestore();
      openMock.mockReset();
      envScope.restore();
      restoreRuntime();
      restoreTty?.();
    }
  });

  it('returns false when HAPPIER_NO_BROWSER_OPEN is set', async () => {
    const restoreTty = trySetStdoutIsTty(true);
    envScope.patch({ HAPPIER_NO_BROWSER_OPEN: '1' });

    try {
      const ok = await openBrowser('https://example.com');
      expect(ok).toBe(false);
    } finally {
      envScope.restore();
      restoreTty?.();
    }
  });

  it('returns false in CI environments', async () => {
    const restoreTty = trySetStdoutIsTty(true);
    envScope.patch({
      CI: '1',
      HAPPIER_NO_BROWSER_OPEN: undefined,
    });

    try {
      const ok = await openBrowser('https://example.com');
      expect(ok).toBe(false);
    } finally {
      envScope.restore();
      restoreTty?.();
    }
  });

  it('returns false when stdout is not interactive', async () => {
    const restoreTty = trySetStdoutIsTty(false);
    envScope.patch({
      CI: undefined,
      HAPPIER_NO_BROWSER_OPEN: undefined,
    });

    try {
      const ok = await openBrowser('https://example.com');
      expect(ok).toBe(false);
    } finally {
      envScope.restore();
      restoreTty?.();
    }
  });
});
