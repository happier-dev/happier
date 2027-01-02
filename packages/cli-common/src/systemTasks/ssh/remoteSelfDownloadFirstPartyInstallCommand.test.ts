import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createCliPayloadFixture } from '../testkit/createCliPayloadFixture.js';
import { runOpenSshCommand } from '../../ssh/openSshRunner.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import { readRemoteFirstPartyPromotionMetadata, resolveRemoteFirstPartyInstallLayout } from './remoteFirstPartyInstallPath.js';
import { FIRST_PARTY_ACTIVATION_LOCK_TARGET } from '../../firstPartyRuntime/installLayoutContract.js';
import { resolveManagedGuestCliRelease } from '../../firstPartyRuntime/resolveManagedGuestCliRelease.js';

import {
  buildRemoteSelfDownloadFirstPartyInstallCommand,
  executeRemoteSelfDownloadFirstPartyInstallPlan,
  resolveRemoteSelfDownloadFirstPartyInstallPlan,
} from './remoteSelfDownloadFirstPartyInstallCommand.js';
import { createMinisignTestSigner } from '../../../../../scripts/testing/releaseArtifactFixtures.mjs';

describe('remote self-download first-party installer command', () => {
  it.each([
    { channel: 'stable', tag: 'cli-stable', folder: '.happier' },
    { channel: 'dev', tag: 'cli-dev', folder: '.happier' },
    { channel: 'alpha', tag: 'cli-alpha', folder: '.happier-alpha' },
  ] as const)('requests $tag and places the SSH install in $folder', async ({ channel, tag, folder }) => {
    const requested: string[] = [];
    await expect(resolveRemoteSelfDownloadFirstPartyInstallPlan({
      componentId: 'happier-cli', channel, os: 'linux', arch: 'x64',
      fetchImpl: async (url) => {
        requested.push(new URL(String(url)).pathname);
        return Response.json({ assets: [] });
      },
      runRemoteText: async () => { throw new Error('Missing assets must prevent guest downloads'); },
    })).rejects.toThrow(/missing checksums/);
    expect(requested).toEqual([`/repos/happier-dev/happier/releases/tags/${tag}`]);
    expect(resolveRemoteFirstPartyInstallLayout({ componentId: 'happier-cli', channel, versionId: '0.3.0' }).remoteHomeDir)
      .toBe(`$HOME/${folder}`);
  });

  it('uses the same release source for version selection and exact-tag lookup', async () => {
    const requests: Array<{ path: string | undefined; authorized: boolean; agent: string | undefined }> = [];
    const server = createServer((request, response) => {
      requests.push({
        path: request.url,
        authorized: request.headers.authorization === 'Bearer fixture-fallback'
          || request.headers.authorization === 'Bearer fixture-override',
        agent: request.headers['user-agent'],
      });
      response.end(JSON.stringify(request.url?.includes('/tags/') ? { assets: [] } : [{ tag_name: 'cli-v1.2.3' }]));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP listener');
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', undefined);
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_REPO', undefined);
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_TOKEN', undefined);
      vi.stubEnv('HAPPIER_GITHUB_REPO', 'fixture/fallback');
      vi.stubEnv('HAPPIER_GITHUB_TOKEN', 'fixture-fallback');
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_USER_AGENT', 'fixture-fallback-agent');
      const fetchImpl: typeof fetch = (url, init) => {
        const request = new URL(String(url));
        expect(request.origin).toBe('https://api.github.com');
        return fetch(`http://127.0.0.1:${address.port}${request.pathname}`, init);
      };
      for (const settings of [{}, { githubRepo: 'fixture/override', githubToken: 'fixture-override', userAgent: 'fixture-override-agent' }]) {
        const { versionId } = await resolveManagedGuestCliRelease({ line: '1.2', channel: 'stable', fetchImpl, ...settings });
        await expect(resolveRemoteSelfDownloadFirstPartyInstallPlan({
          componentId: 'happier-cli', os: 'linux', arch: 'x64', versionId, fetchImpl, ...settings,
          runRemoteText: async () => { throw new Error('Missing assets must prevent guest downloads'); },
        })).rejects.toThrow(/missing checksums/);
      }
      expect(requests).toEqual(['fallback', 'override'].flatMap(source => [
        { path: `/repos/fixture/${source}/releases`, authorized: true, agent: `fixture-${source}-agent` },
        { path: `/repos/fixture/${source}/releases/tags/cli-v1.2.3`, authorized: true, agent: `fixture-${source}-agent` },
      ]));
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('tells an ordinary user how to add the missing libatomic before the payload runs', async () => {
    if (process.platform === 'win32') return; // The command runs in a POSIX shell on the person's machine.
    const root = await mkdtemp(join(tmpdir(), 'happier-libatomic-'));
    try {
      const payload = join(root, 'payload', 'guest-payload');
      const tools = join(root, 'tools');
      await mkdir(payload, { recursive: true });
      await mkdir(tools);
      await writeFile(join(payload, 'happier'), '#!/bin/sh\necho "error while loading shared libraries: libatomic.so.1" >&2\nexit 127\n', { mode: 0o755 });
      await writeFile(join(tools, 'id'), '#!/bin/sh\necho 1000\n', { mode: 0o755 });
      await writeFile(join(tools, 'ldd'), '#!/bin/sh\necho "libatomic.so.1 => not found"\n', { mode: 0o755 });
      const archivePath = join(root, 'archive.tar.gz');
      await promisify(execFile)('tar', ['-czf', archivePath, '-C', dirname(payload), basename(payload)]);
      const command = buildRemoteSelfDownloadFirstPartyInstallCommand({
        componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', os: 'linux', archivePath, remoteHomeDir: join(root, 'install'),
        expectedSha256: createHash('sha256').update(await readFile(archivePath)).digest('hex'),
      });
      await writeFile(join(tools, 'apt-get'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
      const runRemoteText = async (command: string) => {
        try {
          return { status: 0, ...await promisify(execFile)('/bin/bash', ['-c', command], {
            env: { ...process.env, HOME: root, PATH: `${tools}:${process.env.PATH}` },
          }) };
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || !('stdout' in error) || !('stderr' in error)) throw error;
          return { status: Number(error.code), stdout: String(error.stdout), stderr: String(error.stderr) };
        }
      };
      expect(await runRemoteText(command)).toMatchObject({
        status: 1, stderr: 'Happier needs libatomic.so.1, so run sudo apt-get install -y libatomic1 on the remote computer and then run this command again.\n',
      });
      await expect(executeRemoteSelfDownloadFirstPartyInstallPlan({
        componentId: 'happier-cli', channel: 'stable', remoteHomeDir: join(root, 'install'), versionsDirKnownAbsent: true,
        plan: { command, binaryPath: join(root, 'install', 'cli', 'current', 'happier'), source: 'home-payload', versionId: '1.2.3' },
        runRemoteText,
      })).rejects.toMatchObject({
        code: 'guest_cli_libatomic_missing',
        message: 'Happier needs libatomic.so.1, so run sudo apt-get install -y libatomic1 on the remote computer and then run this command again.',
      });
      await expect(lstat(join(root, 'install', 'cli', 'current'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('says why unpacking stopped without one line for every file', async () => {
    if (process.platform === 'win32') return; // The command runs in a POSIX shell on the person's machine.
    const root = await mkdtemp(join(tmpdir(), 'happier-full-disk-'));
    try {
      const tools = join(root, 'tools');
      await mkdir(tools);
      // What GNU tar writes for a release of 30,000 files when the disk is full.
      await writeFile(join(tools, 'tar'), `#!/bin/sh
awk 'BEGIN { for (i = 0; i < 30000; i++) print "tar: happier/node_modules/package/dist/file-" i ".js: Cannot open: No space left on device" }' >&2
exit 2
`, { mode: 0o755 });
      const archivePath = join(root, 'archive.tar.gz');
      await writeFile(archivePath, 'archive');
      const command = buildRemoteSelfDownloadFirstPartyInstallCommand({
        componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', os: 'linux', archivePath, remoteHomeDir: join(root, 'install'),
        expectedSha256: createHash('sha256').update('archive').digest('hex'),
      });
      const result = await runOpenSshCommand({
        command: '/bin/bash', args: ['-c', command], env: { ...process.env, HOME: root, PATH: `${tools}:${process.env.PATH}` },
        errorPrefix: 'Install', rejectOnNonZero: false,
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('No space left on device');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([403, 429])('preserves the API %s rate-limit refusal for task and managed bootstrap consumers', async status => {
    const failure = await resolveRemoteSelfDownloadFirstPartyInstallPlan({
      componentId: 'happier-cli', channel: 'stable', os: 'linux', arch: 'x64',
      githubToken: '',
      fetchImpl: async () => new Response('{"message":"API rate limit exceeded"}', { status,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' } }),
      runRemoteText: async () => { throw new Error('Rate-limited metadata must not start guest downloads'); },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SystemTaskExecutionError);
    expect(failure).toMatchObject({ code: 'github_rate_limited',
      message: expect.stringContaining('Try again after') });
  });

  it.each([
    { status: null }, { status: 302 }, { status: 307 }, { status: null, versionId: '1.2.3' },
  ])('resolves signed checksums through the guest without controller asset CORS ($status, $versionId)', async ({ status, versionId }) => {
    const checksums = `${'c'.repeat(64)}  happier-v1.2.3-linux-x64.tar.gz\n`;
    const signer = createMinisignTestSigner();
    const minisignPublicKey = signer.publicKeyFile;
    const minisignSignature = signer.sign(checksums);
    const credentialsByPath: Array<{ path: string; credentialPresent: boolean }> = [];
    const server = createServer((request, response) => {
      credentialsByPath.push({ path: request.url ?? '', credentialPresent: Boolean(request.headers.authorization) });
      if (request.url === '/checksums.txt') return void response.end(checksums);
      if (request.url === '/checksums.txt.minisig2') return void response.end(minisignSignature);
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP listener');
      const origin = `http://127.0.0.1:${address.port}`;
      if (request.url === '/release' && status !== null) {
        response.writeHead(status, { location: 'https://releases.example.test/release-complete' }).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ assets: [
        { name: 'checksums-happier-v1.2.3.txt', browser_download_url: `${origin}/checksums.txt` },
        { name: 'checksums-happier-v1.2.3.txt.minisig2', browser_download_url: `${origin}/checksums.txt.minisig2` },
        { name: 'happier-v1.2.3-linux-x64.tar.gz', browser_download_url: `${origin}/archive.tar.gz` },
      ] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP listener');
      const origin = `http://127.0.0.1:${address.port}`;
      const requestedMetadata: string[] = [];
      const fetchImpl: typeof fetch = async (url, init) => {
        if (String(url).includes('/checksums.txt')) throw new TypeError('Asset download blocked by CORS');
        requestedMetadata.push(String(url));
        const requestUrl = new URL(String(url));
        // Preserve the logical HTTPS origins observed by the redirect policy.
        if (requestUrl.hostname === 'api.github.com') return await fetch(`${origin}/release`, init);
        if (requestUrl.hostname === 'releases.example.test') return await fetch(`${origin}${requestUrl.pathname}`, init);
        return await fetch(url, init);
      };
      const plan = await resolveRemoteSelfDownloadFirstPartyInstallPlan({
        componentId: 'happier-cli', os: 'linux', arch: 'x64', githubToken: 'synthetic-test-credential', fetchImpl, minisignPublicKey,
        ...(versionId ? { versionId } : {}),
        // Guest command IO is an external boundary; model its HTTP download without controller CORS.
        runRemoteText: async command => {
          const url = command.includes('/checksums.txt.minisig2') ? `${origin}/checksums.txt.minisig2` : `${origin}/checksums.txt`;
          const response = await fetch(url);
          return { status: response.ok ? 0 : 1, stdout: await response.text(), stderr: '' };
        },
      });
      expect(plan.versionId).toBe('1.2.3');
      expect(requestedMetadata[0]).toBe(`https://api.github.com/repos/happier-dev/happier/releases/tags/${versionId ? 'cli-v1.2.3' : 'cli-stable'}`);
      expect(credentialsByPath).toEqual([
        { path: '/release', credentialPresent: true },
        ...(status === null ? [] : [{ path: '/release-complete', credentialPresent: false }]),
        { path: '/checksums.txt', credentialPresent: false },
        { path: '/checksums.txt.minisig2', credentialPresent: false },
      ]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('refuses a release whose archive differs from the exact selected version before guest download', async () => {
    let guestCommands = 0;
    await expect(resolveRemoteSelfDownloadFirstPartyInstallPlan({
      componentId: 'happier-cli', os: 'linux', arch: 'x64', versionId: '0.3.4',
      fetchImpl: async () => Response.json({ assets: [
        { name: 'checksums-happier-v0.2.20.txt', browser_download_url: 'https://downloads.example/checksums.txt' },
        { name: 'checksums-happier-v0.2.20.txt.minisig2', browser_download_url: 'https://downloads.example/checksums.txt.minisig2' },
        { name: 'happier-v0.2.20-linux-x64.tar.gz', browser_download_url: 'https://downloads.example/cli.tar.gz' },
      ] }),
      runRemoteText: async () => { guestCommands++; return { status: 0, stdout: '', stderr: '' }; },
    })).rejects.toMatchObject({ code: 'guest_payload_missing' });
    expect(guestCommands).toBe(0);
  });

  it.skipIf(process.platform === 'win32')('does not publish an executable guest payload whose native loader exits 127', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-guest-loader-'));
    const run = promisify(execFile);
    try {
      const payload = join(root, 'payload');
      const home = join(root, 'home');
      const archivePath = join(root, 'payload.tar.gz');
      await mkdir(payload);
      await writeFile(join(payload, 'package.json'), '{"name":"@happier-dev/cli","version":"0.3.0"}');
      // OS executable boundary: an ELF loader fails before the CLI can dispatch.
      // Keep promotion, extraction, hashing and cleanup real.
      await writeFile(join(payload, 'happier'), '#!/bin/sh\nprintf "%s\\n" "happier: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory" >&2\nexit 127\n', { mode: 0o755 });
      await run('tar', ['-czf', archivePath, '-C', root, 'payload']);
      const command = buildRemoteSelfDownloadFirstPartyInstallCommand({
        componentId: 'happier-cli', channel: 'stable', versionId: '0.3.0', archivePath,
        expectedSha256: createHash('sha256').update(await readFile(archivePath)).digest('hex'), managedGuest: true, os: 'linux',
      });
      await expect(run('/bin/sh', ['-c', command], { env: { ...process.env, HOME: home } }))
        .rejects.toMatchObject({ code: 127, stderr: expect.stringContaining('libatomic.so.1') });
      await expect(lstat(join(home, '.happier/cli/current'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(lstat(join(home, '.happier/cli/current.version'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await readdir(join(home, '.happier/cli'))).filter(name => name.startsWith('bootstrap-extract.'))).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('builds an install command that verifies a locally resolved checksum without remote minisign', async () => {
    const command = buildRemoteSelfDownloadFirstPartyInstallCommand({
      componentId: 'happier-cli',
      channel: 'stable',
      versionId: '1.2.3',
      expectedSha256: 'a'.repeat(64),
      archive: {
        name: 'happier-v1.2.3-linux-x64.tar.gz',
        url: 'https://downloads.example.test/happier.tar.gz',
      },
    });

    expect(command).not.toContain('command -v minisign');
    expect(command).not.toContain('minisign -Vm');
    expect(command).not.toContain('checksums.txt.minisig2');
    expect(command).toContain(`expected_sha='${'a'.repeat(64)}'`);
    expect(command).toContain('checksum verification failed');
    expect(command).not.toMatch(/curl\b[^|]*\|\s*(?:sh|bash)/u);
  });

  it('stages and promotes a verified self-download in a remote HOME containing spaces', async () => {
    if (process.platform === 'win32') return; // The remote installer runs on POSIX targets.
    const root = await mkdtemp(join(tmpdir(), 'happier-self-download-'));
    const home = join(root, 'home with spaces');
    const fixture = await createCliPayloadFixture();
    const archivePath = join(root, 'payload.tar.gz');
    const run = promisify(execFile);
    try {
      await mkdir(home);
      await run('tar', ['-czf', archivePath, '-C', dirname(fixture.payloadRoot), basename(fixture.payloadRoot)]);
      const command = buildRemoteSelfDownloadFirstPartyInstallCommand({
        componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3',
        archive: { name: 'payload.tar.gz', url: pathToFileURL(archivePath).href },
        expectedSha256: createHash('sha256').update(await readFile(archivePath)).digest('hex'),
      });
      await run('/bin/sh', ['-c', command], { cwd: root, env: { ...process.env, HOME: home } });
      await run(join(home, '.happier', 'cli', 'current', 'happier'), []);
      expect(await readFile(join(home, '.happier', 'cli', 'current.version'), 'utf8')).toBe('1.2.3\n');
    } finally {
      await fixture.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32').each(['stable', 'publicdev', 'alpha'] as const)(
    'publishes the canonical %s layout without booting the fresh guest CLI, then uses it for upgrades', async channel => {
      const root = await mkdtemp(join(tmpdir(), 'happier-guest-promotion-parity-'));
      const fixture = await createCliPayloadFixture();
      const archivePath = join(root, 'payload.tar.gz');
      const boots = join(root, 'boots');
      const run = promisify(execFile);
      const contents = async (path: string): Promise<unknown> => {
        const info = await lstat(path);
        if (info.isSymbolicLink()) return { link: await readlink(path) };
        const mode = info.mode & 0o7777;
        if (info.isDirectory()) return { mode, entries: await Promise.all((await readdir(path)).sort().map(async name => [name, await contents(join(path, name))])) };
        return { mode, bytes: await readFile(path) };
      };
      try {
        const bin = join(fixture.payloadRoot, 'tools');
        await mkdir(bin);
        await writeFile(join(bin, 'tool'), 'tool bytes', { mode: 0o550 });
        await writeFile(join(bin, 'data'), 'data bytes', { mode: 0o666 });
        await symlink('tool', join(bin, 'tool-link'));
        await chmod(bin, 0o555);
        await writeFile(join(fixture.payloadRoot, 'public-release-ring.id'), 'original\n', { mode: 0o444 });
        await writeFile(join(fixture.payloadRoot, 'package.json'), '{"name":"@happier-dev/cli","version":"1.2.3-beta.1"}', { mode: 0o444 });
        try { await run('tar', ['-czf', archivePath, '-C', dirname(fixture.payloadRoot), basename(fixture.payloadRoot)]); }
        finally { await chmod(bin, 0o755); }
        const expectedSha256 = createHash('sha256').update(await readFile(archivePath)).digest('hex');
        const install = async (home: string, versionId: string, managedGuest: boolean, options?: { os?: 'win32'; path?: string }) => {
          const command = buildRemoteSelfDownloadFirstPartyInstallCommand({
            componentId: 'happier-cli', channel, versionId, archivePath, expectedSha256, managedGuest, os: options?.os ?? 'linux',
            tracePromotion: true,
          });
          return run('/bin/sh', ['-c', `umask 027; ${command}`], { env: {
            ...process.env, HOME: home, HAPPIER_TEST_PAYLOAD_INSTALL_BOOTS: boots, PATH: options?.path ?? process.env.PATH,
          } });
        };
        const installFolder = channel === 'alpha' ? '.happier-alpha' : '.happier';
        const guest = join(root, 'guest with spaces');
        if (channel === 'alpha') {
          await mkdir(join(guest, '.happier'), { recursive: true });
          await writeFile(join(guest, '.happier', 'stable-data'), 'stable');
        }
        const reference = join(root, 'reference');
        expect(readRemoteFirstPartyPromotionMetadata((await install(guest, '1.2.3', true)).stdout))
          .toEqual({ promotionBranch: 'shell' });
        expect(await readdir(root)).not.toContain('boots');
        await install(reference, '1.2.3', false);
        expect(await contents(join(guest, installFolder))).toEqual(await contents(join(reference, installFolder)));
        if (channel === 'alpha') expect(await readdir(join(guest, '.happier'))).toEqual(['stable-data']);
        expect(await readFile(boots, 'utf8')).toBe('self __install-payload\n');

        const layout = resolveRemoteFirstPartyInstallLayout({ componentId: 'happier-cli', channel, versionId: '1.2.4' });
        expect(readRemoteFirstPartyPromotionMetadata((await install(guest, '1.2.4', true)).stdout))
          .toEqual({ promotionBranch: 'embedded' });
        expect(await readFile(boots, 'utf8')).toBe('self __install-payload\n'.repeat(2));
        expect(await readlink(layout.currentPath.replace('$HOME', guest))).toBe('versions/1.2.4');
        expect(await readlink(layout.previousPath.replace('$HOME', guest))).toBe('versions/1.2.3');
        expect(await readFile(join(layout.installRoot.replace('$HOME', guest), 'previous.version'), 'utf8')).toBe('1.2.3\n');

        if (channel === 'stable') {
          const tools = join(root, 'boundary-tools');
          await mkdir(tools);
          const path = `${tools}:${process.env.PATH}`;
          const unsupported = join(root, 'unsupported');
          expect(readRemoteFirstPartyPromotionMetadata((await install(unsupported, '1.2.3', true, { os: 'win32' })).stdout))
            .toEqual({ promotionBranch: 'embedded' });
          expect(await readFile(boots, 'utf8')).toBe('self __install-payload\n'.repeat(3));

          // Keep the activation lock busy during selection, then let the embedded
          // installer acquire it through the real lock owner after the holder exits.
          const busy = join(root, 'busy');
          const activationLock = join(busy, '.happier', `${FIRST_PARTY_ACTIVATION_LOCK_TARGET}.lock`);
          await mkdir(activationLock, { recursive: true });
          const originalLauncher = await readFile(join(fixture.payloadRoot, 'happier'), 'utf8');
          await writeFile(join(fixture.payloadRoot, 'happier'),
            originalLauncher.replace('#!/bin/sh\n', `#!/bin/sh\nrmdir "$HOME/.happier/${FIRST_PARTY_ACTIVATION_LOCK_TARGET}.lock" || exit $?\n`));
          const busyArchive = join(root, 'busy.tar.gz');
          await run('tar', ['-czf', busyArchive, '-C', dirname(fixture.payloadRoot), basename(fixture.payloadRoot)]);
          const busyCommand = buildRemoteSelfDownloadFirstPartyInstallCommand({
            componentId: 'happier-cli', channel, versionId: '1.2.3', archivePath: busyArchive, managedGuest: true, os: 'linux',
            expectedSha256: createHash('sha256').update(await readFile(busyArchive)).digest('hex'), tracePromotion: true,
          });
          const busyResult = await run('/bin/sh', ['-c', busyCommand], { env: { ...process.env, HOME: busy, HAPPIER_TEST_PAYLOAD_INSTALL_BOOTS: boots } });
          expect(readRemoteFirstPartyPromotionMetadata(busyResult.stdout)).toEqual({ promotionBranch: 'embedded' });
          expect(await readFile(boots, 'utf8')).toBe('self __install-payload\n'.repeat(4));

          // A verified archive whose extraction fails still releases private staging.
          await writeFile(join(tools, 'tar'), '#!/bin/sh\nmkdir "$4/partial" && chmod 555 "$4/partial"\nexit 41\n', { mode: 0o755 });
          const failed = join(root, 'failed');
          await expect(install(failed, '1.2.3', true, { path })).rejects.toMatchObject({ code: 41 });
          expect(await readdir(join(failed, '.happier/cli'))).toEqual([]);
          expect(await readFile(boots, 'utf8')).toBe('self __install-payload\n'.repeat(4));
        }
      } finally {
        await fixture.cleanup();
        await rm(root, { recursive: true, force: true });
      }
    });

  it('resolves release metadata locally before building the remote install command', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const textUrl = String(url);
      if (textUrl.endsWith('/checksums.txt')) {
        return {
          ok: true,
          status: 200,
          text: async () => `${'c'.repeat(64)}  happier-v1.2.3-linux-x64.tar.gz\n`,
        } satisfies Pick<Response, 'ok' | 'status' | 'text'> as Response;
      }
      if (textUrl.endsWith('/checksums.txt.minisig2')) {
        return {
          ok: true,
          status: 200,
          text: async () => 'trusted minisign payload',
        } satisfies Pick<Response, 'ok' | 'status' | 'text'> as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          assets: [
            {
              name: 'checksums-happier-v1.2.3.txt',
              browser_download_url: 'https://downloads.example.test/checksums.txt',
            },
            {
              name: 'checksums-happier-v1.2.3.txt.minisig2',
              browser_download_url: 'https://downloads.example.test/checksums.txt.minisig2',
            },
            {
              name: 'happier-v1.2.3-linux-x64.tar.gz',
              browser_download_url: 'https://downloads.example.test/happier.tar.gz',
            },
          ],
        }),
      } satisfies Pick<Response, 'ok' | 'status' | 'json'> as Response;
    });

    const plan = await resolveRemoteSelfDownloadFirstPartyInstallPlan({
      componentId: 'happier-cli',
      channel: 'stable',
      os: 'linux',
      arch: 'x64',
      minisignPublicKey: 'RWQ85PZ7FyiukYbL3qv/bKnwgbT68wLVzotapeMFIb8n+c7pBQ7U8W2t',
      fetchImpl,
      verifyMinisign: vi.fn(() => true),
      runRemoteText: async command => ({ status: 0, stdout: command.includes('.minisig2')
        ? 'trusted minisign payload' : `${'c'.repeat(64)}  happier-v1.2.3-linux-x64.tar.gz\n`, stderr: '' }),
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.github.com/repos/happier-dev/happier/releases/tags/cli-stable',
      expect.objectContaining({
        headers: expect.objectContaining({
          accept: 'application/vnd.github+json',
        }),
      }),
    );
    expect(plan.binaryPath).toBe('$HOME/.happier/cli/current/happier');
    expect(plan.versionId).toBe('1.2.3');
    expect(plan.command).toContain('https://downloads.example.test/happier.tar.gz');
    expect(plan.command).not.toContain('https://downloads.example.test/checksums.txt.minisig2');
    expect(plan.command).toContain(`expected_sha='${'c'.repeat(64)}'`);
  });

  it('fails closed when local minisign verification rejects the checksums', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const textUrl = String(url);
      if (textUrl.endsWith('/checksums.txt')) {
        return {
          ok: true,
          status: 200,
          text: async () => `${'c'.repeat(64)}  happier-v1.2.3-linux-x64.tar.gz\n`,
        } satisfies Pick<Response, 'ok' | 'status' | 'text'> as Response;
      }
      if (textUrl.endsWith('/checksums.txt.minisig2')) {
        return {
          ok: true,
          status: 200,
          text: async () => 'invalid minisign payload',
        } satisfies Pick<Response, 'ok' | 'status' | 'text'> as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          assets: [
            {
              name: 'checksums-happier-v1.2.3.txt',
              browser_download_url: 'https://downloads.example.test/checksums.txt',
            },
            {
              name: 'checksums-happier-v1.2.3.txt.minisig2',
              browser_download_url: 'https://downloads.example.test/checksums.txt.minisig2',
            },
            {
              name: 'happier-v1.2.3-linux-x64.tar.gz',
              browser_download_url: 'https://downloads.example.test/happier.tar.gz',
            },
          ],
        }),
      } satisfies Pick<Response, 'ok' | 'status' | 'json'> as Response;
    });

    const refusal = (fetchRelease: typeof fetch) => resolveRemoteSelfDownloadFirstPartyInstallPlan({
      componentId: 'happier-cli',
      channel: 'stable',
      os: 'linux',
      arch: 'x64',
      fetchImpl: fetchRelease,
      runRemoteText: async command => ({ status: 0, stdout: command.includes('.minisig2')
        ? 'invalid minisign payload' : `${'c'.repeat(64)}  happier-v1.2.3-linux-x64.tar.gz\n`, stderr: '' }),
    }).then(() => '', (error: unknown) => error instanceof Error ? error.message : String(error));
    const next = "so nothing was installed. Try again later. If it stays like this, tell us: https://github.com/happier-dev/happier/issues\nDetails: ";
    expect(await refusal(fetchImpl))
      .toBe(`This release's signature doesn't match, ${next}[native-ssh-bootstrap] release checksums signature verification failed`);
    expect(await refusal(async () => Response.json({ assets: ['checksums-happier-v1.2.3.txt', 'happier-v1.2.3-linux-x64.tar.gz']
      .map(name => ({ name, browser_download_url: `https://downloads.example.test/${name}` })) })))
      .toBe(`This release's signature is missing, ${next}[release-assets] missing release asset: checksums-happier-v1.2.3.txt.minisig2`);
  });

  it.skipIf(process.platform === 'win32').each([
    { keepNewer: true, expectedVersion: '0.3.8' },
    { keepNewer: false, expectedVersion: '0.2.9' },
  ])('uses $expectedVersion when rolling setup is $keepNewer', async ({ keepNewer, expectedVersion }) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-ssh-retain-version-'));
    const layout = resolveRemoteFirstPartyInstallLayout({
      componentId: 'happier-cli', channel: 'stable', remoteHomeDir: home, versionId: 'home-payload-digest',
    });
    try {
      await mkdir(layout.versionDir, { recursive: true });
      await symlink(layout.versionDir, layout.currentPath);
      await writeFile(layout.binaryPath, '#!/bin/sh\nprintf "0.3.8\\n"\n', { mode: 0o755 });
      const run = promisify(execFile);
      const result = await executeRemoteSelfDownloadFirstPartyInstallPlan({
        componentId: 'happier-cli', channel: 'stable', remoteHomeDir: home, keepNewer,
        plan: {
          binaryPath: layout.binaryPath, versionId: '0.2.9', source: 'cli-stable',
          command: `printf '#!/bin/sh\\nprintf "0.2.9\\\\n"\\n' > '${layout.binaryPath}'`,
        },
        runRemoteText: async command => {
          const output = await run('/bin/sh', ['-c', command]);
          return { status: 0, ...output };
        },
      });
      expect(result.status).toBe(0);
      expect((await run(layout.binaryPath, ['--version'])).stdout.trim()).toBe(expectedVersion);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
