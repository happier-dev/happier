import fs from 'fs/promises';
import os from 'os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ensureSessionDirectory } from './ensureSessionDirectory';

const tempRoots: string[] = [];

async function createTempRoot(): Promise<string> {
  const root = await fs.mkdtemp(join(os.tmpdir(), 'happier-ensure-dir-'));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map(async (root) => {
      await fs.rm(root, { recursive: true, force: true });
    }),
  );
});

describe('ensureSessionDirectory', () => {
  it.skipIf(process.platform === 'win32').each(['drive', 'UNC'])('requires a workspace selection for a Windows %s path on POSIX', async (kind) => {
    const root = await createTempRoot();
    const suffix = root.replace(/[^a-zA-Z0-9]/g, '-');
    const windowsPath = kind === 'drive' ? `C:\\${suffix}` : `\\\\server\\${suffix}`;
    const literalDirectory = join(process.cwd(), windowsPath);
    tempRoots.push(literalDirectory);

    const result = await ensureSessionDirectory({ directory: windowsPath, approvedNewDirectoryCreation: true });

    expect(await fs.stat(literalDirectory).catch(() => null)).toBeNull();
    expect(result).toMatchObject({
      ok: false,
      response: { type: 'error', errorDetail: { kind: 'workspace_path_platform_mismatch' } },
    });
  });

  it.skipIf(process.platform === 'win32')('preserves a POSIX relative folder name that starts with a single backslash', async () => {
    const root = await createTempRoot();
    const directory = `\\${root.replace(/[^a-zA-Z0-9]/g, '-')}`;
    tempRoots.push(join(process.cwd(), directory));

    await expect(ensureSessionDirectory({ directory, approvedNewDirectoryCreation: true })).resolves.toEqual({
      ok: true,
      directoryCreated: true,
    });
    expect((await fs.stat(directory)).isDirectory()).toBe(true);
  });

  it('returns existing directory without creating it again', async () => {
    const root = await createTempRoot();
    const directory = join(root, 'existing');
    await fs.mkdir(directory, { recursive: true });

    const result = await ensureSessionDirectory({
      directory,
      approvedNewDirectoryCreation: true,
    });

    expect(result).toEqual({ ok: true, directoryCreated: false });
  });

  it('requests approval when directory is missing and creation is not approved', async () => {
    const root = await createTempRoot();
    const directory = join(root, 'new-dir');

    const result = await ensureSessionDirectory({
      directory,
      approvedNewDirectoryCreation: false,
    });

    expect(result).toEqual({
      ok: false,
      response: {
        type: 'requestToApproveDirectoryCreation',
        directory,
      },
    });
  });

  it('rejects an existing file in place of a directory', async () => {
    const root = await createTempRoot();
    const directory = join(root, 'file');
    await fs.writeFile(directory, 'content');

    await expect(ensureSessionDirectory({ directory, approvedNewDirectoryCreation: false })).resolves.toMatchObject({
      ok: false,
      response: { type: 'error', errorCode: 'DIRECTORY_CREATE_FAILED' },
    });
  });

  it('creates missing directory when approved', async () => {
    const root = await createTempRoot();
    const directory = join(root, 'missing', 'nested');

    const result = await ensureSessionDirectory({
      directory,
      approvedNewDirectoryCreation: true,
    });

    expect(result).toEqual({ ok: true, directoryCreated: true });
    await expect(fs.access(directory)).resolves.toBeUndefined();
  });

  it('returns a descriptive ENOTDIR error when a parent path is a file', async () => {
    const root = await createTempRoot();
    const parentFile = join(root, 'not-a-dir');
    await fs.writeFile(parentFile, 'x');

    const result = await ensureSessionDirectory({
      directory: join(parentFile, 'child'),
      approvedNewDirectoryCreation: true,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected directory creation to fail');
    }

    expect(result.response.type).toBe('error');
    if (result.response.type === 'error') {
      expect(result.response.errorCode).toBe('DIRECTORY_CREATE_FAILED');
      expect(result.response.errorMessage).toContain('Cannot create a directory here');
    }
  });
});
