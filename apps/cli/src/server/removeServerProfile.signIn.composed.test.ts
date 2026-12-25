import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
const stops: Array<() => Promise<void>> = [];
beforeEach(() => { vi.resetModules(); });
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  env.restore();
  reloadConfiguration();
  vi.restoreAllMocks();
});

const saved = 'srv_saved';
const token = ['header', Buffer.from(JSON.stringify({ sub: 'made-up', tokenEpoch: 0,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url'), 'signature'].join('.');

/** Answers as one Home, or as a daemon's control endpoint, and keeps what it was sent. */
async function listen(identity: string, onStop?: () => void) {
  const requests: Array<Readonly<{ path: string; signed: boolean }>> = [];
  const http = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += String(chunk); }).on('end', () => {
      requests.push({ path: request.url ?? '', signed: `${JSON.stringify(request.headers)}${request.url}${body}`.includes(token) });
      response.setHeader('content-type', 'application/json');
      if (request.url?.startsWith('/v1/features')) response.end(JSON.stringify({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: identity } } }));
      else if (request.url === '/ping') response.end('{"status":"ok"}');
      else if (request.url === '/stop' && onStop) { onStop(); response.end('{"status":"stopping"}'); }
      else response.writeHead(404).end('{}');
    });
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  stops.push(() => new Promise<void>(resolve => { http.close(() => resolve()); http.closeAllConnections(); }));
  const { port } = http.address() as AddressInfo;
  return { port, serverUrl: `http://127.0.0.1:${port}`, requests };
}

/** Two entries for one Home at a plain http address, each with its own sign-in. The second is not active. */
async function saveTwoEntries(homeDir: string, serverUrl: string) {
  env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
    HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
  (await import('@/configuration')).reloadConfiguration();
  const { setServerProfileEndpointsById } = await import('./serverProfiles');
  const persistence = await import('@/persistence');
  await setServerProfileEndpointsById({ id: 'cloud', serverUrl: 'https://cloud.example.test', webappUrl: 'https://cloud.example.test' });
  for (const id of ['second', 'custom']) {
    await setServerProfileEndpointsById({ id, serverUrl, webappUrl: serverUrl, use: true });
    await persistence.saveHttpHomeIdentityId({ serverId: id, serverUrl, homeServerIdentityId: saved });
    await persistence.writeStoredCredentialsForServerId(id, { token, encryption: null });
  }
  (await import('@/configuration')).reloadConfiguration();
  return persistence;
}

async function server(...args: string[]) {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...values) => { lines.push(values.join(' ')); });
  await (await import('@/cli/commands/server/subcommands')).runServerSubcommand(args[0]!, args);
  return lines.join('\n');
}

it('sends no old sign-in to another machine after the entry was removed and added again', async () => {
  await withTempDir('happier-remove-sign-in-', async homeDir => {
    const other = await listen('srv_other');
    const persistence = await saveTwoEntries(homeDir, other.serverUrl);

    const output = await server('remove', 'custom');
    expect(other.requests).toEqual([]);
    expect(output).toMatch(/sign-in/iu);
    expect(output).toContain('happier auth logout');
    // Another entry keeps its own sign-in, also for the same Home.
    expect(await persistence.readStoredCredentialsForServerId('second')).toMatchObject({ token });

    await server('remove', 'second');
    await server('set', '--server-url', other.serverUrl, '--webapp-url', other.serverUrl);
    (await import('@/configuration')).reloadConfiguration();
    // The first thing `auth login` does is check the stored sign-in with the Home.
    const { resolveActiveServerAuthReadiness } = await import('@/auth/resolveActiveServerAuthReadiness');
    expect(await resolveActiveServerAuthReadiness()).toMatchObject({ credentialState: 'missing' });
    expect(other.requests.filter(request => request.signed)).toEqual([]);
    // Removing isn't a deliberate sign-out that would block the next sign-in.
    expect(await persistence.hasDeliberateHomeSignOut('custom')).toBe(false);
  });
}, 60_000);

