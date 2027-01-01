import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, chmod, rm, mkdir, readFile, access, readdir, symlink, cp, readlink, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { prepareManagedGuestCliBuildInput, readManagedGuestCliInstallIdentity, resolveManagedGuestCliHomePlacement, resolveManagedGuestCliBuildIdentity, resolveManagedGuestCliSource, installManagedGuestCliViaRemoteDownload, selectManagedGuestCliPayload } from './managedGuestCliSupplier.js';
import { GuestCliIdentityV1Schema, type GuestCliIdentityV1 } from '@happier-dev/protocol/features';
import { createCliPayloadFixture } from '../testkit/createCliPayloadFixture.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import { installRemoteFirstPartyComponentPayload } from '../kinds/remoteFirstPartyPayloadInstaller.js';
import { safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { transferOpenSshFile } from '../../ssh/index.js';
import { deliverManagedNativeArchive } from '../../machines/managed/nativeFileDelivery.js';
import { createOpenSshRemoteCliTransport } from './openSshRemoteCliTransport.js';

vi.mock('../../ssh/index.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../ssh/index.js')>(),
  transferOpenSshFile: vi.fn(),
}));

const exec = promisify(execFile);
describe('managed guest CLI source supplier', () => {
  it('refuses a missing guest target or an archive from another Home without downloading a substitute', () => {
    const guestCli = GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'stable', payloads: [{
      target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: 'https://other-home.example/payload.tar.gz',
    }] });
    for (const target of [{ os: 'linux', arch: 'arm64' }, { os: 'linux', arch: 'x64' }] as const) {
      expect(() => selectManagedGuestCliPayload({ guestCli, homeUrl: 'https://home.example', target }))
        .toThrow(expect.objectContaining({ code: 'guest_payload_missing' }));
    }
  });
  it('resolves a Home archive route under the mounted Home and preserves an admitted absolute URL', () => {
    const homeUrl = 'https://home.example:8443/homes/team/';
    const target = { os: 'linux', arch: 'x64' } as const;
    const route = '/v1/runtime/guest-cli/payloads/linux/x64';
    for (const [url, expected] of [
      [route, `https://home.example:8443/homes/team${route}`],
      ['https://home.example:8443/artifacts/cli.tar.gz', 'https://home.example:8443/artifacts/cli.tar.gz'],
    ]) {
      const guestCli = GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'stable', payloads: [
        { target, sha256: 'a'.repeat(64), url },
      ] });
      expect(selectManagedGuestCliPayload({ guestCli, homeUrl, target }).url).toBe(expected);
    }
  });
  it.each([{ matching: false, transport: 'native', noDownloader: true }, { matching: true, transport: 'native', noDownloader: true },
    { matching: true, transport: 'native', noDownloader: false },
    { matching: false, transport: 'ssh', noDownloader: false }, { matching: true, transport: 'ssh', noDownloader: false },
    { matching: true, transport: 'ssh', noDownloader: false, readHome: true },
    { matching: true, transport: 'slow-open-ssh', noDownloader: false }])(
    'uses the Home archive pin before extraction or execution ($transport matching=$matching noDownloader=$noDownloader readHome=$readHome)', async ({ matching, transport, noDownloader, readHome }) => {
    if (process.platform === 'win32') return; // Guest download/extraction is a POSIX remote boundary.
    const root = await mkdtemp(join(tmpdir(), 'happier-home-guest-export-'));
    const fixture = await createCliPayloadFixture();
    const home = join(root, 'home');
    const archivePath = join(root, 'payload.tar.gz');
    const requested: string[] = [];
    let archive = new Uint8Array();
    let advertisedGuestCli: GuestCliIdentityV1;
    const server = createServer((request, response) => {
      requested.push(request.url ?? '');
      if (request.url === '/v1/features') {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ capabilities: { guestCli: advertisedGuestCli } }));
      } else if (request.url === '/v1/runtime/guest-cli/payloads/linux/x64') response.end(archive);
      else response.writeHead(404).end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      await mkdir(home);
      const libatomic = join(root, 'libatomic.so.1');
      if (transport === 'native' && noDownloader) {
        const executable = join(fixture.payloadRoot, 'happier');
        const payload = await readFile(executable, 'utf8');
        await writeFile(executable, [
          '#!/bin/sh',
          `test -f ${safeBashSingleQuote(libatomic)} || { echo "error while loading shared libraries: libatomic.so.1" >&2; exit 127; }`,
          payload,
        ].join('\n'));
      }
      await writeFile(join(fixture.payloadRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', version: '0.3.0' }), { mode: 0o444 });
      await chmod(fixture.payloadRoot, 0o555);
      await exec('tar', ['-czf', archivePath, '-C', dirname(fixture.payloadRoot), basename(fixture.payloadRoot)]);
      await chmod(fixture.payloadRoot, 0o755);
      const tools = join(root, 'tools');
      const extraction = join(root, 'extracted');
      const actualTar = (await exec('/bin/sh', ['-c', 'command -v tar'])).stdout.trim();
      await mkdir(tools);
      if (noDownloader) {
        // The loaded ubuntu:24.04 guest has ordinary shell/archive tools but no
        // HTTP client. Keep the real shell, verification and payload installer.
        for (const name of await readdir('/usr/bin')) {
          if (!['curl', 'wget', 'tar', 'id', 'ldconfig', 'apt-get'].includes(name)) await symlink(join('/usr/bin', name), join(tools, name));
        }
        await writeFile(join(tools, 'id'), '#!/bin/sh\nprintf "0\\n"\n', { mode: 0o755 });
        await writeFile(join(tools, 'ldconfig'), [
          '#!/bin/sh',
          `test -f ${safeBashSingleQuote(libatomic)} && printf "libatomic.so.1\\n"`,
        ].join('\n'), { mode: 0o755 });
        await writeFile(join(tools, 'apt-get'), [
          '#!/bin/sh',
          'case "$1" in',
          '  update) exit 0 ;;',
          `  install) test "$*" = "install -y --no-install-recommends libatomic1" && touch ${safeBashSingleQuote(libatomic)} ;;`,
          '  *) exit 1 ;;',
          'esac',
        ].join('\n'), { mode: 0o755 });
      }
      await writeFile(join(tools, 'tar'), [
        '#!/bin/sh',
        `printf '%s' "$4" > ${safeBashSingleQuote(extraction)}`,
        'test "$(find "$(dirname "$4")" -maxdepth 0 -perm 0700 -print)" || exit 42',
        `exec ${safeBashSingleQuote(actualTar)} "$@"`,
      ].join('\n'), { mode: 0o755 });
      const boots = join(root, 'boots');
      const installBoots = async () => (await readFile(boots, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
      archive = new Uint8Array(await readFile(archivePath));
      const sha256 = createHash('sha256').update(archive).digest('hex');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP listener');
      const homeUrl = `http://127.0.0.1:${address.port}`;
      // The Home descriptor is this supplier's network boundary; server minting is covered by the composed Add Machine test.
      const guestCli = GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'publicdev', payloads: [
        { target: { os: 'linux', arch: 'arm64' }, sha256: 'b'.repeat(64), url: '/v1/runtime/guest-cli/payloads/linux/arm64' },
        { target: { os: 'linux', arch: 'x64' }, sha256, url: '/v1/runtime/guest-cli/payloads/linux/x64' },
      ] });
      advertisedGuestCli = guestCli;
      if (readHome) vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
      // The admitted producer descriptor remains fixed while download bytes change.
      if (!matching) archive = new Uint8Array([...archive, 0]);
      let phase: string | undefined;
      let phaseAtPromotion: string | undefined;
      const sshPhases: string[] = [];
      const branches: string[] = [];
      let nativeInstallCommands = 0;
      const runRemoteText = async (command: string) => {
          if (transport === 'native') nativeInstallCommands++;
          // A controller-only origin must never become a guest HTTP request.
          expect(command).not.toContain(homeUrl);
          try { return { status: 0, ...await exec('/bin/sh', ['-c', command], { env: { ...process.env, HOME: home, HAPPIER_TEST_PAYLOAD_INSTALL_BOOTS: boots, PATH: noDownloader ? tools : `${tools}:${process.env.PATH}` } }) }; }
          catch (error) {
            if (!(error instanceof Error) || !('stdout' in error) || !('stderr' in error)) throw error;
            return { status: 1, stdout: String(error.stdout), stderr: String(error.stderr) };
          }
        };
      const install = transport === 'native' ? installManagedGuestCliViaRemoteDownload({ homeUrl, channel: 'stable', os: 'linux', arch: 'x64', guestCli,
        fetchImpl: async (url, options) => {
          expect(String(url)).toBe(`${homeUrl}/v1/runtime/guest-cli/payloads/linux/x64`);
          return await fetch(url, options);
        },
        transferArchive: async ({ path, chunks }: { path: string; chunks: AsyncIterable<Uint8Array> }) => {
          await deliverManagedNativeArchive({ chunks, guestPath: path, resource: { container: 'minimal-ubuntu' } }, {
            exec: request => runRemoteText(request.command),
            putFile: async request => { await writeFile(request.path, request.bytes); },
          });
        },
        runRemoteText,
        onPromotionBranch: ({ promotionBranch }) => branches.push(promotionBranch),
      }) : transport === 'slow-open-ssh' ? (() => {
        const operation = new AbortController();
        vi.mocked(transferOpenSshFile).mockImplementationOnce(async ({ localPath, remotePath }) => {
          await cp(localPath, join(remotePath, basename(localPath)), { recursive: true });
        });
        return createOpenSshRemoteCliTransport({
          ssh: { target: 'fixture@example.test', auth: 'agent' },
          auth: { mode: 'agent' }, knownHostsMode: 'system', channel: 'stable', signal: operation.signal,
          emit: event => { if (event.stepId) sshPhases.push(event.stepId); },
          exec: request => {
            if (request.command.includes('tar -xf') && request.timeoutMs !== null) {
              throw new Error('The OpenSSH default cutoff expired while the guest was still installing.');
            }
            return runRemoteText(request.command);
          },
        }).install({ requireHomePayload: true, homeUrl, guestCli });
      })() : installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', homeUrl, channel: 'stable',
        ...(readHome ? { requireHomePayload: true } : { guestCli }),
        onPhase: value => { phase = value; },
        onPromotionBranch: ({ promotionBranch }) => branches.push(promotionBranch) }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: request => {
          if (request.remoteCommand.includes('tar -xf')) phaseAtPromotion = phase;
          return runRemoteText(request.remoteCommand);
        },
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
          await cp(localPath, join(remotePath, basename(localPath)), { recursive: true });
        },
      });
      if (matching) {
        await install;
        expect(await readFile(join(home, '.happier/cli/current.version'), 'utf8')).toBe(`local-${sha256}\n`);
        await exec(join(home, '.happier/cli/current/happier'), []);
        const installRoot = join(home, '.happier/cli');
        expect.soft(await installBoots()).toEqual([]);
        expect(await readFile(extraction, 'utf8')).toMatch(`${installRoot}/bootstrap-extract.`);
        if (transport === 'native' && noDownloader) await expect(access(libatomic)).resolves.toBeUndefined();
        if (transport !== 'slow-open-ssh') expect(branches).toEqual(['shell']);
        expect(await readlink(join(installRoot, 'current'))).toBe(`versions/local-${sha256}`);
        expect(await readlink(join(home, '.happier/bin/happier'))).toBe('../cli/current/happier');
        expect(await readFile(join(installRoot, 'current/public-release-ring.id'), 'utf8')).toBe('stable\n');
        expect(await readFile(join(home, '.happier/default-cli-release-channel.json'), 'utf8')).toBe('{"releaseChannel":"stable"}\n');
        expect((await stat(join(installRoot, 'current/package.json'))).mode & 0o777).toBe(0o644);
        expect((await stat(join(installRoot, 'current'))).mode & 0o777).toBe(0o755);
        expect((await readdir(installRoot)).sort()).toEqual(['current', 'current.version', 'versions']);
        if (transport === 'native') {
          // Two text calls for delivery (staging dir + direct chmod/mv) and one for promotion (versionsDirKnownAbsent skips no-op pre/post retention).
          expect(nativeInstallCommands).toBe(3);
        }
      } else {
        await expect(install).rejects.toMatchObject({ code: 'remote_command_failed' });
        expect(branches).toEqual([]);
        await expect(access(join(home, '.happier/cli/current/happier'))).rejects.toThrow();
        await expect(access(extraction)).rejects.toThrow();
        if (transport === 'native' && noDownloader) await expect(access(libatomic)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      if (transport === 'native') {
        expect((await readdir(join(home, '.happier'))).filter(name => name.startsWith('bootstrap-'))).toEqual([]);
      }
      if (transport === 'ssh') expect(phaseAtPromotion).toBe('promote');
      if (transport === 'slow-open-ssh') expect(sshPhases).toEqual([
        'ssh.payload.prepare', 'ssh.transport.ready', 'ssh.payload.transfer', 'ssh.payload.promote', 'ssh.payload.installed',
      ]);
      expect(requested).toEqual([
        ...(readHome ? ['/v1/features'] : []),
        '/v1/runtime/guest-cli/payloads/linux/x64',
      ]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await fixture.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });
  it.each([
    { outcome: 'warm', curlStatus: 0 },
    { outcome: 'DNS fallback', curlStatus: 6 },
    { outcome: 'TLS connection fallback', curlStatus: 35 },
    { outcome: 'missing curl fallback', curlStatus: 127 },
    { outcome: 'exclusive stage refused', curlStatus: 0 },
    { outcome: 'TLS refusal', curlStatus: 60 },
    { outcome: 'digest refusal', curlStatus: 0 },
    { outcome: 'cancelled without an exec reply', curlStatus: 0 },
  ])('stages and downloads the pinned archive in one native command ($outcome)', async ({ outcome, curlStatus }) => {
    if (process.platform === 'win32') return;
    const root = await mkdtemp(join(tmpdir(), 'happier-guest-direct-'));
    const fixture = await createCliPayloadFixture();
    try {
      const tools = join(root, 'tools');
      const home = join(root, 'guest home');
      const archive = join(root, 'source.tar.gz');
      const requests = join(root, 'curl-requests');
      await mkdir(tools);
      await mkdir(home);
      await writeFile(join(fixture.payloadRoot, 'package.json'), '{"name":"@happier-dev/cli","version":"0.3.0"}');
      await exec('tar', ['-czf', archive, '-C', dirname(fixture.payloadRoot), basename(fixture.payloadRoot)]);
      const bytes = await readFile(archive);
      const digest = createHash('sha256').update(bytes).digest('hex');
      const url = 'https://home.example.test/payload.tar.gz';
      await writeFile(join(tools, 'curl'), [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> ${safeBashSingleQuote(requests)}`,
        ...(curlStatus ? [`exit ${curlStatus}`] : [`cat ${safeBashSingleQuote(archive)}`]),
        ...(outcome === 'digest refusal' ? ['printf corrupted'] : []),
      ].join('\n'), { mode: 0o755 });
      if (outcome === 'exclusive stage refused') {
        const mkdirPath = (await exec('/bin/sh', ['-c', 'command -v mkdir'])).stdout.trim();
        await writeFile(join(tools, 'mkdir'), [
          '#!/bin/sh',
          'case "$1" in',
          `*/bootstrap-upload.*) ${safeBashSingleQuote(mkdirPath)} "$1" && printf incumbent > "$1/owned-by-other"; exit 1 ;;`,
          'esac',
          `exec ${safeBashSingleQuote(mkdirPath)} "$@"`,
        ].join('\n'), { mode: 0o755 });
      }
      const cancellation = new AbortController();
      const commands: string[] = [];
      const runShell = async (command: string) => {
        try {
          return { status: 0, ...await exec('/bin/sh', ['-c', command], {
            env: { ...process.env, HOME: home, PATH: `${tools}:${process.env.PATH}` },
          }) };
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'number'
            || !('stdout' in error) || !('stderr' in error)) throw error;
          return { status: error.code, stdout: String(error.stdout), stderr: String(error.stderr) };
        }
      };
      const fetchArchive = vi.fn(async () => new Response(new Uint8Array(bytes)));
      const transferArchive = vi.fn(async ({ path, chunks }: { path: string; chunks: AsyncIterable<Uint8Array> }) => {
        const buffers = [];
        for await (const chunk of chunks) buffers.push(chunk);
        await writeFile(path, Buffer.concat(buffers));
      });
      const uploadRoot = join(home, '.happier');
      const uploadStages = async () => (await readdir(uploadRoot)).filter(name => name.startsWith('bootstrap-upload.'));
      const runRemoteText = async (command: string) => {
        commands.push(command);
        const result = await runShell(command);
        if (command.includes('curl -q') && outcome === 'cancelled without an exec reply') {
          const stages = await uploadStages();
          expect(stages).toHaveLength(1);
          expect((await stat(join(uploadRoot, stages[0]!))).mode & 0o777).toBe(0o700);
          cancellation.abort();
          cancellation.signal.throwIfAborted();
        }
        return result;
      };
      const install = () => installManagedGuestCliViaRemoteDownload({
        homeUrl: 'https://home.example.test', channel: 'stable', os: 'linux', arch: 'x64',
        signal: cancellation.signal, preferGuestHomeArchiveDownload: true,
        guestCli: GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'stable', payloads: [
          { target: { os: 'linux', arch: 'x64' }, sha256: digest, url },
        ] }),
        runRemoteText, cleanupRemoteText: runShell, fetchImpl: fetchArchive, transferArchive,
      });
      if (outcome === 'warm') {
        await install();
        commands.length = 0;
        await writeFile(requests, '');
      }
      if (outcome === 'cancelled without an exec reply') {
        await expect(install()).rejects.toMatchObject({ name: 'AbortError' });
        expect(commands).toHaveLength(1);
      } else if (outcome === 'exclusive stage refused') {
        await expect(install()).rejects.toMatchObject({ code: 'remote_command_failed' });
        const stages = await uploadStages();
        expect(stages).toHaveLength(1);
        await expect(readFile(join(uploadRoot, stages[0]!, 'owned-by-other'), 'utf8')).resolves.toBe('incumbent');
        await expect(access(requests)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(fetchArchive).not.toHaveBeenCalled();
        expect(transferArchive).not.toHaveBeenCalled();
        return;
      } else if (outcome === 'TLS refusal') {
        await expect(install()).rejects.toMatchObject({ code: 'guest_payload_missing' });
      } else if (outcome === 'digest refusal') {
        await expect(install()).rejects.toMatchObject({ code: 'remote_command_failed' });
        await expect(access(join(uploadRoot, 'cli/current'))).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        await expect(install()).resolves.toMatchObject({ versionId: `local-${digest}` });
        // Cold installs skip pre/post retention (2 commands); warm installs with 1 retained version skip post-prune (3 commands).
        expect(commands).toHaveLength(outcome === 'warm' ? 3 : 2);
      }
      const fallbackDownloads = outcome.endsWith('fallback') ? 1 : 0;
      expect(fetchArchive).toHaveBeenCalledTimes(fallbackDownloads);
      expect(transferArchive).toHaveBeenCalledTimes(fallbackDownloads);
      const guestRequests = (await readFile(requests, 'utf8')).trim().split('\n');
      expect(guestRequests).toHaveLength(1);
      expect(guestRequests[0]).toContain(`--proto =https -- ${url}`);
      expect(await uploadStages()).toEqual([]);
    } finally {
      await fixture.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('sends compressed bytes once per verified digest and discards a corrupt guest cache hit before extraction', async () => {
    if (process.platform === 'win32') return;
    const root = await mkdtemp(join(tmpdir(), 'happier-home-archive-cache-'));
    const fixture = await createCliPayloadFixture();
    try {
      const archivePath = join(root, 'source.tar.gz');
      const boots = join(root, 'installer-boots');
      await writeFile(join(fixture.payloadRoot, 'package.json'), '{"name":"@happier-dev/cli","version":"0.3.0"}');
      await exec('tar', ['-czf', archivePath, '-C', dirname(fixture.payloadRoot), basename(fixture.payloadRoot)]);
      const archive = await readFile(archivePath);
      const digest = createHash('sha256').update(archive).digest('hex');
      let fetches = 0;
      let transferredBytes = 0;
      const branches: string[] = [];
      const runRemoteText = async (command: string) => {
        try {
          return { status: 0, ...await exec('/bin/sh', ['-c', command], {
            env: { ...process.env, HOME: root, HAPPIER_TEST_PAYLOAD_INSTALL_BOOTS: boots },
          }) };
        } catch (error) {
          if (!(error instanceof Error) || !('stdout' in error) || !('stderr' in error)) throw error;
          return { status: 1, stdout: String(error.stdout), stderr: String(error.stderr) };
        }
      };
      const install = () => {
        const input = {
          homeUrl: 'https://home.example.test', channel: 'stable', os: 'linux', arch: 'x64', runRemoteText, cacheHomeArchive: true,
          onPromotionBranch: ({ promotionBranch }: { promotionBranch: string }) => branches.push(promotionBranch),
          guestCli: GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'stable', payloads: [
            { target: { os: 'linux', arch: 'x64' }, sha256: digest, url: '/archive' },
          ] }),
          fetchImpl: async () => { fetches++; return new Response(new Uint8Array(archive)); },
          transferArchive: async ({ path, chunks }: Readonly<{ path: string; chunks: AsyncIterable<Uint8Array> }>) => {
            const bytes: Uint8Array[] = [];
            for await (const chunk of chunks) { transferredBytes += chunk.byteLength; bytes.push(chunk); }
            await writeFile(path, Buffer.concat(bytes));
          },
        } as const;
        return installManagedGuestCliViaRemoteDownload(input);
      };
      await install();
      await expect(readFile(boots, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(branches).toEqual(['shell']);
      await install();
      expect({ fetches, transferredBytes }).toEqual({ fetches: 1, transferredBytes: archive.byteLength });
      const cachePath = join(root, '.happier/cli/bootstrap-archive-cache/current');
      await writeFile(cachePath, 'corrupt');
      await install();
      expect({ fetches, transferredBytes }).toEqual({ fetches: 2, transferredBytes: archive.byteLength * 2 });
      expect(branches).toEqual(['shell', 'embedded', 'embedded']);
      expect(await readFile(boots, 'utf8')).toBe('self __install-payload\n'.repeat(2));
      expect(await readFile(cachePath)).toEqual(archive);
      await expect(readFile(join(root, '.happier/cli/current.version'), 'utf8')).resolves.toBe(`local-${digest}\n`);
    } finally {
      await fixture.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const homeFetch = (source: 'home-payload' | 'public-release', releases: readonly string[] = [], channel = 'stable') => {
    const urls: string[] = [];
    const boundary: typeof fetch = async input => {
      const url = String(input); urls.push(url);
      return Response.json(url.endsWith('/v1/features')
        ? { capabilities: { guestCli: { source, line: '0.3', channel } } }
        : releases.map(version => ({ tag_name: `cli-v${version}`, draft: false, prerelease: false, assets: [] })));
    };
    return { boundary, urls };
  };
  it.each(['home-payload', 'public-release'] as const)('uses the Home line and ring for an official controller with %s', async source => {
    vi.stubGlobal('__HAPPIER_CONTROLLER_BUILD_ORIGIN__', 'official');
    const http = homeFetch(source, ['0.3.8', '0.3.4-preview.1', '0.4.0-preview.1'], 'preview');
    await expect(resolveManagedGuestCliSource({
      homeUrl: 'https://home.example', channel: 'stable', binaryPath: '/missing/happier', fetchImpl: http.boundary,
      runRemoteText: async () => ({ status: 0, stdout: 'managed_guest_cli_absent', stderr: '' }),
    })).resolves.toEqual({ kind: 'public-release', versionId: '0.3.4-preview.1' });
    await expect(resolveManagedGuestCliBuildIdentity({
      homeUrl: 'https://home.example', target: { os: 'linux', arch: 'x64' }, fetchImpl: http.boundary,
    })).resolves.toMatchObject({ identity: 'public-release:0.3.4-preview.1' });
  });
  it.skipIf(process.platform === 'win32').each([
    { profile: 'alpha', folder: '.happier-alpha/cli-alpha', versions: ['0.2.9-alpha.1', '0.3.8-alpha.1', '0.3.9-alpha.1', '0.3.20-dev.1', '0.4.0-alpha.1'], version: '0.3.9-alpha.1' },
    { profile: 'alpha', folder: '.happier-alpha/cli-alpha', versions: ['0.3.9-alpha.1', '0.4.0-alpha.1'], version: '0.3.9-alpha.1', publicHome: true },
    { profile: 'alpha', folder: '.happier-alpha/cli-alpha', versions: [], version: '0.3.9-alpha.1', olderHome: 'absent' },
    { profile: 'alpha', folder: '.happier-alpha/cli-alpha', versions: [], version: '0.3.9-alpha.1', olderHome: 'unreadable' },
    { profile: 'stable', folder: '.happier/cli', versions: ['0.2.99', '0.3.8', '0.3.9', '0.3.20-preview.1', '0.4.0'], version: '0.3.9' },
    { profile: 'publicdev', folder: '.happier/cli-dev', versions: ['0.3.8', '0.3.9'], version: '0.3.9', managed: true },
  ] as const)('installs an official SSH release in its existing $profile profile (olderHome=$olderHome, publicHome=$publicHome, managed=$managed)', async row => {
    const { profile, folder, version, versions } = row;
    const managed = 'managed' in row;
    const olderHome = 'olderHome' in row ? row.olderHome : undefined;
    vi.stubGlobal('__HAPPIER_CONTROLLER_BUILD_ORIGIN__', 'official');
    const homeUrl = 'https://home.example';
    const fixture = await createCliPayloadFixture();
    const home = await mkdtemp(join(tmpdir(), 'happier-signed-guest-profile-'));
    const placement = resolveManagedGuestCliHomePlacement({ homeUrl, channel: profile, managedEnrollment: managed });
    let published: readonly string[] = managed ? versions.slice(0, 1) : versions;
    const mirror = createServer((_request, response) => {
      response.end(JSON.stringify(published.map(v => ({ tag_name: `cli-v${v}`, draft: false }))));
    });
    try {
      await new Promise<void>(resolve => mirror.listen(0, '127.0.0.1', resolve));
      const address = mirror.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP listener');
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', `http://127.0.0.1:${address.port}`);
      const fixtureBinary = join(fixture.payloadRoot, 'happier');
      const original = await readFile(fixtureBinary, 'utf8');
      const install = () => installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', channel: profile, ...placement }, {
        homeFetchImpl: olderHome === 'absent' ? async () => Response.json({ capabilities: {} })
          : olderHome === 'unreadable' ? async () => new Response(null, { status: 503 }) : homeFetch('publicHome' in row ? 'public-release' : 'home-payload', [], 'publicdev').boundary,
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          try {
            return { status: 0, ...await exec('/bin/sh', ['-c', remoteCommand], { env: { ...process.env, HOME: home } }) };
          } catch (error) {
            if (!(error instanceof Error) || !('stdout' in error) || !('stderr' in error)) throw error;
            return { status: 1, stdout: String(error.stdout), stderr: String(error.stderr) };
          }
        },
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
          await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true });
        },
        // Stand in for the signed release download. Exercise real guest placement and promotion.
        preparePayload: async ({ channel, versionId }) => {
          if (olderHome) {
            expect(channel).toBe('alpha');
            expect(versionId).toBeUndefined(); // Existing signed rolling alpha lookup.
          } else if (!('publicHome' in row)) {
            expect(versionId).toBeDefined();
          }
          const acquired = versionId ?? ('publicHome' in row ? '0.4.0-alpha.1' : version);
          await writeFile(fixtureBinary, original.replace('#!/bin/sh\n', `#!/bin/sh\nif [ "${'$'}{1:-}" = --version ]; then echo ${acquired}; exit 0; fi\n`));
          return { componentId: 'happier-cli', channel, versionId: acquired, payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} };
        },
      });
      if (managed) {
        await expect(install()).resolves.toMatchObject({ versionId: versions[0], binaryPath: `$HOME/${folder}/current/happier` });
        published = versions;
      }
      await expect(install()).resolves.toMatchObject({ versionId: version, binaryPath: `$HOME/${folder}/current/happier` });
      const installed = await exec(join(home, folder, 'current/happier'), ['--version']);
      expect(installed.stdout.trim()).toBe(version);
      expect(await readFile(join(home, folder, 'current.version'), 'utf8')).toBe(`${version}\n`);
    } finally {
      mirror.closeAllConnections();
      await new Promise<void>(resolve => mirror.close(() => resolve()));
      await exec('chmod', ['-R', 'u+w', home]);
      await fixture.cleanup();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.each([
    { channel: 'preview', versions: ['0.3.30', '0.3.9-preview.1'], version: '0.3.9-preview.1' },
    { channel: 'stable', versions: ['0.3.9-preview.1', '0.3.30-alpha.1'], version: '0.3.9-preview.1' },
    { channel: 'stable', versions: ['0.3.30', '0.3.9-dev.1'], version: '0.3.9-dev.1' },
    { channel: 'stable', versions: ['0.3.30', '0.3.9-alpha.1'], version: '0.3.30', homeChannel: 'alpha' },
    { channel: 'stable', versions: ['0.3.9', '0.3.10-preview.1'], version: '0.3.10-preview.1', installed: '0.3.10-preview.1' },
    { channel: 'stable', versions: ['0.3.8-dev.1', '0.3.9'], version: '0.3.9', installed: '0.3.9' },
  ] as const)('orders eligible official release fallbacks for $channel: $versions', async row => {
    vi.stubGlobal('__HAPPIER_CONTROLLER_BUILD_ORIGIN__', 'official');
    const http = homeFetch('public-release', row.versions, 'homeChannel' in row ? row.homeChannel : 'publicdev');
    await expect(resolveManagedGuestCliSource({
      homeUrl: 'https://home.example', channel: row.channel, binaryPath: '/missing/happier', fetchImpl: http.boundary,
      runRemoteText: async () => ({ status: 0, stdout: ('installed' in row && row.installed) || 'managed_guest_cli_absent', stderr: '' }),
    })).resolves.toEqual({ kind: 'public-release', versionId: row.version });
  });

  it('honors readable Home identity for standalone official alpha and leaves it optional for older Homes', async () => {
    const homeUrl = 'https://home.example';
    expect(resolveManagedGuestCliHomePlacement({ homeUrl, channel: 'alpha' })).toEqual({});
    vi.stubGlobal('__HAPPIER_CONTROLLER_BUILD_ORIGIN__', 'official');
    const placement = resolveManagedGuestCliHomePlacement({ homeUrl, channel: 'alpha' });
    expect(placement).toEqual({ homeUrl, requireHomePayload: false });
    await expect(readManagedGuestCliInstallIdentity({
      ...placement, homeUrl, homeFetchImpl: homeFetch('public-release').boundary,
    })).resolves.toEqual({ source: 'public-release', line: '0.3', channel: 'stable' });
    await expect(readManagedGuestCliInstallIdentity({
      ...placement, homeUrl, homeFetchImpl: async () => { throw new TypeError('fetch failed'); },
    })).resolves.toBeUndefined();
    await expect(readManagedGuestCliInstallIdentity({
      ...placement, homeUrl, homeFetchImpl: homeFetch('home-payload', [], 'preview').boundary,
    })).resolves.toEqual({ source: 'home-payload', line: '0.3', channel: 'preview' });
  });
  it('still refuses an official downgrade when nothing as new is published', async () => {
    vi.stubGlobal('__HAPPIER_CONTROLLER_BUILD_ORIGIN__', 'official');
    await expect(resolveManagedGuestCliSource({
      homeUrl: 'https://home.example', channel: 'stable', binaryPath: '/guest/happier',
      fetchImpl: homeFetch('home-payload', ['0.3.8', '0.3.9'], 'publicdev').boundary,
      runRemoteText: async () => ({ status: 0, stdout: '0.3.10-preview.1', stderr: '' }),
    })).rejects.toMatchObject({ code: 'managed_guest_cli_release_downgrade' });
  });
  it('gives an official controller an actionable refusal when the source Home has no compatible release', async () => {
    vi.stubGlobal('__HAPPIER_CONTROLLER_BUILD_ORIGIN__', 'official');
    const guestCli = GuestCliIdentityV1Schema.parse({
      source: 'home-payload', line: '0.3', channel: 'stable', payloads: [{
        target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: '/v1/runtime/guest-cli/payloads/linux/x64',
      }],
    });
    const http = homeFetch('home-payload', ['0.2.99', '0.3.4-alpha.1', '0.4.1']);
    const transferArchive = vi.fn();
    await expect(installManagedGuestCliViaRemoteDownload({
      homeUrl: 'https://home.example', channel: 'stable', os: 'linux', arch: 'x64',
      guestCli, fetchImpl: http.boundary, transferArchive,
      runRemoteText: async () => ({ status: 0, stdout: 'managed_guest_cli_absent', stderr: '' }),
    })).rejects.toMatchObject({
      code: 'managed_guest_cli_signed_release_missing',
      message: expect.stringMatching(/no signed Happier release.*0\.3.*update the Home or the App/i),
    });
    expect(transferArchive).not.toHaveBeenCalled();
    expect(http.urls).not.toContain('https://home.example/v1/runtime/guest-cli/payloads/linux/x64');
  });
  it('retains the actual development payload identity and projects only installation material', async () => {
    const prepare = (identity: string) => prepareManagedGuestCliBuildInput({ homeUrl: 'https://home.example',
      target: { os: 'linux', arch: 'x64' }, fetchImpl: homeFetch('home-payload').boundary,
      prepareLocalPayload: async () => ({ identity, target: { os: 'linux', arch: 'x64' }, versionId: '0.3.0',
        archive: { contentsBase64: 'cGF5bG9hZA==', sha256: '239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5' },
        ...{ accountToken: 'must-not-enter-image', homeUrl: 'https://private-home.example' } }),
    });
    const first = await prepare('a'.repeat(64));
    const next = await prepare('b'.repeat(64));
    expect(first.identity).not.toBe(next.identity);
    expect(first.files).toEqual([{ path: 'happier-cli-payload.tar.gz', contentsBase64: 'cGF5bG9hZA==' }]);
    expect(JSON.stringify(first)).not.toContain('must-not-enter-image');
    expect(JSON.stringify(first)).not.toContain('private-home');
    expect(JSON.stringify(first)).not.toContain('home.example');
  });
  it('uses the admitted Home HTTPS endpoint and target pin for cloud Prepare and its recovery identity', async () => {
    const homeUrl = 'http://127.0.0.1:4123';
    const publicUrl = 'https://guest-home.example:8443';
    const sha256 = 'a'.repeat(64);
    const path = '/v1/runtime/guest-cli/payloads/linux/x64';
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
      homeConnectionDescriptor: { v: 1, revision: 2, homeServerIdentityId: 'srv_home',
        canonicalServerUrl: 'https://signing-home.example', endpoints: [
          { kind: 'https', url: homeUrl }, { kind: 'https', url: publicUrl },
        ] },
      capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev', payloads: [
        { target: { os: 'linux', arch: 'arm64' }, sha256: 'b'.repeat(64), url: '/v1/runtime/guest-cli/payloads/linux/arm64' },
        { target: { os: 'linux', arch: 'x64' }, sha256, url: path },
      ] } },
    }));
    const readLocalPayload = vi.fn(async () => { throw new Error('Cloud Prepare must work without a controller archive'); });
    const input = { homeUrl, target: { os: 'linux', arch: 'x64' }, fetchImpl, guestDownload: { homeId: 'srv_home' } };
    const build = await prepareManagedGuestCliBuildInput({ ...input, remoteHomeDir: '/opt/happier', prepareLocalPayload: readLocalPayload });
    expect(build).toMatchObject({ identity: `home-payload:${sha256}`, versionId: `local-${sha256}`,
      binaryPath: '/opt/happier/cli-dev/current/happier', files: [] });
    expect(build.installScript).toContain(`${publicUrl}${path}`);
    expect(build.installScript).toContain(sha256);
    expect(build.installScript).not.toContain(homeUrl);
    await expect(resolveManagedGuestCliBuildIdentity({ ...input, readLocalPayloadMetadata: readLocalPayload }))
      .resolves.toEqual({ identity: build.identity, versionId: build.versionId, target: input.target });
    expect(readLocalPayload).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls.map(([url, options]) => [url, options?.credentials]))
      .toEqual([[`${homeUrl}/v1/features`, 'omit'], [`${homeUrl}/v1/features`, 'omit']]);
    await expect(prepareManagedGuestCliBuildInput({ ...input, guestDownload: { homeId: 'srv_other' } }))
      .rejects.toMatchObject({ code: 'guest_payload_missing' });
  });
  it.each([undefined, { os: 'windows', arch: 'x64' }])('requires an explicit supported image target before source lookup: %j', async target => {
    const http = homeFetch('public-release');
    await expect(prepareManagedGuestCliBuildInput({ homeUrl: 'https://home.example', target, fetchImpl: http.boundary }))
      .rejects.toMatchObject({ code: 'guest_architecture_unsupported' });
    await expect(resolveManagedGuestCliBuildIdentity({ homeUrl: 'https://home.example', target, fetchImpl: http.boundary }))
      .rejects.toMatchObject({ code: 'guest_architecture_unsupported' });
    expect(http.urls).toEqual([]);
  });
  it('refuses a Home payload for another image target', async () => {
    const local = { identity: 'a'.repeat(64), versionId: '0.3.0', target: { os: 'linux', arch: 'x64' } as const,
      archive: { contentsBase64: 'cGF5bG9hZA==', sha256: '239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5' } };
    await expect(prepareManagedGuestCliBuildInput({ homeUrl: 'https://home.example', target: { os: 'linux', arch: 'arm64' },
      fetchImpl: homeFetch('home-payload').boundary,
      prepareLocalPayload: async () => local,
    })).rejects.toMatchObject({ code: 'guest_payload_missing' });
    await expect(resolveManagedGuestCliBuildIdentity({ homeUrl: 'https://home.example', target: { os: 'linux', arch: 'arm64' },
      fetchImpl: homeFetch('home-payload').boundary, readLocalPayloadMetadata: async () => local,
    })).rejects.toMatchObject({ code: 'guest_payload_missing' });
  });
  it('selects the Home public channel and exact version, then refuses unsigned image input', async () => {
    const urls: string[] = [];
    const homeFetchImpl: typeof fetch = async input => {
      expect(String(input)).toBe('https://home.example/v1/features');
      return Response.json({ capabilities: { guestCli: { source: 'public-release', line: '0.3', channel: 'preview' } } });
    };
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input); urls.push(url);
      expect(new URL(url).origin).not.toBe('https://home.example');
      if (new URL(url).pathname.endsWith('/releases')) return Response.json(['0.3.9', '0.3.10-preview.1', '0.4.0-preview.1'].map(version => ({ tag_name: `cli-v${version}`, draft: false, prerelease: true })));
      if (url.includes('/releases/tags/')) return Response.json({ assets: [
        { name: 'checksums-happier-v0.3.10-preview.1.txt', browser_download_url: 'https://downloads.example/checksums.txt' },
        { name: 'checksums-happier-v0.3.10-preview.1.txt.minisig2', browser_download_url: 'https://downloads.example/checksums.txt.minisig2' },
        { name: 'happier-v0.3.10-preview.1-linux-x64.tar.gz', browser_download_url: 'https://downloads.example/cli.tar.gz' },
      ] });
      expect(init?.credentials).toBe('omit');
      return new Response(url.endsWith('.minisig2') ? 'invalid signature' : `${'a'.repeat(64)}  happier-v0.3.10-preview.1-linux-x64.tar.gz\n`);
    };
    await expect(resolveManagedGuestCliBuildIdentity({ homeUrl: 'https://home.example', target: { os: 'linux', arch: 'x64' }, homeFetchImpl, fetchImpl,
      readLocalPayloadMetadata: async () => { throw new Error('Public identity must not read controller payload files'); },
    })).resolves.toEqual({ identity: 'public-release:0.3.10-preview.1', versionId: '0.3.10-preview.1', target: { os: 'linux', arch: 'x64' } });
    await expect(prepareManagedGuestCliBuildInput({ homeUrl: 'https://home.example', target: { os: 'linux', arch: 'x64' }, homeFetchImpl, fetchImpl,
      prepareLocalPayload: async () => { throw new Error('Public release preparation must not read controller payload files'); },
    }))
      .rejects.toThrow(/signature verification failed/u);
    expect(urls).toContain('https://api.github.com/repos/happier-dev/happier/releases/tags/cli-v0.3.10-preview.1');
    expect(urls).not.toContain('https://downloads.example/cli.tar.gz');
  });
  it.each([404, 429, 503])('reports signed integrity HTTP %s as release unavailable before producing image input', async status => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = async input => {
      const url = String(input); requested.push(url);
      if (url.endsWith('/v1/features')) return Response.json({ capabilities: { guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } } });
      if (new URL(url).pathname.endsWith('/releases')) return Response.json([{ tag_name: 'cli-v0.3.10', draft: false, prerelease: false }]);
      if (url.includes('/releases/tags/')) return Response.json({ assets: [
        { name: 'checksums-happier-v0.3.10.txt', browser_download_url: 'https://downloads.example/checksums.txt' },
        { name: 'checksums-happier-v0.3.10.txt.minisig2', browser_download_url: 'https://downloads.example/checksums.txt.minisig2' },
        { name: 'happier-v0.3.10-linux-x64.tar.gz', browser_download_url: 'https://downloads.example/cli.tar.gz' },
      ] });
      return new Response('upstream content must stay private', { status });
    };
    await expect(prepareManagedGuestCliBuildInput({ homeUrl: 'https://home.example', target: { os: 'linux', arch: 'x64' }, fetchImpl }))
      .rejects.toMatchObject({ code: 'managed_guest_cli_release_unavailable', message: expect.stringContaining(`HTTP ${status}`) });
    expect(requested).not.toContain('https://downloads.example/cli.tar.gz');
  });
  it('requires the dev payload before guest mutation or public release lookup', async () => {
    const http = homeFetch('home-payload'); let guestCommands = 0;
    await expect(resolveManagedGuestCliSource({ homeUrl: 'https://home.example', binaryPath: '$HOME/.happier/cli/current/happier', fetchImpl: http.boundary,
      runRemoteText: async () => { guestCommands++; return { status: 0, stdout: '', stderr: '' }; },
    })).rejects.toMatchObject({ code: 'guest_payload_missing' });
    expect(guestCommands).toBe(0);
    expect(http.urls).toEqual(['https://home.example/v1/features']);
  });
  it('selects the newest same-line public version for a fresh release Home', async () => {
    const http = homeFetch('public-release', ['0.2.99', '0.3.2', '0.4.0', '0.3.10']);
    const source = await resolveManagedGuestCliSource({ homeUrl: 'https://home.example', binaryPath: '/nonexistent/happier', fetchImpl: http.boundary,
      runRemoteText: async command => { const result = await exec('/bin/sh', ['-c', command]); return { status: 0, ...result }; },
    });
    expect(source).toEqual({ kind: 'public-release', versionId: '0.3.10' });
  });
  it.each([
    ['stable', 'preview', '0.3.10'],
    ['preview', 'stable', '0.3.20-preview.1'],
    ['publicdev', 'stable', '0.3.30-dev.1'],
  ])('uses Home channel %s instead of controller channel %s', async (homeChannel, channel, versionId) => {
    const http = homeFetch('public-release', ['0.3.10', '0.3.20-preview.1', '0.3.30-dev.1'], homeChannel);
    await expect(resolveManagedGuestCliSource({ homeUrl: 'https://home.example', channel,
      binaryPath: '/missing/happier', fetchImpl: http.boundary,
      runRemoteText: async () => ({ status: 0, stdout: 'managed_guest_cli_absent', stderr: '' }),
    })).resolves.toEqual({ kind: 'public-release', versionId });
    await expect(resolveManagedGuestCliBuildIdentity({ homeUrl: 'https://home.example', target: { os: 'linux', arch: 'x64' }, fetchImpl: http.boundary }))
      .resolves.toEqual({ identity: `public-release:${versionId}`, versionId, target: { os: 'linux', arch: 'x64' } });
  });
  it.each(['home-payload', 'public-release'] as const)('keeps the admitted %s source when the live Home changes', async source => {
    const urls: string[] = [];
    const guestCli = GuestCliIdentityV1Schema.parse({ source, line: '0.3', channel: 'stable' });
    const request = { homeUrl: 'https://home.example', guestCli, localPayloadAvailable: true, localPayloadVersion: '0.3.0',
      binaryPath: '/missing/happier', runRemoteText: async () => ({ status: 0, stdout: 'managed_guest_cli_absent', stderr: '' }),
      fetchImpl: (async input => {
        const url = String(input); urls.push(url);
        if (url.endsWith('/v1/features')) return Response.json({ capabilities: { guestCli: {
          source: source === 'home-payload' ? 'public-release' : 'home-payload', line: '0.4', channel: 'stable',
        } } });
        return Response.json(['0.3.9', '0.4.0'].map(version => ({ tag_name: `cli-v${version}`, draft: false, prerelease: false })));
      }) satisfies typeof fetch,
    };
    expect(await resolveManagedGuestCliSource(request)).toEqual(source === 'home-payload'
      ? { kind: 'home-payload' } : { kind: 'public-release', versionId: '0.3.9' });
    expect(urls.some(url => url.endsWith('/v1/features'))).toBe(false);
  });

  it('refuses an identity without a channel before guest commands or public lookup', async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async input => {
      urls.push(String(input));
      return Response.json({ capabilities: { guestCli: { source: 'public-release', line: '0.3' } } });
    };
    let guestCommands = 0;
    await expect(resolveManagedGuestCliSource({ homeUrl: 'https://home.example', binaryPath: '/missing/happier', fetchImpl,
      runRemoteText: async () => { guestCommands++; return { status: 0, stdout: 'managed_guest_cli_absent', stderr: '' }; },
    })).rejects.toMatchObject({ code: 'guest_cli_identity_unavailable' });
    expect(guestCommands).toBe(0);
    expect(urls).toEqual(['https://home.example/v1/features']);
  });
  it.skipIf(process.platform === 'win32').each([
    ['0.3.8-alpha.1', undefined],
    ['0.3.8-dev.1', 'managed_guest_cli_release_line_mismatch'],
    ['0.2.9-alpha.1', 'managed_guest_cli_release_line_mismatch'],
  ])('admits only a local alpha payload of the Home line (%s)', async (localPayloadVersion, code) => {
    const root = await mkdtemp(join(tmpdir(), 'managed-guest-alpha-payload-'));
    try {
      const binaryPath = join(root, 'happier');
      const select = () => resolveManagedGuestCliSource({
        homeUrl: 'https://home.example', channel: 'alpha', binaryPath,
        fetchImpl: homeFetch('home-payload', [], 'alpha').boundary,
        localPayloadAvailable: true, localPayloadVersion,
        runRemoteText: async command => { const result = await exec('/bin/sh', ['-c', command]); return { status: 0, ...result }; },
      });
      if (code) {
        await expect(select()).rejects.toMatchObject({ code });
        return;
      }
      await expect(select()).resolves.toEqual({ kind: 'home-payload' });
      await writeFile(binaryPath, `#!/bin/sh\nprintf '%s\n' '${localPayloadVersion}'`, { mode: 0o755 });
      await expect(select()).resolves.toEqual({ kind: 'home-payload' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('refuses a lower local payload than the installed CLI through the real version command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'managed-guest-version-'));
    try {
      const binaryPath = join(root, 'happier');
      await writeFile(binaryPath, '#!/bin/sh\nprintf "0.3.5\\n"\n'); await chmod(binaryPath, 0o755);
      await expect(resolveManagedGuestCliSource({ homeUrl: 'https://home.example', binaryPath, fetchImpl: homeFetch('home-payload').boundary,
        localPayloadAvailable: true, localPayloadVersion: '0.3.4',
        runRemoteText: async command => { const result = await exec('/bin/sh', ['-c', command]); return { status: 0, ...result }; },
      })).rejects.toSatisfy(error => error instanceof SystemTaskExecutionError && error.code === 'managed_guest_cli_release_downgrade');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('retains the installed-version failure instead of treating the CLI as absent', async () => {
    await expect(resolveManagedGuestCliSource({ homeUrl: 'https://home.example', binaryPath: '$HOME/.happier/cli/current/happier',
      fetchImpl: homeFetch('public-release', ['0.3.5']).boundary,
      runRemoteText: async () => ({ status: 1, stdout: '', stderr: 'private output' }),
    })).rejects.toMatchObject({ code: 'guest_cli_version_unavailable' });
  });
  it('preserves release rate-limit recovery as a typed task failure', async () => {
    const boundary: typeof fetch = async input => String(input).endsWith('/v1/features')
      ? Response.json({ capabilities: { guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } } })
      : new Response('', { status: 429, headers: { 'x-ratelimit-remaining': '0' } });
    await expect(resolveManagedGuestCliSource({ homeUrl: 'https://home.example', binaryPath: '/missing/happier', fetchImpl: boundary,
      runRemoteText: async () => ({ status: 0, stdout: 'managed_guest_cli_absent', stderr: '' }),
    })).rejects.toSatisfy(error => error instanceof SystemTaskExecutionError && error.code === 'github_rate_limited');
  });
});
