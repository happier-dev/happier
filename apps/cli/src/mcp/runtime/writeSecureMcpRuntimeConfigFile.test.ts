import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const { renameMock } = vi.hoisted(() => ({
  renameMock: vi.fn(),
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  renameMock.mockImplementation(actual.rename);
  return {
    ...actual,
    rename: (...args: Parameters<typeof actual.rename>) => renameMock(...args),
  };
});

import { writeSecureMcpRuntimeConfigFile } from './writeSecureMcpRuntimeConfigFile';
import type { WindowsProtectedLocalStateAclBoundary } from '@/utils/fs/protectedLocalState';

describe('writeSecureMcpRuntimeConfigFile', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('publishes config files with an atomic rename', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'happier-mcp-config-fallback-'));

    try {
      const configPath = await writeSecureMcpRuntimeConfigFile({
        prefix: 'happier-mcp-runtime-config',
        tmpDir: join(tmpRoot, 'secured'),
        payload: { token: 'secret-token' },
      });

      await expect(readFile(configPath, 'utf8')).resolves.toBe('{"token":"secret-token"}');
      expect(renameMock).toHaveBeenCalledTimes(1);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('writes config files with a UUID name under a 0700 tmp directory', async () => {
    const prefix = `happier-mcp-runtime-config-writer-test-${Date.now()}`;

    const configPath = await writeSecureMcpRuntimeConfigFile({
      prefix,
      tmpDir: null,
      payload: { hello: 'world' },
    });

    const dir = dirname(configPath);
    try {
      expect(dir).not.toBe(join(tmpdir(), prefix));
      expect(join(dir, basename(configPath))).toBe(configPath);

      const name = basename(configPath);
      expect(name).toMatch(new RegExp(`^${prefix}\\.owned\\.[0-9a-fA-F-]{36}\\.json$`));

      if (process.platform !== 'win32') {
        const fileMode = (await stat(configPath)).mode & 0o777;
        expect(fileMode).toBe(0o600);

        const dirMode = (await stat(dir)).mode & 0o777;
        expect(dirMode).toBe(0o700);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes a Windows config only into a folder that is already protected, and checks the file before returning', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'happier-mcp-config-windows-acl-'));
    const securedRoot = join(tmpRoot, 'secured');
    let heldWhenProtected: string[] | undefined;
    const windowsAclBoundary: WindowsProtectedLocalStateAclBoundary = {
      applyAndVerify: vi.fn(async ({ path, kind }) => {
        if (kind === 'directory') heldWhenProtected ??= await readdir(path);
      }),
      verify: vi.fn(async () => undefined),
    };

    try {
      const configPath = await writeSecureMcpRuntimeConfigFile({
        prefix: 'happier-mcp-runtime-config',
        tmpDir: securedRoot,
        payload: { token: 'synthetic-windows-acl-marker' },
      }, {
        protectedLocalStateOptions: { platform: 'win32', windowsAclBoundary },
      });

      expect(heldWhenProtected).toEqual([]);
      expect(windowsAclBoundary.applyAndVerify).toHaveBeenCalledWith({ path: securedRoot, kind: 'directory' });
      expect(windowsAclBoundary.verify).toHaveBeenCalledWith({ path: configPath, kind: 'file' });
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }

    const rejectingRoot = await mkdtemp(join(tmpdir(), 'happier-mcp-config-windows-reject-'));
    try {
      await expect(writeSecureMcpRuntimeConfigFile({
        prefix: 'happier-mcp-runtime-config',
        tmpDir: join(rejectingRoot, 'secured'),
        payload: { token: 'synthetic-rejected-acl-marker' },
      }, {
        protectedLocalStateOptions: {
          platform: 'win32',
          windowsAclBoundary: {
            async applyAndVerify() { throw new Error('synthetic ACL rejection'); },
            async verify() {},
          },
        },
      })).rejects.toThrow('synthetic ACL rejection');
      await expect(readdir(join(rejectingRoot, 'secured'))).resolves.toEqual([]);
    } finally {
      await rm(rejectingRoot, { recursive: true, force: true });
    }
  });

  it('uses a fresh protected default directory without touching an unsafe deterministic sibling', async () => {
    const prefix = `happier-mcp-stdio-launcher-windows-${process.pid}-${Date.now()}`;
    const unsafeDeterministicRoot = join(tmpdir(), prefix);
    const unsafeMarkerPath = join(unsafeDeterministicRoot, 'administrator-owned.marker');
    const events: string[] = [];
    const windowsAclBoundary: WindowsProtectedLocalStateAclBoundary = {
      applyAndVerify: vi.fn(async ({ path, kind }) => {
        events.push(`apply:${kind}`);
        expect(await readdir(path)).toEqual([]);
      }),
      verify: vi.fn(async ({ path, kind }) => {
        events.push(`verify:${kind}`);
        if (path === unsafeDeterministicRoot) {
          throw new Error('unsafe inherited administrator ACL');
        }
      }),
    };

    await rm(unsafeDeterministicRoot, { recursive: true, force: true });
    await mkdir(unsafeDeterministicRoot, { recursive: true });
    await writeFile(unsafeMarkerPath, 'must-remain');

    let configPath: string | null = null;
    try {
      configPath = await writeSecureMcpRuntimeConfigFile({
        prefix,
        tmpDir: null,
        payload: { token: 'protected-after-directory-acl' },
      }, {
        protectedLocalStateOptions: { platform: 'win32', windowsAclBoundary },
      });

      expect(dirname(configPath)).not.toBe(unsafeDeterministicRoot);
      await expect(readFile(unsafeMarkerPath, 'utf8')).resolves.toBe('must-remain');
      expect(events.indexOf('apply:directory')).toBeGreaterThanOrEqual(0);
      expect(events.indexOf('verify:file')).toBeGreaterThan(events.indexOf('apply:directory'));
      await expect(readFile(configPath, 'utf8')).resolves.toBe('{"token":"protected-after-directory-acl"}');
    } finally {
      if (configPath) await rm(dirname(configPath), { recursive: true, force: true });
      await rm(unsafeDeterministicRoot, { recursive: true, force: true });
    }
  });

  it('removes only its fresh default directory when Windows ACL protection fails', async () => {
    const prefix = `happier-mcp-stdio-launcher-windows-failure-${process.pid}-${Date.now()}`;
    const unsafeDeterministicRoot = join(tmpdir(), prefix);
    const unsafeMarkerPath = join(unsafeDeterministicRoot, 'administrator-owned.marker');
    await mkdir(unsafeDeterministicRoot, { recursive: true });
    await writeFile(unsafeMarkerPath, 'must-remain');

    try {
      await expect(writeSecureMcpRuntimeConfigFile({
        prefix,
        tmpDir: null,
        payload: { token: 'must-not-be-written' },
      }, {
        protectedLocalStateOptions: {
          platform: 'win32',
          windowsAclBoundary: {
            async applyAndVerify({ kind }) {
              if (kind === 'directory') throw new Error('synthetic directory ACL rejection');
            },
            async verify() {},
          },
        },
      })).rejects.toThrow('synthetic directory ACL rejection');

      await expect(readFile(unsafeMarkerPath, 'utf8')).resolves.toBe('must-remain');
      const siblingNames = await readdir(tmpdir());
      expect(siblingNames.filter((name) => name.startsWith(`${prefix}-`))).toEqual([]);
    } finally {
      await rm(unsafeDeterministicRoot, { recursive: true, force: true });
    }
  });
});
