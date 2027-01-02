import { execFile } from 'node:child_process';
import { chmod, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { copyFile } from 'node:fs/promises';
import { createServer } from 'node:http';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { installRemoteFirstPartyComponent, installRemoteFirstPartyComponentPayload, normalizeRemoteReleaseArch, prepareManagedGuestCliLocalBuildPayload, readManagedGuestCliLocalBuildPayloadMetadata } from './remoteFirstPartyPayloadInstaller.js';
import { buildRemoteSelfDownloadFirstPartyInstallCommand, resolveRemoteSelfDownloadFirstPartyInstallPlan } from '../ssh/remoteSelfDownloadFirstPartyInstallCommand.js';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createCliPayloadFixture as createPayloadRootFixture } from '../testkit/createCliPayloadFixture.js';
import { createRelayHostEngine } from '../../relayHost/relayHostEngine.js';
import { DEFAULT_COMMAND_CAPTURE_MAX_BYTES } from '../../process/commandCaptureBudget.js';
import { prepareManagedGuestCliBuildInput, resolveManagedGuestCliBuildIdentity } from '../ssh/managedGuestCliSupplier.js';

// Filesystem IO is the system boundary; all payload/archive logic stays real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, copyFile: vi.fn(actual.copyFile), lstat: vi.fn(actual.lstat), readFile: vi.fn(actual.readFile), rm: vi.fn(actual.rm) };
});

const execFileAsync = promisify(execFile);

