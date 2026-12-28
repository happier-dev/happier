import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { installVersionedPayload } from '@happier-dev/cli-common/firstPartyRuntime';
import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';

const channels = [
  ['stable', 'stable', 'happier'],
  ['dev', 'publicdev', 'hdev'],
  ['alpha', 'alpha', 'halpha'],
] as const;

async function withReleaseListener(
  channel: typeof channels[number][1],
  run: (home: string, cliHome: string) => Promise<void>,
): Promise<string[]> {
  const requests: string[] = [];
  const listener = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(503).end('fixture stops at the release request');
  });
  const listening = once(listener, 'listening');
  listener.listen(0, '127.0.0.1');
  const home = await mkdtemp(join(tmpdir(), 'happier-release-request-'));
  const cliHome = join(home, channel === 'alpha' ? '.happier-alpha' : '.happier');
  const env = createEnvKeyScope([
    'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'HAPPIER_HOME_DIR', 'HAPPIER_STACK_REPO_DIR',
    'HAPPIER_FIRST_PARTY_INSTALL_HOME', 'HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL',
    'HAPPIER_PUBLIC_RELEASE_CHANNEL', 'HAPPIER_RELEASE_RING', 'HAPPIER_RELEASE_CHANNEL', 'NODE_ENV',
  ]);
  try {
    await listening;
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP release listener');
    env.patch({ HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'),
      HAPPIER_HOME_DIR: cliHome, HAPPIER_FIRST_PARTY_INSTALL_HOME: cliHome, HAPPIER_STACK_REPO_DIR: home,
      HAPPIER_PUBLIC_RELEASE_CHANNEL: channel === 'publicdev' ? 'dev' : channel,
      HAPPIER_RELEASE_RING: channel, HAPPIER_RELEASE_CHANNEL: undefined, NODE_ENV: 'development',
      HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL: `http://127.0.0.1:${address.port}` });
    reloadConfiguration();
    await run(home, cliHome);
    return requests;
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    env.restore();
    reloadConfiguration();
    await rm(home, { recursive: true, force: true });
  }
}

it.each(channels)('home create requests server-%s', async (tag, ring) => {
  const { handleHomeCommand } = await import('./home');
  const requests = await withReleaseListener(ring, async () => {
    await expect(handleHomeCommand(['create', '--link-account', 'never', '--json'])).rejects.toThrow();
  });
  expect([...new Set(requests)]).toEqual([expect.stringMatching(new RegExp(`/releases/tags/server-${tag}$`))]);
});

it.each(channels)('relay host install requests server-%s for a Home update', async (tag, ring) => {
  const { runRelayHostSubcommand } = await import('./relay/host');
  const requests = await withReleaseListener(ring, async () => {
    await expect(runRelayHostSubcommand(['install', '--preserve-active-server', '--yes', '--json'])).rejects.toThrow();
  });
  expect([...new Set(requests)]).toEqual([expect.stringMatching(new RegExp(`/releases/tags/server-${tag}$`))]);
});

it.skipIf(process.platform === 'win32').each(channels)('self update requests cli-%s', async (tag, ring, tool) => {
  const { handleSelfCliCommand } = await import('./self');
  const requests = await withReleaseListener(ring, async (home, cliHome) => {
    const payload = join(home, 'payload');
    await mkdir(join(payload, 'package-dist'), { recursive: true });
    await writeFile(join(payload, 'happier'), '#!/bin/sh\nprintf "0.3.0\\n"\n', { mode: 0o755 });
    await writeFile(join(payload, 'package-dist', 'index.mjs'), 'export {};');
    await installVersionedPayload({ componentId: 'happier-cli', channel: ring, versionId: '0.3.0',
      payloadRoot: payload, processEnv: process.env });
    const invoked = join(cliHome, 'bin', tool);
    const previousArgv = process.argv;
    const exit = new Error('fixture update exit');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw exit; });
    process.argv = [process.execPath, invoked, 'self', 'update'];
    try {
      await expect(handleSelfCliCommand({ args: ['self', 'update'], rawArgv: [invoked, 'self', 'update'],
        terminalRuntime: null })).rejects.toBe(exit);
    } finally {
      process.argv = previousArgv;
      exitSpy.mockRestore();
    }
  });
  expect([...new Set(requests)]).toEqual([expect.stringMatching(new RegExp(`/releases/tags/cli-${tag}$`))]);
});
