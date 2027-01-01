import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DAEMON_SERVICE_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS,
  resolveManagedCliReleaseChannel,
  resolveManagedCliReleaseChannelSync,
  setHappyHomeReleaseRing,
} from './resolveManagedCliReleaseChannel';
import { readDefaultManagedReleaseChannelSync } from './defaultReleaseChannelState';
import { readHappierCliChoiceSync } from './happierCliChoice';

function withDefaultChannelMarker<T>(releaseChannel: string, run: (env: NodeJS.ProcessEnv) => T): T {
  const homeDir = mkdtempSync(join(tmpdir(), 'happier-managed-cli-release-channel-'));
  try {
    writeFileSync(
      join(homeDir, 'default-cli-release-channel.json'),
      `${JSON.stringify({ releaseChannel })}\n`,
      'utf8',
    );
    return run({ HAPPIER_HOME_DIR: homeDir });
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
}

async function withDefaultChannelMarkerAsync<T>(
  releaseChannel: string,
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const homeDir = mkdtempSync(join(tmpdir(), 'happier-managed-cli-release-channel-'));
  try {
    writeFileSync(
      join(homeDir, 'default-cli-release-channel.json'),
      `${JSON.stringify({ releaseChannel })}\n`,
      'utf8',
    );
    return await run({ HAPPIER_HOME_DIR: homeDir });
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
}

function withEmbeddedReleaseRingMarker<T>(releaseRing: string, run: (entrypointPath: string) => T): T {
  const rootDir = mkdtempSync(join(tmpdir(), 'happier-managed-cli-embedded-ring-'));
  const payloadRoot = join(rootDir, 'managed', 'current');
  const packageDistDir = join(payloadRoot, 'package-dist');
  const entrypointPath = join(packageDistDir, 'index.mjs');
  try {
    mkdirSync(packageDistDir, { recursive: true });
    writeFileSync(join(payloadRoot, 'public-release-ring.id'), `${releaseRing}\n`, 'utf8');
    writeFileSync(entrypointPath, 'export default null;\n', 'utf8');
    return run(entrypointPath);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
}

describe('resolveManagedCliReleaseChannelSync', () => {
  it.each([
    ['0.3.0-alpha.1225', 'alpha'],
    ['0.3.0', 'stable'],
    ['0.3.0-preview.1225', 'stable'],
    ['0.3.0-dev.1225', 'stable'],
    [undefined, 'stable'],
  ])('resolves an unmarked npm installation with package version %s to %s', async (packageVersion, ringId) => {
    const home = mkdtempSync(join(tmpdir(), 'happier-npm-cli-release-channel-'));
    try {
      const entry = join(home, 'node_modules', '@happier-dev', 'cli', 'bin', 'happier.mjs');
      const params = { packageVersion, argv: ['node', entry], execPath: '', argv0: '', processEnv: { HOME: home, USERPROFILE: home } };
      expect(resolveManagedCliReleaseChannelSync(params).ringId).toBe(ringId);
      expect((await resolveManagedCliReleaseChannel(params)).ringId).toBe(ringId);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.each(['unknown-ring', ''])('rejects a present embedded release marker containing %j', (marker) => {
    withEmbeddedReleaseRingMarker(marker, (entry) => {
      expect(() => resolveManagedCliReleaseChannelSync({ argv: ['node', entry], processEnv: {} }))
        .toThrow(/invalid release ring marker/i);
    });
  });

  it('rejects an unreadable embedded marker even when there is an override', () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-unreadable-release-ring-'));
    try {
      mkdirSync(join(home, 'public-release-ring.id'));
      expect(() => resolveManagedCliReleaseChannelSync({
        argv: ['node', join(home, 'happier.mjs')],
        packageVersion: '0.3.0-alpha.1225',
        processEnv: { HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
      })).toThrow(/cannot read release ring marker/i);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('uses explicit channel flags before env and runtime hints', () => {
    const resolved = resolveManagedCliReleaseChannelSync({
      args: ['--dev'],
      argv: ['hprev', 'self', 'update'],
      processEnv: { HAPPIER_PUBLIC_RELEASE_CHANNEL: 'preview' },
    });

    expect(resolved).toMatchObject({
      ringId: 'publicdev',
      label: 'dev',
      source: 'explicit-arg',
      channelToolName: 'hdev',
    });
  });

  it('uses explicit channel flags from argv when args are omitted', () => {
    const resolved = resolveManagedCliReleaseChannelSync({
      argv: ['happier', 'self', 'update', '--preview'],
      markerFallback: 'never',
      processEnv: {},
    });

    expect(resolved).toMatchObject({
      ringId: 'preview',
      label: 'preview',
      source: 'explicit-arg',
      channelToolName: 'hprev',
    });
  });

  it('uses daemon service channel env before standard release channel env when requested', () => {
    const resolved = resolveManagedCliReleaseChannelSync({
      envKeys: DAEMON_SERVICE_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS,
      processEnv: {
        HAPPIER_DAEMON_SERVICE_CHANNEL: 'dev',
        HAPPIER_PUBLIC_RELEASE_CHANNEL: 'preview',
      },
    });

    expect(resolved).toMatchObject({
      ringId: 'publicdev',
      source: 'env',
      channelToolName: 'hdev',
    });
  });

  it('prefers an embedded payload release ring marker when launcher paths are generic', () => {
    withEmbeddedReleaseRingMarker('preview', (entrypointPath) => {
      const resolved = resolveManagedCliReleaseChannelSync({
        argv: [
          '/home/test/.happier/tools/js-runtime/current/bin/happier-js-runtime',
          entrypointPath,
          'service',
          'install',
        ],
        execPath: '/home/test/.happier/tools/js-runtime/current/bin/happier-js-runtime',
        argv0: 'node',
        processEnv: {},
      });

      expect(resolved).toMatchObject({
        ringId: 'preview',
        source: 'embedded-marker',
        invokedToolName: null,
        channelToolName: 'hprev',
      });
    });
  });

  it('uses managed runtime path hints before shim names', () => {
    const resolved = resolveManagedCliReleaseChannelSync({
      argv: [
        'hdev',
        '/Users/test/.happier/cli-preview/versions/1.2.3/package-dist/index.mjs',
      ],
      processEnv: {},
    });

    expect(resolved).toMatchObject({
      ringId: 'preview',
      source: 'path-hint',
      invokedToolName: 'hdev',
      channelToolName: 'hprev',
    });
  });

  it('uses the raw hdev invoker when packaged argv paths are generic', () => {
    const resolved = resolveManagedCliReleaseChannelSync({
      args: ['update'],
      argv: ['hdev', 'self', 'update'],
      invokedPath: 'self',
      processEnv: {},
    });

    expect(resolved).toMatchObject({
      ringId: 'publicdev',
      source: 'shim-name',
      invokedToolName: 'hdev',
      channelToolName: 'hdev',
    });
  });

  it('uses the persisted default channel for the unsuffixed happier invoker', () => {
    withDefaultChannelMarker('preview', (processEnv) => {
      const resolved = resolveManagedCliReleaseChannelSync({
        args: ['update'],
        argv: ['happier', 'self', 'update'],
        invokedPath: 'self',
        processEnv,
      });

      expect(resolved).toMatchObject({
        ringId: 'preview',
        source: 'default-marker',
        invokedToolName: 'happier',
        channelToolName: 'hprev',
      });
    });
  });
});

describe('resolveManagedCliReleaseChannel', () => {
  it('can use the persisted default channel as an unconditional fallback', async () => {
    await withDefaultChannelMarkerAsync('publicdev', async (processEnv) => {
      const resolved = await resolveManagedCliReleaseChannel({
        processEnv,
        markerFallback: 'always',
      });

      expect(resolved).toMatchObject({
        ringId: 'publicdev',
        source: 'default-marker',
        invokedToolName: null,
        channelToolName: 'hdev',
      });
    });
  });
});

it('takes the running npm alpha ring before the launcher default while keeping launcher records in stable', async () => {
  const home = mkdtempSync(join(tmpdir(), 'happier-npm-alpha-process-ring-'));
  const stable = join(home, '.happier');
  const alpha = join(home, '.happier-alpha');
  const processEnv = { HOME: home, USERPROFILE: home };
  const params = { argv: ['node', join(home, 'happier.mjs')], execPath: '', argv0: '', processEnv };
  const previous = setHappyHomeReleaseRing('stable');
  try {
    mkdirSync(stable);
    mkdirSync(alpha);
    writeFileSync(join(stable, 'default-cli-release-channel.json'), '{"releaseChannel":"preview"}');
    writeFileSync(join(stable, 'cli-choice.json'), '{"mode":"managed"}');
    writeFileSync(join(alpha, 'default-cli-release-channel.json'), '{"releaseChannel":"stable"}');
    writeFileSync(join(alpha, 'cli-choice.json'), '{"mode":"own","command":"other"}');
    expect(resolveManagedCliReleaseChannelSync(params)).toMatchObject({ ringId: 'preview', source: 'default-marker' });

    setHappyHomeReleaseRing('alpha');
    expect(readDefaultManagedReleaseChannelSync({ processEnv })).toBe('preview');
    expect(readHappierCliChoiceSync({ processEnv })).toEqual({ mode: 'managed' });
    expect(resolveManagedCliReleaseChannelSync(params).ringId).toBe('alpha');
    expect((await resolveManagedCliReleaseChannel(params)).ringId).toBe('alpha');
    expect(resolveManagedCliReleaseChannelSync({ ...params, args: ['--channel', 'stable'] }).ringId).toBe('stable');
    expect((await resolveManagedCliReleaseChannel({ ...params, processEnv: { ...processEnv, HAPPIER_RELEASE_RING: 'dev' } })).ringId).toBe('publicdev');
    withEmbeddedReleaseRingMarker('stable', (entrypoint) => {
      expect(resolveManagedCliReleaseChannelSync({ ...params, argv: ['node', entrypoint] }).ringId).toBe('stable');
    });
  } finally {
    setHappyHomeReleaseRing(previous);
    rmSync(home, { recursive: true, force: true });
  }
});

it('identifies an npm alpha under the released 0.2.29 Session environment without changing command targets', async () => {
  const params = {
    argv: ['node', '/install/package/dist/index.mjs'],
    packageVersion: '0.3.0-alpha.1',
    processEnv: {
      HAPPIER_HOME_DIR: '/home/fixture/.happier',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
      HAPPIER_SERVER_URL: 'http://127.0.0.1:43101',
      HAPPIER_LOCAL_SERVER_URL: 'http://127.0.0.1:43101',
      HAPPIER_PUBLIC_SERVER_URL: 'https://old-home.example.test',
      HAPPIER_ACTIVE_SERVER_ID: 'old-home',
      HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'old-daemon',
      HAPPIER_WEBAPP_URL: 'https://old-web.example.test',
      HAPPIER_SESSION_ID: 'old-session',
    },
  };
  expect.soft(resolveManagedCliReleaseChannelSync({ ...params, purpose: 'process' }).ringId).toBe('alpha');
  expect.soft((await resolveManagedCliReleaseChannel({ ...params, purpose: 'process' })).ringId).toBe('alpha');
  expect(resolveManagedCliReleaseChannelSync(params).ringId).toBe('stable');
  expect(resolveManagedCliReleaseChannelSync({ ...params, args: ['--channel', 'preview'] }).ringId).toBe('preview');
});

it.each([
  ['/Users/fixture/.happier-alpha/cli-alpha/current/package-dist/index.mjs'],
  [String.raw`C:\Users\fixture\.happier-alpha\cli-alpha\current\package-dist\index.mjs`],
])('identifies the installed binary payload path %s under an inherited release channel', (entrypoint) => {
  expect(resolveManagedCliReleaseChannelSync({
    argv: ['node', entrypoint],
    processEnv: { HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
    purpose: 'process',
  }).ringId).toBe('alpha');
});
