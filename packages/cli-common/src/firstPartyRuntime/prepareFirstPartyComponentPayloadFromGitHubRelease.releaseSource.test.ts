import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as tar from 'tar';

import { prepareFirstPartyComponentPayloadFromGitHubRelease, resolveFirstPartyComponentRelease } from './prepareFirstPartyComponentPayloadFromGitHubRelease.js';
import { ensureLocalFirstPartyComponentCommand, ensureLocalRelayServerInstallCommand, resolveInstalledLocalFirstPartyCommand, updateManagedLocalFirstPartyComponent } from '../systemTasks/executors/happierJsonExecutor.js';
import { installVersionedPayload, readInstalledVersionMarkersSync, resolveFirstPartyInstallLayout } from './index.js';
import { createMinisignTestSigner } from '../../../../scripts/testing/releaseArtifactFixtures.mjs';

const override = 'HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL';
const params = { componentId: 'happier-cli', channel: 'stable', os: 'darwin', arch: 'arm64' } as const;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function mirror({ withSignature = true } = {}) {
  let baseUrl = '';
  let authorization: string | undefined;
  const server = http.createServer((req, res) => {
    authorization = req.headers.authorization;
    if (req.url === '/repos/happier-dev/happier/releases/tags/cli-stable') {
      const archive = `happier-v99.0.0-${process.platform}-${process.arch}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`;
      res.end(JSON.stringify({ assets: [...new Set([
        'happier-v99.0.0-darwin-arm64.tar.gz', archive, 'checksums-happier-v99.0.0.txt',
        ...(withSignature ? ['checksums-happier-v99.0.0.txt.minisig2'] : []),
      ])].map((name) => ({ name, browser_download_url: `${baseUrl}/${name}` })) }));
    } else {
      res.end('not signed by the official publisher');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing mirror address');
  baseUrl = `http://127.0.0.1:${address.port}`;
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  // Only the external network boundary is intercepted; real lookup/download/verification stay intact.
  vi.spyOn(https, 'request').mockImplementation(() => { throw new Error('Unexpected public network request'); });
  syncBuiltinESMExports();
  return { baseUrl, authorization: () => authorization };
}

it('verifies a private release after the authenticated asset API redirects to an anonymous download origin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'first-party-private-release-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'payload'));
  await writeFile(join(root, 'payload', 'happier'), 'fixture executable');
  const archiveName = 'happier-v99.0.0-darwin-arm64.tar.gz';
  const archivePath = join(root, archiveName);
  await tar.c({ cwd: root, file: archivePath, gzip: true }, ['payload']);
  const archive = await readFile(archivePath);
  const checksums = `${createHash('sha256').update(archive).digest('hex')}  ${archiveName}\n`;
  const signer = createMinisignTestSigner();
  const signatureText = signer.sign(checksums);
  const documents = new Map([
    ['checksums-happier-v99.0.0.txt', Buffer.from(checksums)],
    ['checksums-happier-v99.0.0.txt.minisig2', Buffer.from(signatureText)],
    [archiveName, archive],
  ]);
  const downloads: Array<{ name: string; credentialPresent: boolean }> = [];
  const downloadServer = http.createServer((request, response) => {
    const name = request.url?.slice(1) ?? '';
    downloads.push({ name, credentialPresent: Boolean(request.headers.authorization) });
    const bytes = documents.get(name);
    if (!bytes) return void response.writeHead(404).end();
    response.end(bytes);
  });
  const apiRequests: string[] = [];
  const downloadOrigin = 'https://downloads.example.test';
  const apiServer = http.createServer((request, response) => {
    if (request.headers.authorization !== 'Bearer fixture-private-release') return void response.writeHead(404).end();
    const path = request.url ?? '';
    if (path === '/repos/fixture/private/releases/tags/cli-stable') {
      return void response.end(JSON.stringify({ assets: [...documents.keys()].map((name, index) => ({
        name, url: `https://api.github.com/repos/fixture/private/releases/assets/${index + 1}`,
        browser_download_url: `${downloadOrigin}/private-browser-url/${name}`,
      })) }));
    }
    const asset = [...documents.keys()][Number(path.split('/').pop()) - 1];
    if (!asset || request.headers.accept !== 'application/octet-stream') return void response.writeHead(404).end();
    apiRequests.push(asset);
    response.writeHead(302, { location: `${downloadOrigin}/${asset}` }).end();
  });
  const listen = async (server: http.Server) => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    return `http://127.0.0.1:${address.port}`;
  };
  const localDownloadOrigin = await listen(downloadServer);
  const apiOrigin = await listen(apiServer);
  vi.spyOn(https, 'request').mockImplementation((url, options, callback) => {
    const requested = new URL(String(url));
    expect(['https://api.github.com', downloadOrigin]).toContain(requested.origin);
    const local = requested.origin === downloadOrigin ? localDownloadOrigin : apiOrigin;
    return http.request(new URL(requested.pathname, local), options, callback);
  });
  syncBuiltinESMExports();
  vi.stubEnv(override, undefined);
  const prepared = await prepareFirstPartyComponentPayloadFromGitHubRelease({
    ...params, githubRepo: 'fixture/private', githubToken: 'fixture-private-release',
    minisignPubkeyFile: signer.publicKeyFile,
  });
  cleanups.push(prepared.cleanup);
  expect(await readFile(join(prepared.payloadRoot, 'happier'), 'utf8')).toBe('fixture executable');
  expect(apiRequests).toEqual([...documents.keys()]);
  expect(downloads).toEqual([...documents.keys()].map(name => ({ name, credentialPresent: false })));
});

