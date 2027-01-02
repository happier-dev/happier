import { describe, expect, it } from 'vitest';

import { isAbsoluteWorkspaceRootPathV1, isWorkspacePathWithinRootV1, normalizeWorkspaceRootPathV1, resolveWorkspacePathBasenameV1, resolveWorkspaceSubpathV1 } from './workspaceRefResolutionV1.js';

describe('workspace path comparisons', () => {
  it('uses the supplied platform rather than the path spelling for case sensitivity', () => {
    expect(normalizeWorkspaceRootPathV1('/Repo', 'win32')).toBe('/repo');
    expect(normalizeWorkspaceRootPathV1('C:/Repo', 'posix')).toBe('C:/Repo');
    expect(normalizeWorkspaceRootPathV1('C:\\Repo')).toBe('c:/repo');
    expect(normalizeWorkspaceRootPathV1('/Repo')).toBe('/Repo');
  });

  it('keeps normalized filesystem roots absolute and bare drive references relative', () => {
    expect(normalizeWorkspaceRootPathV1('C:\\')).toBe('c:/');
    expect(normalizeWorkspaceRootPathV1('C:/')).toBe('c:/');
    expect(normalizeWorkspaceRootPathV1('\\\\?\\C:\\')).toBe('c:/');
    expect(normalizeWorkspaceRootPathV1('C:')).toBe('c:');
    expect(normalizeWorkspaceRootPathV1('/')).toBe('/');
    expect(isAbsoluteWorkspaceRootPathV1('c:/')).toBe(true);
    expect(isAbsoluteWorkspaceRootPathV1('c:')).toBe(false);
    expect(resolveWorkspaceSubpathV1('c:/', 'Repo/file.txt')).toEqual({ ok: true, path: 'c:/Repo/file.txt' });
  });

  it('contains Windows descendants with mixed separators and drive case', () => {
    expect(isWorkspacePathWithinRootV1('c:\\repo\\x', 'C:\\Repo', 'win32')).toBe(true);
    expect(isWorkspacePathWithinRootV1('c:/REPO\\x', 'C:\\Repo')).toBe(true);
    expect(isWorkspacePathWithinRootV1('C:\\Users\\alice2', 'C:\\Users\\alice', 'win32')).toBe(false);
    expect(isWorkspacePathWithinRootV1('C:\\other', 'C:\\Repo', 'win32')).toBe(false);
    expect(isWorkspacePathWithinRootV1('C:\\Repo', 'C:\\', 'win32')).toBe(true);
  });

  it('compares POSIX paths exactly and keeps the separator boundary', () => {
    expect(isWorkspacePathWithinRootV1('/Repo/x', '/Repo/', 'posix')).toBe(true);
    expect(isWorkspacePathWithinRootV1('/Repo', '/Repo', 'posix')).toBe(true);
    expect(isWorkspacePathWithinRootV1('/repo/x', '/Repo', 'posix')).toBe(false);
    expect(isWorkspacePathWithinRootV1('/Repo /child', '/Repo ', 'posix')).toBe(true);
    expect(isWorkspacePathWithinRootV1('/Repo/child', '/Repo ', 'posix')).toBe(false);
    expect(isWorkspacePathWithinRootV1('/Repo\\/child', '/Repo\\', 'posix')).toBe(true);
    expect(isWorkspacePathWithinRootV1('/Repo/child', '/Repo\\', 'posix')).toBe(false);
    expect(isWorkspacePathWithinRootV1('/Repo/child', '/Repo\\')).toBe(false);
    expect(isWorkspacePathWithinRootV1('/Repo2', '/Repo', 'posix')).toBe(false);
    expect(isWorkspacePathWithinRootV1('/Repo', '/', 'posix')).toBe(true);
    expect(isWorkspacePathWithinRootV1('/Repo', '', 'posix')).toBe(false);
  });

  it('preserves POSIX backslashes in a checkout, its basename and its files', () => {
    const root = '/work/store' + '\\front\\';
    const file = 'folder' + '\\name' + '/work.json';
    const path = `${root}/${file}`;
    expect.soft(resolveWorkspacePathBasenameV1(root)).toBe('store' + '\\front\\');
    expect.soft(resolveWorkspaceSubpathV1(root, file)).toEqual({ ok: true, path });
    expect.soft(resolveWorkspaceSubpathV1(root, path)).toEqual({ ok: true, path });
    expect.soft(resolveWorkspaceSubpathV1(root, '..\\/work.json')).toEqual({ ok: true, path: `${root}/..\\/work.json` });
    for (const outside of ['../work.json', `${root}/../work.json`, '/work/storefront/work.json']) {
      expect.soft(resolveWorkspaceSubpathV1(root, outside)).toEqual({ ok: false, reason: 'outside_root' });
    }
  });

  it.each([
    ['/work/storefront/', 'nested/../work.json', '/work/storefront/work.json'],
    ['D:\\work\\storefront\\', 'nested/../work.json', 'D:\\work\\storefront\\work.json'],
    ['\\\\studio\\share\\storefront\\', 'nested/../work.json', '\\\\studio\\share\\storefront\\work.json'],
    ['//studio/share/storefront/', 'nested/../work.json', '//studio/share/storefront/work.json'],
  ])('normalizes and contains %s on its original platform', (root, candidate, path) => {
    expect(resolveWorkspacePathBasenameV1(root)).toBe('storefront');
    expect(resolveWorkspaceSubpathV1(root, candidate)).toEqual({ ok: true, path });
    expect(resolveWorkspaceSubpathV1(root, path)).toEqual({ ok: true, path });
    expect(resolveWorkspaceSubpathV1(root, '../work.json')).toEqual({ ok: false, reason: 'outside_root' });
  });

  it('compares UNC and extended Windows paths through the same owner', () => {
    expect(isWorkspacePathWithinRootV1('\\\\SERVER\\Share\\Repo\\x', '\\\\server\\share\\repo', 'win32')).toBe(true);
    expect(isWorkspacePathWithinRootV1('\\\\?\\C:\\Repo\\x', 'c:\\repo', 'win32')).toBe(true);
    expect(isWorkspacePathWithinRootV1('\\\\?\\UNC\\SERVER\\Share\\Repo\\x', '\\\\server\\share\\repo', 'win32')).toBe(true);
    expect(isWorkspacePathWithinRootV1('\\\\server\\share2\\x', '\\\\server\\share', 'win32')).toBe(false);
  });
});


it('retains the original anchor when grouping with an older or imported checkout', async () => {
  const { WorkspaceRefV1Schema } = await import('./workspaceRefV1.js');
  const { resolveWorkspaceProjectKeyV1 } = await import('./workspaceRefResolutionV1.js');
  const repositoryIdentity = { kind: 'github' as const, deployment: 'https://github.com', repository: 'private/checkout' };
  const existing = { serverId: 'home', machineId: 'machine', rootPath: '/private/checkout', createdAtMs: 1, repositoryIdentity };
  const candidate = { serverId: 'home', id: 'b6f347fa-fbe4-4fa2-ad23-6d10bfc5421b', repositoryIdentity };
  expect(resolveWorkspaceProjectKeyV1([], candidate)).toBe(candidate.id);
  const old = WorkspaceRefV1Schema.parse({ ...existing, id: existing.rootPath });
  expect(resolveWorkspaceProjectKeyV1([old], candidate)).toBe(existing.rootPath);
  const importedKey = 'https://github.com/private/checkout';
  const imported = WorkspaceRefV1Schema.parse({ ...existing, id: candidate.id, projectKey: importedKey });
  expect(resolveWorkspaceProjectKeyV1([imported], candidate)).toBe(importedKey);
});