async function extractTarFixture(params: Readonly<{ archivePath: string }>): Promise<Readonly<{
  extractRoot: string;
  cleanup: () => Promise<void>;
}>> {
  const extractRoot = await mkdtemp(join(tmpdir(), 'happier-remote-first-party-extract-'));
  try {
    await execFileAsync('tar', ['-xf', params.archivePath, '-C', extractRoot]);
    return {
      extractRoot,
      cleanup: async () => {
        await rm(extractRoot, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(extractRoot, { recursive: true, force: true });
    throw error;
  }
}

describe('installRemoteFirstPartyComponent', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each(['x64', 'arm64'] as const)('prepares the advertised Home archive without finalized local metadata (%s)', async arch => {
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', undefined);
    const bytes = Buffer.from('pinned Home archive');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const target = { os: 'linux', arch } as const;
    const archiveUrl = `https://home.example/v1/runtime/guest-cli/payloads/linux/${arch}`;
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async (url, options) => {
      requests.push(String(url));
      expect(options).toMatchObject({ credentials: 'omit', redirect: 'error' });
      if (String(url).endsWith('/v1/features')) return Response.json({ capabilities: { guestCli: {
        source: 'home-payload', line: '0.3', channel: 'publicdev', payloads: [
          { target: { os: 'darwin', arch }, sha256: 'b'.repeat(64), url: '/wrong-target' },
          { target, sha256, url: new URL(archiveUrl).pathname },
        ],
      } } });
      expect(String(url)).toBe(archiveUrl);
      return new Response(bytes);
    };
    const request = { homeUrl: 'https://home.example', target, fetchImpl };
    const identity = await resolveManagedGuestCliBuildIdentity({ ...request,
      readLocalPayloadMetadata: readManagedGuestCliLocalBuildPayloadMetadata });
    expect(identity).toEqual({ identity: `home-payload:${sha256}`, versionId: `local-${sha256}`, target });
    expect(requests).toEqual(['https://home.example/v1/features']);
    const build = await prepareManagedGuestCliBuildInput({ ...request, prepareLocalPayload: prepareManagedGuestCliLocalBuildPayload });
    expect(build).toMatchObject({ identity: identity.identity, versionId: identity.versionId,
      files: [{ path: 'happier-cli-payload.tar.gz', contentsBase64: bytes.toString('base64') }] });
    expect(build.installScript).toContain(sha256);
    expect(build.installScript).not.toContain(archiveUrl);
    expect(requests).toEqual(['https://home.example/v1/features', 'https://home.example/v1/features', archiveUrl]);
  });

  it('fails closed without finalized local metadata or an advertised Home archive', async () => {
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', undefined);
    const request = { homeUrl: 'https://home.example', target: { os: 'linux', arch: 'x64' } as const,
      fetchImpl: async () => Response.json({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev' } } }) };
    await expect(resolveManagedGuestCliBuildIdentity({ ...request,
      readLocalPayloadMetadata: readManagedGuestCliLocalBuildPayloadMetadata })).rejects.toMatchObject({ code: 'guest_cli_identity_unavailable' });
    await expect(prepareManagedGuestCliBuildInput({ ...request,
      prepareLocalPayload: prepareManagedGuestCliLocalBuildPayload })).rejects.toMatchObject({ code: 'guest_cli_identity_unavailable' });
  });

  it.skipIf(process.platform === 'win32')('reads the current target identity without archiving, then archives once for a Home image build', async () => {
    const fixture = await createPayloadRootFixture();
    try {
      await writeFile(join(fixture.payloadRoot, 'package.json'), JSON.stringify({ version: '0.3.0' }));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({ root: fixture.payloadRoot,
        identity: 'a'.repeat(64), targetIdentities: { 'linux-x64': 'b'.repeat(64), 'linux-arm64': 'c'.repeat(64) } }));
      const target = { os: 'linux', arch: 'x64' } as const;
      const request = { homeUrl: 'https://home.example', target,
        fetchImpl: async () => Response.json({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev' } } }) };
      const readIdentity = () => resolveManagedGuestCliBuildIdentity({ ...request,
        readLocalPayloadMetadata: readManagedGuestCliLocalBuildPayloadMetadata });
      vi.mocked(lstat).mockClear();
      vi.mocked(readFile).mockClear();
      const identity = await readIdentity();
      expect(identity).toEqual({ identity: `home-payload:${'b'.repeat(64)}`, versionId: '0.3.0', target });
      const archivePasses = () => vi.mocked(lstat).mock.calls.filter(([path]) => String(path) === fixture.payloadRoot).length;
      const archiveReads = () => vi.mocked(readFile).mock.calls.filter(([path]) => String(path).endsWith('.tar.gz')).length;
      expect(archivePasses()).toBe(0);
      expect(archiveReads()).toBe(0);
      const build = await prepareManagedGuestCliBuildInput({ ...request, prepareLocalPayload: prepareManagedGuestCliLocalBuildPayload });
      expect(build.identity).toBe(identity.identity);
      expect(build.versionId).toBe(identity.versionId);
      expect(archivePasses()).toBe(1);
      expect(archiveReads()).toBe(1);
      expect(Buffer.from(build.files[0]!.contentsBase64, 'base64').subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({ root: fixture.payloadRoot,
        identity: 'a'.repeat(64), targetIdentities: { 'linux-x64': 'd'.repeat(64), 'linux-arm64': 'c'.repeat(64) } }));
      expect((await readIdentity()).identity).toBe(`home-payload:${'d'.repeat(64)}`);
      expect(await resolveManagedGuestCliBuildIdentity({ ...request, target: { os: 'linux', arch: 'arm64' },
        readLocalPayloadMetadata: readManagedGuestCliLocalBuildPayloadMetadata }))
        .toEqual({ identity: `home-payload:${'c'.repeat(64)}`, versionId: '0.3.0', target: { os: 'linux', arch: 'arm64' } });
      expect(archivePasses()).toBe(1);
      expect(archiveReads()).toBe(1);
    } finally { await fixture.cleanup(); }
  });

  it.skipIf(process.platform === 'win32')('prepares the source producer identity and actual payload archive without exporting the environment', async () => {
    const fixture = await createPayloadRootFixture();
    try {
      // The external staged CLI must receive managed admission; its real
      // admission behavior is covered by self.installPayloadManaged.test.ts.
      const executable = join(fixture.payloadRoot, 'happier');
      const binaryText = await readFile(executable, 'utf8');
      await writeFile(executable, binaryText.replace('#!/bin/sh\n', '#!/bin/sh\ncase " $* " in *" --managed-guest "*) ;; *) echo managed_guest_flag_missing >&2; exit 61;; esac\n'));
      await writeFile(join(fixture.payloadRoot, 'package.json'), JSON.stringify({ version: '0.3.0' }));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({ root: fixture.payloadRoot, identity: 'a'.repeat(64) }));
      vi.stubEnv('HAPPIER_TOKEN', 'never-in-build-input');
      const payload = await prepareManagedGuestCliLocalBuildPayload({ os: 'linux', arch: 'x64' });
      expect(payload).toMatchObject({ identity: 'a'.repeat(64), versionId: '0.3.0', target: { os: 'linux', arch: 'x64' } });
      const archivePath = join(fixture.payloadRoot, '..', 'delivered.tar.gz');
      await writeFile(archivePath, Buffer.from(payload.archive.contentsBase64, 'base64'));
      const unpacked = await extractTarFixture({ archivePath });
      try {
        expect(await readFile(join(unpacked.extractRoot, basename(fixture.payloadRoot), 'happier'), 'utf8'))
          .toBe(await readFile(join(fixture.payloadRoot, 'happier'), 'utf8'));
        expect(JSON.stringify(payload)).not.toContain('never-in-build-input');
      } finally { await unpacked.cleanup(); }
      const prepared = await prepareManagedGuestCliBuildInput({ homeUrl: 'https://home.example', target: payload.target,
        prepareLocalPayload: prepareManagedGuestCliLocalBuildPayload, fetchImpl: async () => Response.json({ capabilities: {
          guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev' },
        } }),
      });
      const buildRoot = join(fixture.payloadRoot, '..');
      const imageHome = join(buildRoot, 'image-home');
      await mkdir(imageHome);
      for (const file of prepared.files) await writeFile(join(buildRoot, file.path), Buffer.from(file.contentsBase64, 'base64'));
      await execFileAsync('/bin/sh', ['-c', prepared.installScript], { cwd: buildRoot, env: { ...process.env, HOME: imageHome } });
      const installedBinary = prepared.binaryPath.replace('$HOME', imageHome);
      expect(await readFile(join(dirname(dirname(installedBinary)), 'current.version'), 'utf8')).toBe(`local-${payload.identity}\n`);
      expect(await readFile(installedBinary, 'utf8')).toBe(await readFile(join(fixture.payloadRoot, 'happier'), 'utf8'));
      const transferredArchive = join(buildRoot, prepared.files[0]!.path);
      await writeFile(transferredArchive, Buffer.concat([await readFile(transferredArchive), Buffer.alloc(512)]));
      await expect(execFileAsync('/bin/sh', ['-c', prepared.installScript], { cwd: buildRoot,
        env: { ...process.env, HOME: join(buildRoot, 'corrupt-image-home') } })).rejects.toMatchObject({
        code: 1, stderr: expect.stringContaining('checksum verification failed'),
      });
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({ root: `${fixture.payloadRoot}-other`, identity: 'a'.repeat(64) }));
      await expect(prepareManagedGuestCliLocalBuildPayload({ os: 'linux', arch: 'x64' })).rejects.toMatchObject({ code: 'guest_cli_identity_unavailable' });
    } finally { await fixture.cleanup(); }
  });

  it('returns the prepared guest image archive when local archive cleanup fails', async () => {
    const fixture = await createPayloadRootFixture();
    const realRm = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).rm;
    const warning = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const archiveDirectories: string[] = [];
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (basename(String(path)).startsWith('first-party-scp-archive-')) {
        archiveDirectories.push(String(path));
        throw Object.assign(new Error('private cleanup path'), { code: 'EACCES' });
      }
      await realRm(path, options);
    });
    try {
      const identity = 'a'.repeat(64);
      await writeFile(join(fixture.payloadRoot, 'package.json'), JSON.stringify({ version: '0.3.0' }));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({ root: fixture.payloadRoot, identity }));
      const archive = await prepareManagedGuestCliLocalBuildPayload({ os: 'linux', arch: 'x64' });
      expect(archive).toMatchObject({ identity, versionId: '0.3.0', target: { os: 'linux', arch: 'x64' } });
      const bytes = Buffer.from(archive.archive.contentsBase64, 'base64');
      expect(bytes.length).toBeGreaterThan(0);
      expect(archive.archive.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(warning).toHaveBeenCalledWith(expect.stringMatching(/cleanup failed.*EACCES/i));
    } finally {
      vi.mocked(rm).mockReset();
      warning.mockRestore();
      for (const directory of archiveDirectories) await realRm(directory, { recursive: true, force: true });
      await fixture.cleanup();
    }
  });

  it.each([false, true])('refuses managed delivery without its selected Home URL (local payload: %s)', async localPayloadAvailable => {
    const fixture = await createPayloadRootFixture();
    let guestTouched = false;
    try {
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', localPayloadAvailable ? fixture.payloadRoot : '');
      await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', requireHomePayload: true }, {
        resolveRemoteReleaseTarget: async () => { guestTouched = true; return { os: 'linux', arch: 'x64' }; },
        runRemoteText: async () => { guestTouched = true; return { status: 0, stdout: '', stderr: '' }; },
        copyLocalDirectoryToRemote: async () => { guestTouched = true; },
      })).rejects.toMatchObject({ code: 'guest_cli_identity_unavailable' });
      expect(guestTouched).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it.each([undefined, [{ target: { os: 'linux', arch: 'arm64' } as const, sha256: 'a'.repeat(64), url: '/arm64' }]])(
    'refuses an unavailable admitted Home archive before consulting a changed public Home (payloads=%j)', async payloads => {
    const requested: string[] = [];
    const server = createServer((request, response) => {
      requested.push(request.url ?? '');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(request.url === '/v1/features'
        ? { capabilities: { guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } } } : []));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a changed Home listener');
      const homeUrl = `http://127.0.0.1:${address.port}`;
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', homeUrl);
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
      const outcome = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', homeUrl, requireHomePayload: true,
        guestCli: { source: 'home-payload', line: '0.3', channel: 'stable', ...(payloads ? { payloads } : {}) },
      }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: 'managed_guest_cli_absent\n', stderr: '' }),
        copyLocalDirectoryToRemote: async () => { throw new Error('An unavailable admitted archive must not be installed'); },
      }).catch((error: unknown) => error);
      expect.soft(outcome).toMatchObject({ code: 'guest_payload_missing',
        message: 'This Home does not offer Happier for this kind of computer.' });
      expect(requested).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('streams a pinned Home archive to its staging file when the bound guest transport can stream', async () => {
    const archive = Buffer.from([0, 1, 2, 255, 127, 10]);
    const sha256 = createHash('sha256').update(archive).digest('hex');
    const stages: string[] = [];
    const streamed: Uint8Array[] = [];
    const signal = new AbortController().signal;
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
    vi.stubGlobal('fetch', async () => new Response(archive));
    const deps = {
      resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' } as const),
      runRemoteText: async ({ remoteCommand }: { remoteCommand: string }) => {
        stages.push(remoteCommand);
        return { status: 0, stderr: '', stdout: remoteCommand.includes('mktemp -d') && !remoteCommand.includes('tar -xf') ? '/guest/upload\n' : '' };
      },
      copyLocalDirectoryToRemote: async () => { throw new Error('Bound guest archive was sent through the fragmented file path'); },
      transferHomeArchive: async (input: Readonly<{ path: string; chunks: AsyncIterable<Uint8Array>; signal?: AbortSignal }>) => {
        expect(input.path).toBe('/guest/upload/archive');
        expect(input.signal).toBe(signal);
        for await (const chunk of input.chunks) streamed.push(chunk);
      },
    };
    await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', homeUrl: 'https://home.example.test',
      requireHomePayload: true, signal, guestCli: { source: 'home-payload', line: '0.3', channel: 'stable',
        payloads: [{ target: { os: 'linux', arch: 'x64' }, sha256, url: '/archive' }] },
    }, deps)).resolves.toMatchObject({ versionId: `local-${sha256}` });
    expect(Buffer.concat(streamed)).toEqual(archive);
    const promotion = stages.find(command => command.includes('tar -xf'));
    expect(promotion).toContain(sha256);
    expect(promotion).toContain('/guest/upload/archive');
  });

  it('delivers the Home development payload instead of the older public release', async () => {
    const fixture = await createPayloadRootFixture();
    let delivered = false;
    try {
      await writeFile(join(fixture.payloadRoot, 'home-build.json'), JSON.stringify({ version: '0.3.0-dev' }));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      vi.stubGlobal('fetch', async () => Response.json({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'stable' } } }));
      const installed = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', homeUrl: 'https://home.example', requireHomePayload: true }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        preparePayload: async () => { throw new Error('Public latest 0.2.20 must never be selected'); },
        runRemoteText: async ({ remoteCommand }) => ({ status: 0, stdout: remoteCommand.includes('--version') ? 'managed_guest_cli_absent\n' : '', stderr: '' }),
        copyLocalDirectoryToRemote: async ({ localPath }) => {
          const extracted = await extractTarFixture({ archivePath: join(localPath, 'payload-root.tar.gz') });
          try {
            expect(JSON.parse(await readFile(join(extracted.extractRoot, 'payload-root', 'home-build.json'), 'utf8')))
              .toEqual({ version: '0.3.0-dev' });
            delivered = true;
          } finally { await extracted.cleanup(); }
        },
      });
      expect(installed.source).toContain('local-payload:');
      expect(delivered).toBe(true);
    } finally { await fixture.cleanup(); }
  });

  it.skipIf(process.platform === 'win32')('returns the installed CLI instead of uploading an older setup payload', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-ssh-retain-'));
    const fixture = await createPayloadRootFixture();
    try {
      const current = join(home, '.happier', 'cli', 'current');
      await mkdir(current, { recursive: true });
      await writeFile(join(current, 'happier'), '#!/bin/sh\nprintf "0.3.8\\n"\n', { mode: 0o755 });
      const runRemoteText = async ({ remoteCommand }: { remoteCommand: string }) => {
        const { stdout, stderr } = await execFileAsync('/bin/sh', ['-c', remoteCommand], {
          env: { ...process.env, HOME: home, HAPPIER_HOME_DIR: join(home, '.happier') },
        });
        return { status: 0, stdout, stderr };
      };
      const install = () => installRemoteFirstPartyComponentPayload({
        componentId: 'happier-cli', channel: 'stable', strategy: 'scp-upload',
      }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        preparePayload: async () => ({
          componentId: 'happier-cli', channel: 'stable', versionId: '0.2.9',
          payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {},
        }),
        runRemoteText,
        copyLocalDirectoryToRemote: async () => { throw new Error('Older payload was sent to the guest'); },
      });
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
      const expected = { binaryPath: '$HOME/.happier/cli/current/happier', versionId: '0.3.8', source: null };
      await expect(install()).resolves.toEqual(expected);
      await writeFile(join(fixture.payloadRoot, 'package.json'), JSON.stringify({ version: '0.2.9' }));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      await expect(install()).resolves.toEqual(expected);
    } finally {
      await fixture.cleanup();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('refuses to replace a newer managed guest CLI with an older Home payload', async () => {
    const fixture = await createPayloadRootFixture();
    let delivered = false;
    try {
      await writeFile(join(fixture.payloadRoot, 'package.json'), JSON.stringify({ version: '0.2.10' }));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      // Home HTTP and guest command execution are the external boundaries.
      vi.stubGlobal('fetch', async () => Response.json({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'stable' } } }));
      await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', homeUrl: 'https://home.example', requireHomePayload: true }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => ({ status: 0, stdout: remoteCommand.includes('--version') ? '0.3.3\n' : '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => { delivered = true; },
      })).rejects.toMatchObject({ code: 'managed_guest_cli_release_downgrade' });
      expect(delivered).toBe(false);
    } finally { await fixture.cleanup(); }
  });

  it('delivers a fresh Home development payload even when its package version predates the Home line', async () => {
    const fixture = await createPayloadRootFixture();
    let delivered = false;
    try {
      await writeFile(join(fixture.payloadRoot, 'package.json'), JSON.stringify({ version: '0.2.10' }));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      vi.stubGlobal('fetch', async () => Response.json({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'stable' } } }));
      const installed = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', homeUrl: 'https://home.example', requireHomePayload: true }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => ({ status: 0, stdout: remoteCommand.includes('--version') ? 'managed_guest_cli_absent\n' : '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => { delivered = true; },
      });
      expect(installed.source).toContain('local-payload:');
      expect(delivered).toBe(true);
    } finally { await fixture.cleanup(); }
  });

  it('uses the public Home source despite a controller development payload and retains release lookup failures', async () => {
    const fixture = await createPayloadRootFixture();
    const server = createServer((_request, response) => { response.setHeader('content-type', 'application/json'); response.end('[]'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    let delivered = false;
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a release mirror listener');
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', `http://127.0.0.1:${address.port}`);
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      vi.stubGlobal('fetch', async () => Response.json({ capabilities: { guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } } }));
      await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', homeUrl: 'https://home.example', requireHomePayload: true }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => ({ status: 0, stdout: remoteCommand.includes('--version') ? 'managed_guest_cli_absent\n' : '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => { delivered = true; },
      })).rejects.toMatchObject({ code: 'managed_guest_cli_release_unavailable' });
      expect(delivered).toBe(false);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await fixture.cleanup();
    }
  });

  it('archives a full-size installed payload without requiring a second uncompressed copy', async () => {
    const fixture = await createPayloadRootFixture();
    // The incident's installed payload contains 1,278,760,198 bytes. Model the
    // exhausted scratch filesystem at its copy boundary, retaining real tar IO.
    const payloadBytes = 1_278_760_198;
    const data = await open(join(fixture.payloadRoot, 'runtime-data'), 'w');
    await data.truncate(payloadBytes);
    // Keep the sparse fixture below tar's decompression-ratio security boundary.
    await data.write(randomBytes(2 * 1024 * 1024));
    await data.close();
    vi.mocked(copyFile).mockRejectedValue(Object.assign(new Error('Disk quota exceeded'), { code: 'EDQUOT' }));
    let delivered = false;
    try {
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async ({ localPath }) => {
          const { list } = await import('tar');
          let deliveredSize = 0;
          await list({ file: join(localPath, 'payload-root.tar.gz'), onEntry: entry => {
            if (entry.path === 'payload-root/runtime-data') deliveredSize = entry.size;
          } });
          expect(deliveredSize).toBe(payloadBytes);
          delivered = true;
        },
      });
      expect(delivered).toBe(true);
    } finally {
      vi.mocked(copyFile).mockReset();
      await fixture.cleanup();
    }
  }, 120_000);

  it('preserves the typed archive preparation cause without exposing filesystem content', async () => {
    const fixture = await createPayloadRootFixture();
    const archiveFailure = Object.assign(new Error('private filesystem path'), { code: 'EACCES' });
    // Real filesystem boundary: retain the actual payload selection and archive preparation path.
    vi.mocked(lstat).mockRejectedValueOnce(archiveFailure);
    try {
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      const failure = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'arm64' }),
        runRemoteText: async () => { throw new Error('Archive failure must precede remote commands'); },
        copyLocalDirectoryToRemote: async () => { throw new Error('Archive failure must precede upload'); },
      }).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'invalid_payload', cause: archiveFailure });
      if (!(failure instanceof Error)) throw new Error('Expected a typed installation failure');
      expect(failure.cause).toBe(archiveFailure);
      expect(failure.message).not.toContain('private filesystem path');
    } finally {
      vi.mocked(lstat).mockReset();
      await fixture.cleanup();
    }
  });

  it('keeps the typed archive preparation failure when releasing a failed archive also fails', async () => {
    const fixture = await createPayloadRootFixture();
    const archiveFailure = Object.assign(new Error('private payload path'), { code: 'ENOENT' });
    const realRm = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).rm;
    const failure = Object.assign(new Error('private cleanup path'), { code: 'EACCES' });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    let failedPath: string | undefined;
    vi.mocked(lstat).mockRejectedValueOnce(archiveFailure);
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (basename(String(path)).startsWith('first-party-scp-archive-')) {
        failedPath = String(path);
        throw failure;
      }
      await realRm(path, options);
    });
    try {
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => { throw new Error('Archive failure must precede remote commands'); },
        copyLocalDirectoryToRemote: async () => { throw new Error('Archive failure must precede upload'); },
      })).rejects.toMatchObject({ code: 'invalid_payload', cause: archiveFailure });
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/cleanup failed.*EACCES/i));
    } finally {
      vi.mocked(rm).mockReset();
      vi.mocked(lstat).mockReset();
      stderr.mockRestore();
      if (failedPath) {
        await realRm(failedPath, { recursive: true, force: true });
        await realRm(`${failedPath}.owner.json`, { force: true });
      }
      await fixture.cleanup();
    }
  });

  it('refuses an unsupported guest architecture with a typed install cause', async () => {
    let mutations = 0;
    await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
      resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: normalizeRemoteReleaseArch('riscv64') }),
      runRemoteText: async () => { mutations++; return { status: 0, stdout: '', stderr: '' }; },
      copyLocalDirectoryToRemote: async () => { mutations++; },
    })).rejects.toMatchObject({ code: 'guest_architecture_unsupported' });
    expect(mutations).toBe(0);
  });

  it.each([
    { os: 'linux', arch: 'arm64' }, { os: 'linux', arch: 'x64' },
    { os: 'darwin', arch: 'arm64' }, { os: 'darwin', arch: 'x64' },
  ] as const)('delivers matching native $os-$arch payload bytes', async target => {
    const root = await mkdtemp(join(tmpdir(), 'happier-native-payload-'));
    try {
      const header = Buffer.alloc(64);
      if (target.os === 'linux') {
        header.write('\x7fELF', 0, 'binary'); header[4] = 2; header[5] = 1;
        header.writeUInt16LE(target.arch === 'arm64' ? 183 : 62, 18);
      } else {
        header.writeUInt32LE(0xfeedfacf, 0);
        header.writeUInt32LE(target.arch === 'arm64' ? 0x0100000c : 0x01000007, 4);
      }
      await writeFile(join(root, 'happier'), header);
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', root);
      let delivered: Buffer | undefined;
      await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => target,
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async ({ localPath }) => {
          const [archiveName] = await readdir(localPath);
          const extracted = await extractTarFixture({ archivePath: join(localPath, archiveName!) });
          try {
            const [directory] = await readdir(extracted.extractRoot);
            delivered = await readFile(join(extracted.extractRoot, directory!, 'happier'));
          } finally { await extracted.cleanup(); }
        },
      });
      expect(delivered).toEqual(header);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['scp-upload', 'remote-self-download'] as const)('reports a missing ARM release archive before guest mutation over %s', async strategy => {
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
    vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_TOKEN', 'fixture-token');
    let fetches = 0;
    const release = JSON.stringify({ assets: [
      'checksums-happier-v1.2.3.txt', 'checksums-happier-v1.2.3.txt.minisig2', 'happier-v1.2.3-linux-x64.tar.gz',
    ].map(name => ({ name, browser_download_url: `https://releases.example.test/${name}` })) });
    const fetchImpl: typeof fetch = async () => {
      fetches++;
      return new Response(release, { status: 200 });
    };
    // SCP acquisition uses Node HTTP, while self-download accepts a fetch IO
    // boundary. Exercise both real acquisition owners without public traffic.
    const server = createServer((_request, response) => {
      fetches++;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(release);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback address');
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', `http://127.0.0.1:${address.port}`);
      let mutations = 0;
      await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', strategy }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'arm64' }),
        runRemoteText: async () => { mutations++; return { status: 0, stdout: '', stderr: '' }; },
        copyLocalDirectoryToRemote: async () => { mutations++; },
        resolveSelfDownloadInstallPlan: params => resolveRemoteSelfDownloadFirstPartyInstallPlan({ ...params, fetchImpl }),
      })).rejects.toMatchObject({ code: 'guest_payload_missing', message: expect.stringContaining('linux-arm64') });
      expect(fetches).toBe(1);
      expect(mutations).toBe(0);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });

  it.each(['flat', 'collection'] as const)('refuses an ARM guest with an x64-only %s operator payload before remote mutation', async layout => {
    const root = await mkdtemp(join(tmpdir(), 'happier-guest-architecture-'));
    try {
      const payload = layout === 'flat' ? root : join(root, 'linux-x64');
      await mkdir(payload, { recursive: true });
      const executable = Buffer.alloc(64);
      executable.write('\x7fELF', 0, 'binary');
      executable[4] = 2; executable[5] = 1;
      executable.writeUInt16LE(62, 18); // ELF EM_X86_64.
      await writeFile(join(payload, 'happier'), executable);
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', root);
      const remoteCommands: string[] = [];
      let uploads = 0;
      const failure = await installRemoteFirstPartyComponent({
        componentId: 'happier-cli', strategy: 'remote-self-download', ssh: { target: 'arm-guest.test', auth: 'agent' },
      }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'arm64' }),
        runRemoteText: async ({ remoteCommand }) => { remoteCommands.push(remoteCommand); return { status: 0, stdout: '', stderr: '' }; },
        copyLocalDirectoryToRemote: async () => { uploads++; },
        resolveSelfDownloadInstallPlan: async () => { throw new Error('Explicit payload must never fall back to releases'); },
      }).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: layout === 'flat' ? 'guest_architecture_unsupported' : 'guest_payload_missing', message: expect.stringContaining('linux-arm64') });
      expect(remoteCommands).toEqual([]);
      expect(uploads).toBe(0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === 'win32').each(['scp-upload', 'remote-self-download'] as const)(
    'reports a finished %s upgrade as installed when removing older versions fails afterwards', async strategy => {
      const fixture = await createPayloadRootFixture();
      const warning = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const install = async (failingInventory: number) => {
        let inventories = 0;
        return await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', strategy }, {
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async ({ remoteCommand }) => {
            if (!remoteCommand.includes('current_target##*/') || remoteCommand.includes('tar -xf')) return { status: 0, stdout: '', stderr: '' };
            if (++inventories === failingInventory) throw new Error('fixture connection dropped');
            return { status: 0, stdout: 'current=1.2.0\nprevious=1.1.0\nversion=1.2.0\nversion=1.1.0\n', stderr: '' };
          },
          copyLocalDirectoryToRemote: async () => {},
          resolveSelfDownloadInstallPlan: async () => ({ command: 'tar -xf fixture', binaryPath: '$HOME/.happier/cli/current/happier', versionId: '1.3.0', source: 'fixture' }),
          preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.3.0', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
        });
      };
      try {
        await expect(install(1)).rejects.toThrow('fixture connection dropped');
        expect(warning).not.toHaveBeenCalled();
        await expect(install(2)).resolves.toMatchObject({ binaryPath: '$HOME/.happier/cli/current/happier', versionId: '1.3.0' });
        expect(warning).toHaveBeenCalledOnce();
        expect(String(warning.mock.calls[0]?.[0])).toContain('older versions');
      } finally { warning.mockRestore(); await fixture.cleanup(); }
    });

  it('selects only the ARM payload from a multi-target operator root', async () => {
    if (process.platform === 'win32') return;
    const home = await mkdtemp(join(tmpdir(), 'happier-multi-target-home-'));
    const fixture = await createPayloadRootFixture();
    try {
      const collection = join(home, 'payloads');
      await mkdir(collection);
      await cp(fixture.payloadRoot, join(collection, 'linux-arm64'), { recursive: true });
      await mkdir(join(collection, 'linux-x64'));
      await writeFile(join(collection, 'linux-x64', 'happier'), 'wrong target');
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', collection);
      const installed = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'arm64' }),
        runRemoteText: async ({ remoteCommand }) => ({ status: 0, ...await execFileAsync('/bin/sh', ['-c', remoteCommand], { env: { ...process.env, HOME: home } }) }),
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => { await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true }); },
      });
      expect(installed.source).toBe(`local-payload:${join(collection, 'linux-arm64')}`);
      expect(await readFile(join(home, '.happier/cli/current/happier'), 'utf8')).toBe(await readFile(join(fixture.payloadRoot, 'happier'), 'utf8'));
    } finally { await fixture.cleanup(); await rm(home, { recursive: true, force: true }); }
  });

  it.each([
    { strategy: 'scp-upload', promotionFails: false },
    { strategy: 'remote-self-download', promotionFails: false },
    { strategy: 'scp-upload', promotionFails: true },
    { strategy: 'remote-self-download', promotionFails: true },
  ] as const)('applies retention around $strategy promotion (failure: $promotionFails)', async ({ strategy, promotionFails }) => {
    if (process.platform === 'win32') return;
    const home = await mkdtemp(join(tmpdir(), 'happier-retention-'));
    const fixture = await createPayloadRootFixture();
    const installRoot = join(home, '.happier', 'cli');
    const versions = join(installRoot, 'versions');
    try {
      const tools = join(home, 'tools');
      await mkdir(tools);
      // Supply only this remote host's process/open-file evidence at the OS boundary.
      await writeFile(join(tools, 'ps'), '#!/bin/sh\nprintf "%s\n" "$(id -u) external-node $script_path"\n', { mode: 0o755 });
      await writeFile(join(tools, 'lsof'), '#!/bin/sh\nprintf "p1234\nn%s\n" "$open_path"\n', { mode: 0o755 });
      for (const id of ['0.6.0', '0.7.0', '0.8.0', '0.9.0', '1.0.0', '1.1.0', '1.2.0', 'local-stable-1792190545251']) {
        await mkdir(join(versions, id), { recursive: true });
        await writeFile(join(versions, id, 'happier'), id);
      }
      const script = join(versions, '0.8.0', 'entry.mjs');
      await writeFile(script, 'export {};');
      const remoteEnv = { ...process.env, HOME: home, PATH: `${tools}:${process.env.PATH}`,
        script_path: script, open_path: join(versions, '0.9.0', 'happier') };
      await symlink('versions/1.2.0', join(installRoot, 'current'));
      await symlink(join(versions, '1.1.0'), join(installRoot, 'previous'));
      await writeFile(join(installRoot, 'current.version'), '1.2.0\n');
      await writeFile(join(installRoot, 'previous.version'), '1.1.0\n');
      const outside = join(home, 'outside');
      await mkdir(outside);
      await writeFile(join(outside, 'keep'), 'outside');
      await symlink(outside, join(versions, 'unrelated-link'));
      if (promotionFails) await rm(join(fixture.payloadRoot, 'happier'));
      const archive = join(home, 'payload.tar.gz');
      // Self-download archives have one payload-root directory.
      await execFileAsync('tar', ['-czf', archive, '-C', join(fixture.payloadRoot, '..'), basename(fixture.payloadRoot)]);
      const plan = {
        binaryPath: '$HOME/.happier/cli/current/happier', versionId: '1.3.0', source: 'fixture',
        command: buildRemoteSelfDownloadFirstPartyInstallCommand({
          componentId: 'happier-cli', versionId: '1.3.0',
          archive: { name: 'payload.tar.gz', url: pathToFileURL(archive).href },
          expectedSha256: createHash('sha256').update(await readFile(archive)).digest('hex'),
        }),
      };
      const installation = installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', strategy }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          if (remoteCommand.includes('tar -xf')) {
            expect(await readFile(script, 'utf8')).toBe('export {};');
            expect(await readFile(join(versions, '0.9.0', 'happier'), 'utf8')).toBe('0.9.0');
            await expect(lstat(join(versions, '1.0.0'))).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(lstat(join(versions, 'local-stable-1792190545251'))).rejects.toMatchObject({ code: 'ENOENT' });
            expect(await readFile(join(versions, '1.2.0', 'happier'), 'utf8')).toBe('1.2.0');
            expect(await readFile(join(versions, '1.1.0', 'happier'), 'utf8')).toBe('1.1.0');
          }
          return execFileAsync('/bin/sh', ['-c', remoteCommand], { env: remoteEnv }).then(
            (result) => ({ status: 0, ...result }),
            (error: unknown) => {
              if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'number') throw error;
              return { status: error.code, stdout: '', stderr: '' };
            },
          );
        },
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
          await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true });
        },
        resolveSelfDownloadInstallPlan: async () => plan,
        preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.3.0', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
      });
      if (promotionFails) {
        await expect(installation).rejects.toThrow(/install failed|promotion failed/u);
        expect((await readdir(versions)).sort()).toEqual(['0.8.0', '0.9.0', '1.1.0', '1.2.0', 'unrelated-link']);
        expect(await readFile(join(installRoot, 'current', 'happier'), 'utf8')).toBe('1.2.0');
        expect(await readFile(join(installRoot, 'previous', 'happier'), 'utf8')).toBe('1.1.0');
      } else {
        await installation;
        expect((await readdir(versions)).sort()).toEqual(['0.8.0', '0.9.0', '1.2.0', '1.3.0', 'unrelated-link']);
        expect(await realpath(join(installRoot, 'current'))).toBe(join(versions, '1.3.0'));
        expect(await readFile(join(installRoot, 'previous', 'happier'), 'utf8')).toBe('1.2.0');
      }
      expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('outside');
      const remoteHome = join(home, '.happier');
      expect((await readdir(remoteHome)).filter(name => name.startsWith('bootstrap-self-download.'))).toEqual([]);
      expect(await readdir(join(remoteHome, 'bootstrap-staging')).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
        throw error;
      })).toEqual([]);
    } finally {
      await fixture.cleanup();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.each(['staging', 'transfer', 'cancellation', 'promotion transport'] as const)(
    'cleans only its own staging after a %s failure', async phase => {
      if (process.platform === 'win32') return;
      const home = await mkdtemp(join(tmpdir(), 'happier failed staging-'));
      const fixture = await createPayloadRootFixture();
      const remoteHome = join(home, '.happier');
      const stageParent = join(remoteHome, 'bootstrap-staging', 'happier-cli-1.2.3-123');
      const sibling = join(remoteHome, 'bootstrap-staging', 'another-install', 'keep');
      const controller = new AbortController();
      const failure = new Error(`fixture ${phase} failure`);
      try {
        await mkdir(join(sibling, '..'), { recursive: true });
        await writeFile(sibling, 'keep');
        const installation = installRemoteFirstPartyComponentPayload({
          componentId: 'happier-cli', signal: controller.signal,
        }, {
          now: () => 123,
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async ({ remoteCommand, signal }) => {
            signal?.throwIfAborted();
            if (phase === 'promotion transport' && remoteCommand.includes('tar -xf')) throw failure;
            const result = await execFileAsync('/bin/sh', ['-c', remoteCommand], { env: { ...process.env, HOME: home } });
            if (phase === 'staging' && remoteCommand.startsWith('mkdir -p ')) {
              return { status: 1, stdout: '', stderr: 'mkdir: No space left on device' };
            }
            return { status: 0, ...result };
          },
          copyLocalDirectoryToRemote: async ({ localPath, remotePath, signal }) => {
            await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true });
            if (phase === 'cancellation') { controller.abort(failure); signal?.throwIfAborted(); }
            if (phase === 'transfer') throw failure;
          },
          preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
        });
        if (phase === 'staging') await expect(installation).rejects.toMatchObject({ code: 'remote_storage_full' });
        else await expect(installation).rejects.toBe(failure);
        await expect(lstat(stageParent)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(sibling, 'utf8')).toBe('keep');
      } finally {
        await fixture.cleanup();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32').each([
    { strategy: 'scp-upload', cleanupFails: false },
    { strategy: 'remote-self-download', cleanupFails: false },
    { strategy: 'scp-upload', cleanupFails: true },
    { strategy: 'remote-self-download', cleanupFails: true },
  ] as const)('installs read-only staging over $strategy without failing on cleanup (refused: $cleanupFails)', async ({ strategy, cleanupFails }) => {
    const home = await mkdtemp(join(tmpdir(), 'happier readonly staging-'));
    const fixture = await createPayloadRootFixture();
    let promotionStderr = '';
    try {
      const nested = join(fixture.payloadRoot, 'readonly');
      await mkdir(nested);
      await writeFile(join(nested, 'data'), 'retained payload', { mode: 0o444 });
      await chmod(nested, 0o555);
      await chmod(fixture.payloadRoot, 0o555);
      const archive = join(home, 'payload.tar.gz');
      await execFileAsync('tar', ['-czf', archive, '-C', join(fixture.payloadRoot, '..'), basename(fixture.payloadRoot)]);
      if (cleanupFails) {
        const tools = join(home, 'tools');
        await mkdir(tools);
        const nativeRm = (await execFileAsync('/bin/sh', ['-c', 'command -v rm'])).stdout.trim();
        // OS boundary: simulate a removal refusal after the real install succeeds.
        await writeFile(join(tools, 'rm'), `#!/bin/sh
case "$2" in */bootstrap-staging/happier-cli-1.2.3-123|*/bootstrap-self-download.*) exit 73;; esac
exec "${nativeRm}" "$@"
`, { mode: 0o755 });
        vi.stubEnv('PATH', `${tools}:${process.env.PATH}`);
      }
      const plan = {
        binaryPath: '$HOME/.happier/cli/current/happier', versionId: '1.2.3', source: 'fixture',
        command: buildRemoteSelfDownloadFirstPartyInstallCommand({
          componentId: 'happier-cli', versionId: '1.2.3',
          archive: { name: 'payload.tar.gz', url: pathToFileURL(archive).href },
          expectedSha256: createHash('sha256').update(await readFile(archive)).digest('hex'),
        }),
      };
      await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', strategy }, {
        now: () => 123,
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          try {
            const result = await execFileAsync('/bin/sh', ['-c', remoteCommand], { env: { ...process.env, HOME: home } });
            if (remoteCommand.includes('tar -xf')) promotionStderr = result.stderr;
            return { status: 0, ...result };
          } catch (error) {
            if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'number') throw error;
            if (remoteCommand.includes('tar -xf')) {
              expect(await readFile(join(home, '.happier', 'cli', 'current', 'readonly', 'data'), 'utf8')).toBe('retained payload');
              if (!cleanupFails) expect(String('stderr' in error ? error.stderr : '')).toContain('Permission denied');
            }
            return { status: error.code, stdout: '', stderr: String('stderr' in error ? error.stderr : '') };
          }
        },
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
          await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true });
        },
        resolveSelfDownloadInstallPlan: async () => plan,
        preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
      });
      const current = join(home, '.happier', 'cli', 'current');
      expect(await readFile(join(current, 'readonly', 'data'), 'utf8')).toBe('retained payload');
      expect(await realpath(current)).toBe(join(home, '.happier', 'cli', 'versions', '1.2.3'));
      expect((await lstat(fixture.payloadRoot)).mode & 0o777).toBe(0o555);
      const remoteHome = join(home, '.happier');
      const staging = strategy === 'scp-upload'
        ? await readdir(join(remoteHome, 'bootstrap-staging'))
        : (await readdir(remoteHome)).filter(name => name.startsWith('bootstrap-self-download.'));
      if (cleanupFails) {
        expect(staging).toHaveLength(1);
        expect(promotionStderr).toMatch(/warning.*cleanup/iu);
      } else {
        expect(staging).toEqual([]);
        expect(promotionStderr).toBe('');
      }
    } finally {
      // Restore only these test-owned scratch trees so a RED cannot mask itself during teardown.
      await execFileAsync('chmod', ['-R', 'u+w', fixture.payloadRoot, home]);
      await fixture.cleanup();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('preserves the transfer failure when remote staging cleanup is unreachable', async () => {
    const fixture = await createPayloadRootFixture();
    const failure = new Error('fixture transfer failure');
    try {
      await expect(installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          if (remoteCommand.includes('rm -rf ')) throw new Error('fixture cleanup transport unavailable');
          return { status: 0, stdout: '', stderr: '' };
        },
        copyLocalDirectoryToRemote: async () => { throw failure; },
        preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
      })).rejects.toBe(failure);
    } finally { await fixture.cleanup(); }
  });

  it('sends and promotes a released CLI only once when provisioning the destination again', async () => {
    const fixture = await createPayloadRootFixture();
    let installedVersion = '';
    let transfers = 0;
    let promotions = 0;
    const versionId = '0.3.0-alpha.1225';
    try {
      const provision = () => installRemoteFirstPartyComponentPayload({
        componentId: 'happier-cli', channel: 'alpha',
      }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          if (remoteCommand.endsWith('--version; fi')) return { status: 0, stdout: installedVersion, stderr: '' };
          if (remoteCommand.includes('self __install-payload')) {
            promotions += 1;
            installedVersion = versionId;
          }
          return { status: 0, stdout: '', stderr: '' };
        },
        copyLocalDirectoryToRemote: async () => { transfers += 1; },
        preparePayload: async () => ({
          componentId: 'happier-cli', channel: 'alpha', versionId, payloadRoot: fixture.payloadRoot,
          source: 'fixture', cleanup: async () => {},
        }),
      });
      await provision();
      const canonicalServerUrl = 'http://127.0.0.1:41234';
      const engine = createRelayHostEngine({
        installRemoteComponent: provision,
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        copyLocalDirectoryToRemote: async () => { throw new Error('Unexpected Home archive upload'); },
        runRemoteText: async () => ({
          status: 0, stderr: '',
          stdout: JSON.stringify({ ok: true, kind: 'relay_host_install', data: { relayUrl: canonicalServerUrl, mode: 'user' } }),
        }),
      });
      await expect(engine.installOrUpdate({
        target: { kind: 'ssh', ssh: { target: 'dev@example.test', auth: 'agent' } },
        channel: 'alpha', mode: 'user', purpose: { kind: 'personal-home', canonicalServerUrl },
      })).resolves.toMatchObject({ relayUrl: canonicalServerUrl });
      expect({ transfers, promotions }).toEqual({ transfers: 1, promotions: 1 });
    } finally { await fixture.cleanup(); }
  });

  it.each([
    { phase: 'promotion', stderr: 'tar: private-path: Cannot write: No space left on device', code: 'remote_storage_full' },
    { phase: 'staging', stderr: 'mkdir: private-path: No space left on device', code: 'remote_storage_full' },
    { phase: 'staging', stderr: 'private-path: ENOSPC', code: 'remote_storage_full' },
    { phase: 'staging', stderr: 'private-path: [Errno 28]', code: 'remote_storage_full' },
    { phase: 'promotion', stderr: 'private-path: errno 28', code: 'remote_storage_full' },
    { phase: 'staging', stderr: 'private-path: [Errno 128] permission denied', code: 'remote_command_failed' },
  ] as const)('classifies $phase failure ($stderr)', async ({ phase, stderr, code }) => {
    const fixture = await createPayloadRootFixture();
    let uploads = 0;
    let promotions = 0;
    try {
      const failure = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          if (remoteCommand.includes('tar -xf')) promotions++;
          return (phase === 'promotion' ? remoteCommand.includes('tar -xf') : remoteCommand.startsWith('mkdir -p '))
            ? { status: 2, stdout: '', stderr }
            : { status: 0, stdout: 'current=\nprevious=\n', stderr: '' };
        },
        copyLocalDirectoryToRemote: async () => { uploads++; },
        preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      if (code === 'remote_storage_full') expect(failure).toMatchObject({ message: expect.not.stringContaining('private-path') });
      if (code) expect(failure).toMatchObject({ code });
      else expect(failure).not.toHaveProperty('code');
      expect(uploads).toBe(phase === 'staging' ? 0 : 1);
      expect(promotions).toBe(phase === 'staging' ? 0 : 1);
    } finally { await fixture.cleanup(); }
  });

  it.each([
    { promotionFails: false, release: 'archive' },
    { promotionFails: false, release: 'payload' },
    { promotionFails: false, release: 'both' },
    { promotionFails: true, release: 'both' },
  ] as const)('reports failed local $release cleanup beside the promotion result (promotion failure: $promotionFails)', async ({ promotionFails, release }) => {
    const fixture = await createPayloadRootFixture();
    const payloadStage = dirname(fixture.payloadRoot);
    const failedPaths: string[] = [];
    const realRm = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).rm;
    const failure = Object.assign(new Error('private cleanup path'), { code: 'EACCES' });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if ((release !== 'payload' && basename(String(path)).startsWith('first-party-scp-archive-'))
          || (release !== 'archive' && path === payloadStage)) {
        failedPaths.push(String(path));
        throw failure;
      }
      await realRm(path, options);
    });
    try {
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
      const installation = installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => promotionFails && remoteCommand.includes('tar -xf')
          ? { status: 126, stdout: '', stderr: 'promotion: Permission denied' }
          : { status: 0, stdout: 'current=\nprevious=\n', stderr: '' },
        copyLocalDirectoryToRemote: async () => {},
        preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3',
          payloadRoot: fixture.payloadRoot, source: null, cleanup: fixture.cleanup }),
      });
      if (promotionFails) {
        await expect(installation).rejects.toMatchObject({
          code: 'remote_command_failed', message: expect.stringContaining('promotion: Permission denied'),
        });
      } else {
        await expect(installation).resolves.toMatchObject({ versionId: '1.2.3' });
      }
      const warnings = stderr.mock.calls.map(([message]) => String(message)).filter(message => /cleanup failed.*EACCES/i.test(message));
      expect(warnings).toHaveLength(release === 'both' ? 2 : 1);
      expect(warnings.join('')).not.toContain('private cleanup path');
    } finally {
      vi.mocked(rm).mockReset();
      stderr.mockRestore();
      for (const path of failedPaths) {
        if (path === payloadStage) continue;
        await realRm(path, { recursive: true, force: true });
        await realRm(`${path}.owner.json`, { force: true });
      }
      await fixture.cleanup();
    }
  });

  it('retains the promotion exit and redacted stderr tail in a typed command failure', async () => {
    const fixture = await createPayloadRootFixture();
    try {
      const failure = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli' }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => remoteCommand.includes('tar -xf')
          ? { status: 126, stdout: '', stderr: 'discarded-head-marker' + 'x'.repeat(DEFAULT_COMMAND_CAPTURE_MAX_BYTES)
            + '\nBearer private-token_123+/=; promotion: Permission denied\n' }
          : { status: 0, stdout: 'current=\nprevious=\n', stderr: '' },
        copyLocalDirectoryToRemote: async () => {},
        preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
      }).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'remote_command_failed', message: expect.stringContaining('exit 126') });
      expect(failure).toMatchObject({ message: expect.stringContaining('promotion: Permission denied') });
      expect(failure).toMatchObject({ message: expect.not.stringContaining('private-token_123') });
      expect(failure).toMatchObject({ message: expect.not.stringContaining('discarded-head-marker') });
    } finally { await fixture.cleanup(); }
  });

  it('uses the CLI operator payload even when remote self-download was requested', async () => {
    if (process.platform === 'win32') return;
    const home = await mkdtemp(join(tmpdir(), 'happier-source-payload-home-'));
    const fixture = await createPayloadRootFixture();
    try {
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
      vi.stubEnv('TMPDIR', dirname(fixture.payloadRoot));
      vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({
        root: fixture.payloadRoot, identity: createHash('sha256').update(fixture.payloadRoot).digest('hex'),
      }));
      let inventories = 0;
      vi.mocked(lstat).mockClear();
      const install = () => installRemoteFirstPartyComponent({
        componentId: 'happier-cli', strategy: 'remote-self-download', ssh: { target: 'guest.test', auth: 'agent' },
      }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          if (remoteCommand.includes('printf "current=')) inventories++;
          const result = await execFileAsync('/bin/sh', ['-c', remoteCommand], { env: { ...process.env, HOME: home } });
          return { status: 0, stdout: result.stdout, stderr: result.stderr };
        },
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
          const [archiveName] = await readdir(localPath);
          const archive = await readFile(join(localPath, archiveName!));
          expect(archive.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
          await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true });
        },
        // A network boundary must not be used for an explicit local payload.
        resolveSelfDownloadInstallPlan: async () => { throw new Error('Release lookup must not run'); },
      });
      expect((await install()).source).toBe(`local-payload:${fixture.payloadRoot}`);
      await install();
      expect({
        archives: vi.mocked(lstat).mock.calls.filter(([path]) => path === fixture.payloadRoot).length,
        inventories,
      }).toEqual({ archives: 1, inventories: 2 });
      expect(await readFile(join(home, '.happier/cli/current/happier'), 'utf8')).toBe(await readFile(join(fixture.payloadRoot, 'happier'), 'utf8'));
    } finally {
      await fixture.cleanup();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32').each(['fresh', 'non-fresh', 'corrupt', 'tar-failure'] as const)(
    'promotes a finalized local managed guest archive through real shell and file IO (%s)', async scenario => {
      const home = await mkdtemp(join(tmpdir(), 'happier-managed-local-'));
      const fixture = await createPayloadRootFixture();
      const boots = join(home, 'installer-boots');
      const extraction = join(home, 'extraction');
      const tools = join(home, 'tools');
      const installRoot = join(home, '.happier/cli');
      try {
        await writeFile(join(fixture.payloadRoot, 'package.json'), '{"name":"@happier-dev/cli","version":"0.3.0"}', { mode: 0o444 });
        vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', fixture.payloadRoot);
        vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({
          root: fixture.payloadRoot, identity: createHash('sha256').update(fixture.payloadRoot).digest('hex'),
        }));
        const tar = (await execFileAsync('/bin/sh', ['-c', 'command -v tar'])).stdout.trim();
        await mkdir(tools);
        if (scenario === 'non-fresh') await mkdir(join(installRoot, 'versions'), { recursive: true });
        await writeFile(join(tools, 'tar'), [
          '#!/bin/sh',
          'printf "%s" "$4" > "$HOME/extraction"',
          'find "$(dirname "$4")" -maxdepth 0 -perm 0700 -print > "$HOME/private-stage"',
          scenario === 'tar-failure' ? 'mkdir "$4/partial"; chmod 555 "$4/partial"; exit 41' : 'exec "$HAPPIER_TEST_TAR" "$@"',
        ].join('\n'), { mode: 0o755 });
        const branches: string[] = [];
        const install = installRemoteFirstPartyComponentPayload({
          componentId: 'happier-cli', homeUrl: 'https://home.example.test', requireHomePayload: true,
          guestCli: { source: 'home-payload', line: '0.3', channel: 'stable' },
          onPromotionBranch: ({ promotionBranch }) => branches.push(promotionBranch),
        }, {
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async ({ remoteCommand }) => {
            try {
              return { status: 0, ...await execFileAsync('/bin/sh', ['-c', remoteCommand], {
                env: { ...process.env, HOME: home, PATH: `${tools}:${process.env.PATH}`, HAPPIER_TEST_TAR: tar, HAPPIER_TEST_PAYLOAD_INSTALL_BOOTS: boots },
              }) };
            } catch (error) {
              if (!(error instanceof Error) || !('stdout' in error) || !('stderr' in error)) throw error;
              return { status: Number('code' in error ? error.code : 1), stdout: String(error.stdout), stderr: String(error.stderr) };
            }
          },
          copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
            const uploaded = join(home, remotePath, basename(localPath));
            await cp(localPath, uploaded, { recursive: true });
            if (scenario === 'corrupt') {
              const [name] = await readdir(uploaded);
              const handle = await open(join(uploaded, name), 'a');
              try { await handle.write(Buffer.alloc(512)); } finally { await handle.close(); }
            }
          },
          now: () => 123,
        });
        if (scenario === 'fresh' || scenario === 'non-fresh') {
          await expect(install).resolves.toMatchObject({ versionId: 'local-stable-123' });
          if (scenario === 'fresh') await expect(readFile(boots, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
          else expect(await readFile(boots, 'utf8')).toBe('self __install-payload\n');
          expect(await readlink(join(installRoot, 'current'))).toBe('versions/local-stable-123');
          expect(await readFile(join(installRoot, 'current.version'), 'utf8')).toBe('local-stable-123\n');
          expect(await readlink(join(home, '.happier/bin/happier'))).toBe('../cli/current/happier');
          expect(await readFile(join(installRoot, 'current/public-release-ring.id'), 'utf8')).toBe('stable\n');
          expect(await readFile(join(home, '.happier/default-cli-release-channel.json'), 'utf8')).toBe('{"releaseChannel":"stable"}\n');
          expect((await readdir(installRoot)).sort()).toEqual(['current', 'current.version', 'versions']);
          expect(branches).toEqual([scenario === 'fresh' ? 'shell' : 'embedded']);
        } else {
          await expect(install).rejects.toMatchObject({ code: 'remote_command_failed',
            message: scenario === 'corrupt' ? expect.stringContaining("This release's download doesn't match its checksum, so nothing was installed.") : expect.stringContaining('exit 41') });
          expect(await readdir(installRoot)).toEqual([]);
          await expect(readFile(boots, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
          expect(branches).toEqual([]);
        }
        if (scenario === 'corrupt') await expect(readFile(extraction, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        else {
          expect(await readFile(extraction, 'utf8')).toMatch(`${installRoot}/bootstrap-extract.`);
          expect((await readFile(join(home, 'private-stage'), 'utf8')).trim()).toBe(dirname(await readFile(extraction, 'utf8')));
        }
        expect(await readdir(join(home, '.happier/bootstrap-staging'))).toEqual([]);
      } finally {
        await fixture.cleanup();
        await rm(home, { recursive: true, force: true });
      }
    });

  it('installs the same binary payload through native file and exec IO without an SSH identity', async () => {
    if (process.platform === 'win32') return;
    const home = await mkdtemp(join(tmpdir(), 'happier-native-home with spaces-'));
    const fixture = await createPayloadRootFixture();
    try {
      const phases: string[] = [];
      const installed = await installRemoteFirstPartyComponentPayload({ componentId: 'happier-cli', onPhase: phase => phases.push(phase) }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          const result = await execFileAsync('/bin/sh', ['-c', remoteCommand], { env: { ...process.env, HOME: home } });
          return { status: 0, stdout: result.stdout, stderr: result.stderr };
        },
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
          await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true });
        },
        preparePayload: async () => ({ componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => {} }),
      });
      expect(installed.binaryPath).toBe('$HOME/.happier/cli/current/happier');
      expect(phases).toEqual(['prepare', 'archive', 'transfer', 'promote']);
      await expect(execFileAsync(join(home, '.happier', 'cli', 'current', 'happier'), [])).resolves.toMatchObject({ stdout: '' });
    } finally {
      await fixture.cleanup();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('installs and promotes an uploaded payload in a remote HOME containing spaces', async () => {
    if (process.platform === 'win32') return; // The remote installer runs on POSIX targets.
    const root = await mkdtemp(join(tmpdir(), 'happier-remote-home-'));
    const home = join(root, 'home with spaces');
    const fixture = await createPayloadRootFixture();
    try {
      await mkdir(home);
      const installed = await installRemoteFirstPartyComponent({
        componentId: 'happier-cli', ssh: { target: 'dev@example.test', auth: 'agent' },
      }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          const result = await execFileAsync('/bin/sh', ['-c', remoteCommand], { cwd: root, env: { ...process.env, HOME: home } });
          return { status: 0, stdout: result.stdout, stderr: result.stderr };
        },
        // SCP is the network boundary; preserve its directory-copy semantics locally.
        copyLocalDirectoryToRemote: async ({ localPath, remotePath }) => {
          await cp(localPath, join(home, remotePath, basename(localPath)), { recursive: true });
        },
        preparePayload: async () => ({
          componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3',
          payloadRoot: fixture.payloadRoot, source: null, cleanup: async () => undefined,
        }),
      });
      expect(installed.binaryPath).toBe('$HOME/.happier/cli/current/happier');
      const binary = join(home, '.happier', 'cli', 'current', 'happier');
      await expect(execFileAsync(binary, [])).resolves.toMatchObject({ stdout: '', stderr: '' });
      expect(await readFile(binary, 'utf8')).toContain('exit 0');
    } finally {
      await fixture.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('forwards cancellation to each remote process boundary', async () => {
    const controller = new AbortController();
    const observedSignals: Array<AbortSignal | undefined> = [];

    await installRemoteFirstPartyComponent(
      {
        componentId: 'happier-cli',
        channel: 'preview',
        ssh: { target: 'dev@example.test', auth: 'agent' },
        strategy: 'remote-self-download',
        signal: controller.signal,
      },
      {
        resolveRemoteReleaseTarget: async ({ signal }) => {
          observedSignals.push(signal);
          return { os: 'linux', arch: 'x64' };
        },
        runRemoteText: async ({ signal }) => {
          observedSignals.push(signal);
          return { status: 0, stdout: '', stderr: '' };
        },
        copyLocalDirectoryToRemote: async () => undefined,
        resolveSelfDownloadInstallPlan: async () => ({
          binaryPath: '$HOME/.happier/happier',
          command: 'install',
          source: 'https://example.test/happier.tar.gz',
          versionId: 'preview-1',
        }),
      },
    );

    expect(observedSignals.length).toBeGreaterThan(0);
    expect(observedSignals.every((signal) => signal === controller.signal)).toBe(true);
  });

  it('uses an scp-safe remote path for staging while keeping $HOME-based paths in remote shell commands', async () => {
    const remoteTextCommands: string[] = [];
    const copiedRemotePaths: string[] = [];
    const fixture = await createPayloadRootFixture();

    try {
      await installRemoteFirstPartyComponent(
        {
          componentId: 'happier-cli',
          channel: 'preview',
          ssh: {
            target: 'dev@example.test',
            auth: 'agent',
          },
        },
        {
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async ({ remoteCommand }) => {
            remoteTextCommands.push(remoteCommand);
            return { status: 0, stdout: '', stderr: '' };
          },
          copyLocalDirectoryToRemote: async ({ remotePath }) => {
            copiedRemotePaths.push(remotePath);
          },
          preparePayload: async () => ({
            componentId: 'happier-cli',
            channel: 'preview',
            versionId: 'preview-1',
            payloadRoot: fixture.payloadRoot,
            source: 'https://example.test/payload.tar.gz',
            cleanup: async () => undefined,
          }),
          now: () => 123,
        },
      );

      expect(copiedRemotePaths).toEqual([
        '.happier/bootstrap-staging/happier-cli-preview-1-123',
      ]);
      expect(remoteTextCommands.some((command) => command.includes('mkdir -p "$HOME"/'))).toBe(true);
      expect(remoteTextCommands.some((command) => command.includes('tar -xf'))).toBe(true);
      expect(remoteTextCommands.some((command) => command.includes('self __install-payload'))).toBe(true);
      expect(remoteTextCommands.some((command) => command.includes('HAPPIER_FIRST_PARTY_INSTALL_HOME="$HOME"/'))).toBe(true);
      expect(remoteTextCommands.some((command) => command.includes('chmod +x'))).toBe(true);
      expect(remoteTextCommands.some((command) => command.includes('bash $HOME/.happier'))).toBe(false);
      expect(remoteTextCommands.some((command) => command.includes('pipefail'))).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('rejects remoteHomeDir values that are unsafe to embed in shell commands', async () => {
    await expect(
      installRemoteFirstPartyComponent(
        {
          componentId: 'happier-cli',
          channel: 'preview',
          ssh: {
            target: 'dev@example.test',
            auth: 'agent',
          },
          remoteHomeDir: '$HOME/.happier; rm -rf /',
        },
        {
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
          copyLocalDirectoryToRemote: async () => undefined,
          preparePayload: async () => ({
            componentId: 'happier-cli',
            channel: 'preview',
            versionId: 'preview-1',
            payloadRoot: '/tmp/payload-root',
            source: 'https://example.test/payload.tar.gz',
            cleanup: async () => undefined,
          }),
          now: () => 123,
        },
      ),
    ).rejects.toThrow(/remote home dir/i);
  });

  it('rejects nonportable CLI version ids before sending a payload', async () => {
    const remoteTextCommands: string[] = [];
    const fixture = await createPayloadRootFixture();

    try {
      await expect(installRemoteFirstPartyComponent(
        {
          componentId: 'happier-cli',
          channel: 'preview',
          ssh: {
            target: 'dev@example.test',
            auth: 'agent',
          },
        },
        {
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async ({ remoteCommand }) => {
            remoteTextCommands.push(remoteCommand);
            return { status: 0, stdout: '', stderr: '' };
          },
          copyLocalDirectoryToRemote: async () => undefined,
          preparePayload: async () => ({
            componentId: 'happier-cli',
            channel: 'preview',
            versionId: "preview-1'break-quote",
            payloadRoot: fixture.payloadRoot,
            source: 'https://example.test/payload.tar.gz',
            cleanup: async () => undefined,
          }),
          now: () => 123,
        },
      )).rejects.toMatchObject({ code: 'FIRST_PARTY_VERSION_ID_INVALID' });
      expect(remoteTextCommands).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });

  it('materializes symlinked payload entries before copying them over scp', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'happier-remote-first-party-payload-'));
    const capturedLocalPaths: string[] = [];

    try {
      const externalTargetPath = join(rootDir, 'external-tool.js');
      const missingTargetPath = join(rootDir, 'missing-tool.js');
      const payloadRoot = join(rootDir, 'payload-root');
      const symlinkPath = join(payloadRoot, 'node_modules', '.bin', 'tool');
      const brokenSymlinkPath = join(payloadRoot, 'node_modules', '.bin', 'tool-broken');

      await writeFile(externalTargetPath, 'console.log("tool")\n', 'utf8');
      await mkdir(join(payloadRoot, 'node_modules', '.bin'), { recursive: true });
      await writeFile(join(payloadRoot, 'happier'), '#!/usr/bin/env bash\nexit 0\n', 'utf8');
      await symlink(externalTargetPath, symlinkPath);
      await symlink(missingTargetPath, brokenSymlinkPath);

      await installRemoteFirstPartyComponent(
        {
          componentId: 'happier-cli',
          channel: 'preview',
          ssh: {
            target: 'dev@example.test',
            auth: 'agent',
          },
        },
        {
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
          copyLocalDirectoryToRemote: async ({ localPath }) => {
            capturedLocalPaths.push(localPath);
            const stageEntries = await lstat(localPath);
            expect(stageEntries.isDirectory()).toBe(true);
            const archivePath = join(localPath, 'payload-root.tar.gz');
            const extracted = await extractTarFixture({ archivePath });
            try {
              const copiedSymlinkPath = join(extracted.extractRoot, 'payload-root', 'node_modules', '.bin', 'tool');
              const copiedBrokenSymlinkPath = join(extracted.extractRoot, 'payload-root', 'node_modules', '.bin', 'tool-broken');
              expect((await lstat(copiedSymlinkPath)).isSymbolicLink()).toBe(false);
              expect(await readFile(copiedSymlinkPath, 'utf8')).toBe('console.log("tool")\n');
              await expect(lstat(copiedBrokenSymlinkPath)).rejects.toThrow();
            } finally {
              await extracted.cleanup();
            }
          },
          preparePayload: async () => ({
            componentId: 'happier-cli',
            channel: 'preview',
            versionId: 'preview-1',
            payloadRoot,
            source: 'https://example.test/payload.tar.gz',
            cleanup: async () => undefined,
          }),
          now: () => 123,
        },
      );

      expect(capturedLocalPaths).toHaveLength(1);
      expect(capturedLocalPaths[0]).not.toBe(payloadRoot);
      await expect(lstat(capturedLocalPaths[0]!)).rejects.toThrow();
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('drops dangling payload symlinks before copying them over scp', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'happier-remote-first-party-dangling-'));
    const capturedLocalPaths: string[] = [];

    try {
      const payloadRoot = join(rootDir, 'payload-root');
      const symlinkPath = join(payloadRoot, 'node_modules', '.bin', 'tool');

      await mkdir(join(payloadRoot, 'node_modules', '.bin'), { recursive: true });
      await writeFile(join(payloadRoot, 'happier'), '#!/usr/bin/env bash\nexit 0\n', 'utf8');
      await symlink('../missing-tool.js', symlinkPath);

      await installRemoteFirstPartyComponent(
        {
          componentId: 'happier-cli',
          channel: 'preview',
          ssh: {
            target: 'dev@example.test',
            auth: 'agent',
          },
        },
        {
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
          copyLocalDirectoryToRemote: async ({ localPath }) => {
            capturedLocalPaths.push(localPath);
            const extracted = await extractTarFixture({ archivePath: join(localPath, 'payload-root.tar.gz') });
            try {
              await expect(lstat(join(extracted.extractRoot, 'payload-root', 'node_modules', '.bin', 'tool'))).rejects.toThrow();
            } finally {
              await extracted.cleanup();
            }
          },
          preparePayload: async () => ({
            componentId: 'happier-cli',
            channel: 'preview',
            versionId: 'preview-1',
            payloadRoot,
            source: 'https://example.test/payload.tar.gz',
            cleanup: async () => undefined,
          }),
          now: () => 123,
        },
      );

      expect(capturedLocalPaths).toHaveLength(1);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('can install through the shared remote self-download strategy without staging a local payload', async () => {
    const remoteTextCommands: string[] = [];
    const copiedRemotePaths: string[] = [];

    const result = await installRemoteFirstPartyComponent(
      {
        componentId: 'happier-cli',
        channel: 'preview',
        ssh: {
          target: 'dev@example.test',
          auth: 'agent',
        },
        strategy: 'remote-self-download',
      },
      {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async ({ remoteCommand }) => {
          remoteTextCommands.push(remoteCommand);
          return { status: 0, stdout: '', stderr: '' };
        },
        copyLocalDirectoryToRemote: async ({ remotePath }) => {
          copiedRemotePaths.push(remotePath);
        },
        resolveSelfDownloadInstallPlan: async ({ componentId, channel, os, arch }) => ({
          binaryPath: `$HOME/.happier/${componentId}/${channel}/${os}/${arch}/happier`,
          command: 'verified self-download install command',
          source: 'https://example.test/happier.tar.gz',
          versionId: 'preview-1',
        }),
      },
    );

    expect(result).toEqual({
      binaryPath: '$HOME/.happier/happier-cli/preview/linux/x64/happier',
      versionId: 'preview-1',
      source: 'https://example.test/happier.tar.gz',
    });
    expect(remoteTextCommands).toContain('verified self-download install command');
    expect(copiedRemotePaths).toEqual([]);
  });
});