describe('development first-party release mirror', () => {
  it.each(['missing', 'old'] as const)('preserves the old server when a compatible release is %s', async (availability) => {
    const home = await mkdtemp(join(tmpdir(), 'first-party-server-upgrade-'));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const processEnv = { HAPPIER_HOME_DIR: home, HAPPIER_STACK_REPO_DIR: home, PATH: '' };
    const target = { componentId: 'happier-server', releaseRing: 'publicdev', processEnv } as const;
    const payloadRoot = join(home, 'payload');
    await mkdir(payloadRoot);
    await writeFile(join(payloadRoot, process.platform === 'win32' ? 'happier-server.exe' : 'happier-server'), 'previous server');
    const versionId = '0.2.6-dev.119.1';
    await installVersionedPayload({ ...target, versionId, payloadRoot });
    let baseUrl = '';
    const requests: string[] = [];
    const server = http.createServer((req, res) => {
      requests.push(req.url ?? '');
      if (availability === 'missing' || !req.url?.includes('/releases/tags/')) {
        res.writeHead(404).end();
        return;
      }
      const os = process.platform === 'win32' ? 'windows' : process.platform;
      const archive = `happier-server-v${versionId}-${os}-${process.arch}.${os === 'windows' ? 'zip' : 'tar.gz'}`;
      const checksums = `checksums-happier-server-v${versionId}.txt`;
      res.end(JSON.stringify({ assets: [archive, checksums, `${checksums}.minisig2`].map((name) => ({
        name, browser_download_url: `${baseUrl}/${name}`,
      })) }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing mirror address');
    baseUrl = `http://127.0.0.1:${address.port}`;
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    });
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv(override, baseUrl);
    const update = { ...target, minimumVersion: '0.3.0-0' };
    await expect(ensureLocalFirstPartyComponentCommand(update)).rejects.toMatchObject({
      code: 'cli_acquisition_resolvingRelease_failed',
    });
    expect(new Set(requests)).toEqual(new Set(['/repos/happier-dev/happier/releases/tags/server-dev']));
    expect(readInstalledVersionMarkersSync(resolveFirstPartyInstallLayout(target)).currentVersionId).toBe(versionId);
  });

  it.each([
    { published: '0.3.2', result: 'fetches' },
    { published: '0.3.1', result: 'keeps' },
    { published: '0.3.0', result: 'keeps' },
    { published: null, result: 'keeps' },
  ])('install or update $result the server here (0.3.1) when the channel offers $published', async ({ published, result }) => {
    const home = await mkdtemp(join(tmpdir(), 'first-party-server-latest-'));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const target = {
      componentId: 'happier-server', releaseRing: 'publicdev',
      processEnv: { HAPPIER_HOME_DIR: home, HAPPIER_STACK_REPO_DIR: home, PATH: '' },
    } as const;
    const payloadRoot = join(home, 'payload');
    await mkdir(payloadRoot);
    await writeFile(join(payloadRoot, process.platform === 'win32' ? 'happier-server.exe' : 'happier-server'), 'server');
    await installVersionedPayload({ ...target, versionId: '0.3.1', payloadRoot });
    let baseUrl = '';
    let releaseLookups = 0;
    const server = http.createServer((req, res) => {
      if (req.url?.includes('/releases/tags/') && ++releaseLookups > 1) {
        res.writeHead(503).end();
        return;
      }
      if (!published) { res.writeHead(404).end(); return; }
      const os = process.platform === 'win32' ? 'windows' : process.platform;
      const checksums = `checksums-happier-server-v${published}.txt`;
      res.end(req.url?.includes('/releases/tags/') ? JSON.stringify({ assets: [
        `happier-server-v${published}-${os}-${process.arch}.${os === 'windows' ? 'zip' : 'tar.gz'}`, checksums, `${checksums}.minisig2`,
      ].map((name) => ({ name, browser_download_url: `${baseUrl}/${name}` })) }) : 'not signed by the official publisher');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing mirror address');
    baseUrl = `http://127.0.0.1:${address.port}`;
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    });
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv(override, baseUrl);

    const command = ensureLocalRelayServerInstallCommand({ ...target, mode: 'user' });
    // The mirror cannot sign, so reaching verification proves the newer release was fetched.
    if (result === 'fetches') await expect(command).rejects.toMatchObject({ code: 'cli_acquisition_verifying_failed' });
    else await expect(command).resolves.toEqual({
      command: resolveInstalledLocalFirstPartyCommand(target)?.command,
      versionId: '0.3.1',
    });
    if (published) expect(releaseLookups).toBe(1);
  });

  it('resolves through loopback without forwarding GitHub credentials and keeps official signature verification', async () => {
    const fixture = await mirror();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv(override, fixture.baseUrl);
    const release = await resolveFirstPartyComponentRelease({ ...params, githubToken: 'fixture-token' });
    expect(release.versionId).toBe('99.0.0');
    expect(fixture.authorization()).toBeUndefined();
    await expect(prepareFirstPartyComponentPayloadFromGitHubRelease(params)).rejects.toThrow(/signature verification failed/i);
    const home = await mkdtemp(join(tmpdir(), 'first-party-mirror-home-'));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    // The evolved 0.3 bootstrap consumes this shared executor, with its real acquisition path.
    const failure = await ensureLocalFirstPartyComponentCommand({
      componentId: 'happier-cli', releaseRing: 'stable',
      processEnv: { HAPPIER_HOME_DIR: home, HAPPIER_STACK_REPO_DIR: home, PATH: '' },
    }).then(() => null, (error: unknown) => error);
    expect(failure, failure instanceof Error ? failure.message : 'Missing acquisition failure').toMatchObject({ code: 'cli_acquisition_verifying_failed' });
    expect(existsSync(join(home, 'cli/current'))).toBe(false);
  });

  it.each([
    { withSignature: false, problem: 'signature is missing' },
    { withSignature: true, problem: "signature doesn't match" },
  ])('says plainly that the $problem, and names a kept version only to an update', async ({ withSignature, problem }) => {
    const fixture = await mirror({ withSignature });
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv(override, fixture.baseUrl);
    const install = await prepareFirstPartyComponentPayloadFromGitHubRelease(params).then(() => null, (error: unknown) => error);
    expect(install).toMatchObject({
      message: expect.stringMatching(new RegExp(`^This release's ${problem}, so nothing was installed\\. Try again later\\..*\\nDetails: `, 'u')),
    });

    const home = await mkdtemp(join(tmpdir(), 'first-party-refused-update-'));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const processEnv = { HAPPIER_HOME_DIR: home, HAPPIER_STACK_REPO_DIR: home, PATH: '' };
    const payloadRoot = join(home, 'payload');
    await mkdir(payloadRoot);
    await writeFile(join(payloadRoot, process.platform === 'win32' ? 'happier.exe' : 'happier'), 'installed CLI');
    await installVersionedPayload({ componentId: 'happier-cli', channel: 'stable', versionId: '98.0.0', payloadRoot, processEnv });
    await expect(updateManagedLocalFirstPartyComponent({ componentId: 'happier-cli', releaseRing: 'stable', processEnv })).rejects.toMatchObject({
      // The App puts "couldn't verify the download" in the place of this code, not "couldn't find the release".
      code: 'cli_acquisition_verifying_failed',
      message: expect.stringContaining(`This update's ${problem}, so nothing was installed and the version you have keeps running.`),
    });
  });

  it.each(['production', 'test', undefined])('rejects the override outside development (%s)', async (mode) => {
    vi.stubEnv('NODE_ENV', mode);
    vi.stubEnv(override, 'http://127.0.0.1:43388');
    await expect(resolveFirstPartyComponentRelease(params)).rejects.toThrow(/override.*development/i);
  });

  it.each(['', 'not a URL', 'https://mirror.example.test', 'file:///tmp/mirror', 'http://127.0.0.1.evil.test',
    'http://user:password@127.0.0.1', 'http://127.0.0.1/api', 'http://127.0.0.1?token=secret', 'http://127.0.0.1#fragment'])
  ('rejects a malformed or disallowed mirror visibly (%s)', async (value) => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv(override, value);
    await expect(resolveFirstPartyComponentRelease(params)).rejects.toThrow(/override.*loopback/i);
  });
});