it('compares the Home of a sign-in made with an ad hoc address after a new entry took it over', async () => {
  await withTempDir('happier-adopted-sign-in-', async homeDir => {
    const other = await listen('srv_other');
    const persistence = await saveTwoEntries(homeDir, 'http://127.0.0.1:9');
    const { deriveServerIdFromUrl } = await import('./serverId');
    const adHoc = deriveServerIdFromUrl(other.serverUrl);
    await persistence.saveHttpHomeIdentityId({ serverId: adHoc, serverUrl: other.serverUrl, homeServerIdentityId: saved });
    await persistence.writeStoredCredentialsForServerId(adHoc, { token, encryption: null });

    const { addServerProfile } = await import('./serverProfiles');
    const added = await addServerProfile({ name: 'added', serverUrl: other.serverUrl, webappUrl: other.serverUrl, use: true });
    (await import('@/configuration')).reloadConfiguration();
    expect(await persistence.readStoredCredentialsForServerId(added.id)).toMatchObject({ token });

    const { resolveActiveServerAuthReadiness } = await import('@/auth/resolveActiveServerAuthReadiness');
    expect(await resolveActiveServerAuthReadiness()).toMatchObject({ credentialState: 'unknown' });
    expect(other.requests.length).toBeGreaterThan(0);
    expect(other.requests.filter(request => request.signed)).toEqual([]);
  });
}, 60_000);

it('keeps the entry and its sign-in when the daemon that runs for it cannot be stopped', async () => {
  await withTempDir('happier-remove-running-', async homeDir => {
    const daemon = await listen(saved);
    const persistence = await saveTwoEntries(homeDir, 'http://127.0.0.1:9');
    const { configuration } = await import('@/configuration');
    const { resolveDaemonStateCandidatePaths } = await import('@/daemon/ownership/daemonOwnershipPaths');
    const [path] = resolveDaemonStateCandidatePaths({ serverDir: join(configuration.serversDir, 'custom'), preferredRing: configuration.publicReleaseRing });
    await mkdir(dirname(path!), { recursive: true });
    await writeFile(path!, JSON.stringify({ pid: process.pid, httpPort: daemon.port, startedAt: Date.now(),
      startedWithCliVersion: '1.0.0', controlToken: 'made-up-control-token' }));

    await expect(server('remove', 'custom', '--force')).rejects.toThrow(/nothing was removed/u);

    expect(await persistence.readStoredCredentialsForServerId('custom')).toMatchObject({ token });
    expect((await (await import('./serverProfiles')).listServerProfiles()).map(profile => profile.id)).toContain('custom');
  });
}, 60_000);

it.each(['custom', 'second'])('stops only the daemon that runs for the removed Home %s', async (id) => {
  await withTempDir('happier-remove-stops-', async homeDir => {
    const persistence = await saveTwoEntries(homeDir, 'http://127.0.0.1:9');
    const { writeDaemonStateFixture, spawnSleepyDetachedProcess } = await import('@/daemon/testkit/fakeDaemonLifecycle.testkit');
    const daemons = new Map<string, Awaited<ReturnType<typeof listen>>>();
    for (const serverId of ['custom', 'second']) {
      const child = spawnSleepyDetachedProcess(['/opt/happier/package-dist/index.mjs', 'daemon', 'start-sync']);
      stops.push(() => child.kill());
      const daemon = await listen(saved, () => { process.kill(child.pid, 'SIGTERM'); });
      daemons.set(serverId, daemon);
      await writeDaemonStateFixture(homeDir, serverId, { pid: child.pid, httpPort: daemon.port, controlToken: 'made-up-control-token' });
    }

    const output = await server('remove', id);

    const stopped = [...daemons].filter(([, daemon]) => daemon.requests.some(request => request.path === '/stop')).map(([serverId]) => serverId);
    expect(stopped).toEqual([id]);
    expect(output).toContain(`Stopped the background service for ${id}`);
    expect(await persistence.readStoredCredentialsForServerId(id)).toBeNull();
    expect((await (await import('./serverProfiles')).listServerProfiles()).map(profile => profile.id)).not.toContain(id);
  });
}, 60_000);
