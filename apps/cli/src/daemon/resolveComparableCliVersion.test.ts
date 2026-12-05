import type { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { resolveComparableCliVersion } from './resolveComparableCliVersion';

const MANIFEST_SUFFIX = '/dist/.build-manifest.json';

function normalizePath(pathLike: string): string {
  return pathLike.replaceAll('\\', '/');
}

describe('resolveComparableCliVersion', () => {
  it('falls back to the running CLI version when the dist build manifest is unavailable', () => {
    // A source checkout whose dist is stale (or absent) has no authoritative
    // on-disk build stamp, so the running version is the only truth. This is the
    // case that previously looped forever (issue #1125).
    expect(
      resolveComparableCliVersion({
        fallbackVersion: '1.2.3',
        projectRootPath: '/repo/apps/cli',
        readFileSyncImpl: (() => {
          throw new Error('ENOENT');
        }) as unknown as typeof readFileSync,
      }),
    ).toBe('1.2.3');
  });

  it('prefers the dist build manifest buildVersion when it is recorded (shipped build)', () => {
    expect(
      resolveComparableCliVersion({
        fallbackVersion: '1.2.3',
        projectRootPath: '/repo/apps/cli',
        readFileSyncImpl: ((path: string) => {
          if (normalizePath(String(path)).endsWith(MANIFEST_SUFFIX)) {
            return JSON.stringify({ fingerprint: 'abc', builtAt: 'now', fileCount: 1, toolVersion: '2', buildVersion: '2.0.0' });
          }
          throw new Error(`unexpected read: ${path}`);
        }) as unknown as typeof readFileSync,
      }),
    ).toBe('2.0.0');
  });

  it('falls back to the running version when the manifest records no buildVersion (pre-stamp dist)', () => {
    // A dist built before the build-output stamp existed carries no buildVersion,
    // so there is no newer-build signal and the daemon must not self-restart.
    expect(
      resolveComparableCliVersion({
        fallbackVersion: '1.2.3',
        projectRootPath: '/repo/apps/cli',
        readFileSyncImpl: ((path: string) => {
          if (normalizePath(String(path)).endsWith(MANIFEST_SUFFIX)) {
            return JSON.stringify({ fingerprint: 'abc', builtAt: 'now', fileCount: 1, toolVersion: '2' });
          }
          throw new Error(`unexpected read: ${path}`);
        }) as unknown as typeof readFileSync,
      }),
    ).toBe('1.2.3');
  });

  it('falls back to the running version when the manifest buildVersion is malformed', () => {
    expect(
      resolveComparableCliVersion({
        fallbackVersion: '1.2.3',
        projectRootPath: '/repo/apps/cli',
        readFileSyncImpl: ((path: string) => {
          if (normalizePath(String(path)).endsWith(MANIFEST_SUFFIX)) {
            return JSON.stringify({ buildVersion: 'not-a-semver' });
          }
          throw new Error(`unexpected read: ${path}`);
        }) as unknown as typeof readFileSync,
      }),
    ).toBe('1.2.3');
  });

  it('does not consult the source package.json version', () => {
    // The previous implementation compared against the source package.json, which
    // drifts ahead of dist after a pull/rebase without a rebuild and caused the
    // self-restart loop. Only the build-output stamp is authoritative now.
    expect(
      resolveComparableCliVersion({
        fallbackVersion: '1.2.3',
        projectRootPath: '/repo/apps/cli',
        readFileSyncImpl: ((path: string) => {
          const normalized = normalizePath(String(path));
          if (normalized.endsWith('/package.json')) {
            return JSON.stringify({ version: '9.9.9' });
          }
          throw new Error('ENOENT');
        }) as unknown as typeof readFileSync,
      }),
    ).toBe('1.2.3');
  });
});
