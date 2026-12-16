import fs from 'fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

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
  it.skipIf(process.platform === 'win32')('does not create a literal Windows path on POSIX', async () => {
    const directory = `C:\\happier-${randomUUID()}\\workspace`;
    try {
      const result = await ensureSessionDirectory({ directory, approvedNewDirectoryCreation: true });
      await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(result).toMatchObject({ ok: false, response: { type: 'error', errorCode: 'DIRECTORY_CREATE_FAILED',
        errorDetail: { kind: 'launch_error', code: 'workspace_path_invalid',
          failureCause: { phase: 'workspace', code: 'workspace_path_invalid' } } } });
      expect(JSON.stringify(result)).not.toContain(directory);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === 'win32')('allows a POSIX relative folder beginning with one literal backslash', async () => {
    const directory = `\\happier-${randomUUID()}`;
    try {
      await expect(ensureSessionDirectory({ directory, approvedNewDirectoryCreation: true }))
        .resolves.toEqual({ ok: true, directoryCreated: true });
      expect((await fs.stat(directory)).isDirectory()).toBe(true);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });
  it('refuses a directory the runtime cannot traverse instead of offering mkdir approval', async () => {
    const root = await createTempRoot();
    const access = vi.spyOn(fs, 'access').mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    try {
      const result = await ensureSessionDirectory({ directory: root, approvedNewDirectoryCreation: false });
      expect(result).toMatchObject({ ok: false, response: { type: 'error', errorCode: 'DIRECTORY_CREATE_FAILED',
        errorDetail: { failureCause: { phase: 'workspace', code: 'workspace_access_denied' } } } });
    } finally { access.mockRestore(); }
  });

  it('refuses a file as the working directory', async () => {
    const root = await createTempRoot();
    const path = join(root, 'file');
    await fs.writeFile(path, 'data');
    expect(await ensureSessionDirectory({ directory: path, approvedNewDirectoryCreation: false }))
      .toMatchObject({ ok: false, response: { type: 'error',
        errorDetail: { failureCause: { phase: 'workspace', code: 'workspace_not_directory' } } } });
  });

  it.each([
    ['EROFS', 'workspace_read_only'],
    ['ENOSPC', 'workspace_disk_full'],
    ['ENAMETOOLONG', 'workspace_create_failed'],
  ])('reports %s from approved mkdir without leaking the path or OS error', async (errno, code) => {
    const root = await createTempRoot();
    const mkdir = vi.spyOn(fs, 'mkdir').mockRejectedValueOnce(Object.assign(new Error('PRIVATE_OS_DETAIL'), { code: errno }));
    try {
      const result = await ensureSessionDirectory({ directory: join(root, 'PRIVATE_WORKSPACE'), approvedNewDirectoryCreation: true });
      expect(result).toMatchObject({ ok: false, response: { type: 'error',
        errorDetail: { failureCause: { phase: 'workspace', code } } } });
      expect(JSON.stringify(result)).not.toContain('PRIVATE_');
    } finally { mkdir.mockRestore(); }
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
