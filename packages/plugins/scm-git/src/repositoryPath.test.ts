import { describe, expect, it } from 'vitest';
import { repositoryPathApi } from './repositoryPath.js';

describe('repository paths on a controller', () => {
  it('keeps a POSIX managed guest root absolute even when the controller is Windows', () => {
    const guest = repositoryPathApi({ controllerPlatform: 'win32', targetPaths: true });
    expect(guest.isAbsolute('/home/guest/.happier/repositories')).toBe(true);
    expect(guest.resolve('/home/guest/.happier/repositories', 'repo-1')).toBe('/home/guest/.happier/repositories/repo-1');
    expect(guest.dirname('/home/guest/.happier/repositories/repo-1')).toBe('/home/guest/.happier/repositories');
    const local = repositoryPathApi({ controllerPlatform: 'win32', targetPaths: false });
    expect(local.resolve('/home/guest/.happier/repositories', 'repo-1')).toBe('\\home\\guest\\.happier\\repositories\\repo-1');
    expect(local.isAbsolute('C:\\Users\\alice\\repo')).toBe(true);
    for (const controllerPlatform of ['linux', 'darwin'] as const) {
      expect(repositoryPathApi({ controllerPlatform, targetPaths: false }).join('/home/alice', 'repo')).toBe('/home/alice/repo');
    }
  });
});
