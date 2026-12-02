import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  computeSelfUpdateSpec,
  handleSelfCliCommand,
  detectInstallSource,
  packageJsonPathForNodeModules,
  parseSelfChannel,
} from './self';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS } from '@happier-dev/cli-common/firstPartyRuntime';

describe('self command helpers', () => {
  const envScope = createEnvKeyScope(STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS);

  beforeEach(() => {
    envScope.patch({
      HAPPIER_PUBLIC_RELEASE_CHANNEL: undefined,
      HAPPIER_RELEASE_RING: undefined,
      HAPPIER_RELEASE_CHANNEL: undefined,
    });
  });

  afterEach(() => {
    envScope.restore();
  });

  it('defaults to stable channel', () => {
    expect(parseSelfChannel([])).toBe('stable');
  });

  it.each([
    { args: ['--preview'], expected: 'preview' },
    { args: ['--dev'], expected: 'publicdev' },
    { args: ['--channel=preview'], expected: 'preview' },
    { args: ['--channel=dev'], expected: 'publicdev' },
    { args: ['--channel', 'preview'], expected: 'preview' },
    { args: ['--channel', 'dev'], expected: 'publicdev' },
    { args: ['--channel=stable'], expected: 'stable' },
    { args: ['--channel', 'stable'], expected: 'stable' },
    { args: ['--channel=unknown'], expected: 'stable' },
    { args: ['--channel'], expected: 'stable' },
    { args: ['--preview', '--channel=stable'], expected: 'preview' },
  ])('parses channel flags: $args -> $expected', ({ args, expected }) => {
    expect(parseSelfChannel(args)).toBe(expected);
  });

  it('infers preview and dev from the invoked shim name when no explicit channel is set', () => {
    expect(parseSelfChannel([], '/opt/happier/bin/hprev')).toBe('preview');
    expect(parseSelfChannel([], '/opt/happier/bin/hdev')).toBe('publicdev');
    expect(parseSelfChannel([], '/opt/happier/bin/happier')).toBe('stable');
  });

  it('builds npm spec from channel and override', () => {
    expect(computeSelfUpdateSpec({ packageName: '@happier-dev/cli', channel: 'stable', to: '' })).toBe('@happier-dev/cli@latest');
    expect(computeSelfUpdateSpec({ packageName: '@happier-dev/cli', channel: 'preview', to: '' })).toBe('@happier-dev/cli@next');
    expect(computeSelfUpdateSpec({ packageName: '@happier-dev/cli', channel: 'publicdev', to: '' })).toBe('@happier-dev/cli@dev');
    expect(computeSelfUpdateSpec({ packageName: '@happier-dev/cli', channel: 'preview', to: '1.2.3' })).toBe('@happier-dev/cli@1.2.3');
    expect(computeSelfUpdateSpec({ packageName: '@happier-dev/cli', channel: 'stable', to: '  latest  ' })).toBe('@happier-dev/cli@latest');
  });

  it('rejects unsafe override specs', () => {
    expect(() =>
      computeSelfUpdateSpec({ packageName: '@happier-dev/cli', channel: 'stable', to: '1.2.3 || rm -rf /' }),
    ).toThrow(/invalid --to value/i);
  });

  it('builds node_modules package.json path for valid package names', () => {
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: '@happier-dev/cli' }))
      .toBe('/tmp/root/node_modules/@happier-dev/cli/package.json');
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: 'chalk' }))
      .toBe('/tmp/root/node_modules/chalk/package.json');
  });

  it('rejects traversal-like package names when building node_modules paths', () => {
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: '../evil' })).toBeNull();
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: '@happier-dev/../evil' })).toBeNull();
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: './evil' })).toBeNull();
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: 'pkg/../../evil' })).toBeNull();
  });

  it('detects npm install source from node_modules paths', () => {
    expect(detectInstallSource('/usr/local/lib/node_modules/@happier-dev/cli/bin/happier.mjs')).toBe('npm');
    expect(detectInstallSource('/Users/me/.nvm/versions/node/v22/lib/node_modules/@happier-dev/cli/bin/happier.mjs')).toBe('npm');
  });

  it('detects binary install source from standalone executable paths', () => {
    expect(detectInstallSource('/usr/local/bin/happier')).toBe('binary');
    expect(detectInstallSource('/opt/happier/bin/happier')).toBe('binary');
  });
});


describe('npm channel switching', () => {
  it('keeps stable on npm and directs dev to the supported binary installer', async () => {
    const argv = process.argv;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      process.argv = ['node', '/usr/local/lib/node_modules/@happier-dev/cli/bin/happier.mjs'];
      for (const [channel, expected] of [['stable', 'npm install -g @happier-dev/cli@latest'], ['dev', 'https://happier.dev/install']] as const) {
        log.mockClear();
        await handleSelfCliCommand({
          args: ['self', 'update', `--channel=${channel}`],
          rawArgv: [...process.argv, 'self', 'update', `--channel=${channel}`], terminalRuntime: null,
        });
        const output = log.mock.calls.flat().join('\n');
        expect(output).toContain(expected);
        expect(output).not.toContain('npm install -g @happier-dev/cli@dev');
      }
    } finally { process.argv = argv; log.mockRestore(); }
  });
});
