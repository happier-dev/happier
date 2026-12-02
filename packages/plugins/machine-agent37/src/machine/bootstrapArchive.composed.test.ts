import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createManagedNativeBootstrapIO } from '../../../../cli-common/src/machines/managed/nativeBootstrap.js';
import { deliverManagedNativeArchive } from '../../../../cli-common/src/machines/managed/nativeFileDelivery.js';
import { installRemoteFirstPartyComponentPayload } from '../../../../cli-common/src/systemTasks/kinds/remoteFirstPartyPayloadInstaller.js';
import { safeBashSingleQuote } from '../../../../cli-common/src/ssh/shellQuote.js';
import { createCliPayloadFixture } from '../../../../cli-common/src/systemTasks/testkit/createCliPayloadFixture.js';
import { createAgent37NativeClient } from './nativeClient.js';

const run = promisify(execFile);
const homeUrl = 'https://admitted-home.example';
const archiveUrl = '/v1/runtime/guest-cli/payloads/linux/x64';
const resource = { instanceId: 'ab12cd34ef', managedId: 'f41', kind: 'default' as const, size: '2-4' as const, region: 'us' as const };

describe.runIf(process.platform === 'linux')('managed CLI archive over Agent37', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['upload control', 'direct pull', 'unreachable', 'mismatch', 'cancel'] as const)('%s', async scenario => {
    const root = await mkdtemp(join(tmpdir(), 'happier-cloud-archive-'));
    const fixture = await createCliPayloadFixture();
    try {
      const guestHome = join(root, 'guest');
      const tools = join(root, 'tools');
      const archive = join(root, 'archive.tar.gz');
      const pullLog = join(root, 'fetches');
      const controller = new AbortController();
      const cancelled = new Error('transfer interrupted');
      await mkdir(guestHome);
      await mkdir(tools);
      await writeFile(join(fixture.payloadRoot, 'package.json'), '{"name":"@happier-dev/cli","version":"0.3.0"}');
      await writeFile(join(fixture.payloadRoot, 'large-fixture'), randomBytes(2 * 1024 * 1024));
      await run('tar', ['-czf', archive, '-C', dirname(fixture.payloadRoot), basename(fixture.payloadRoot)]);
      const bytes = await readFile(archive);
      const digest = createHash('sha256').update(bytes).digest('hex');
      // Keep guest shell, file IO, extraction and promotion real. curl supplies
      // the guest network boundary without a real Home or a paid sandbox.
      await writeFile(join(tools, 'curl'), [
        '#!/bin/sh',
        'for last do :; done',
        'test "$last" = "$F41_URL" || exit 99',
        'printf "fetch\\n" >> "$F41_PULL_LOG"',
        'test "$F41_SCENARIO" != unreachable || exit 6',
        'test "$F41_SCENARIO" != cancel || { head -c 1024 "$F41_ARCHIVE"; exit 18; }',
        'cat "$F41_ARCHIVE"',
        'test "$F41_SCENARIO" != mismatch || printf corrupt',
      ].join('\n'), { mode: 0o700 });
      const tar = (await run('sh', ['-c', 'command -v tar'])).stdout.trim();
      const tarLog = join(root, 'extracted');
      await writeFile(join(tools, 'tar'), [
        '#!/bin/sh', 'touch "$F41_TAR_LOG"', `exec "${tar}" "$@"`,
      ].join('\n'), { mode: 0o700 });

      let hostGets = 0;
      let putFiles = 0;
      let chunkPosts = 0;
      let execPosts = 0;
      vi.stubGlobal('fetch', async (url: string) => {
        expect(url).toBe(homeUrl + archiveUrl);
        hostGets++;
        return new Response(new Uint8Array(bytes));
      });

      const provider: typeof fetch = async (input, init) => {
        const http = new Request(input, init);
        expect(new URL(http.url).pathname).toBe('/v1/instances/ab12cd34ef/exec');
        execPosts++;
        const { command } = await http.json() as { command: string };
        if (command.startsWith("printf '%s' '")) chunkPosts++;
        const result = await run('sh', ['-c', command], { env: {
          ...process.env, HOME: guestHome, PATH: `${tools}:${process.env.PATH}`, F41_URL: homeUrl + archiveUrl,
          F41_ARCHIVE: archive, F41_PULL_LOG: pullLog, F41_SCENARIO: scenario, F41_TAR_LOG: tarLog,
        } }).then(
          value => ({ exit_code: 0, ...value }),
          error => ({ exit_code: error.code, stdout: error.stdout, stderr: error.stderr }),
        );
        if (scenario === 'cancel' && command.includes('curl -q')) {
          const stage = (await readdir(join(guestHome, '.happier'))).find(name => name.startsWith('bootstrap-upload.'));
          const partial = join(guestHome, '.happier', stage!, 'archive');
          expect((await stat(dirname(partial))).mode & 0o777).toBe(0o700);
          expect(await readFile(partial)).toEqual(bytes.subarray(0, 1024));
          controller.abort(cancelled);
          controller.signal.throwIfAborted();
        }
        return Response.json({ ...result, truncated: false });
      };
      const io = createManagedNativeBootstrapIO({ resource: { value: resource } }, async (role, body, options) => {
        const client = createAgent37NativeClient(provider, options?.signal ?? new AbortController().signal, 0);
        if (role === 'exec') return client.exec(body as Parameters<typeof client.exec>[0]);
        if (role !== 'putFile') throw new Error('Unexpected native role');
        putFiles++;
        return client.putFile(body as Parameters<typeof client.putFile>[0]);
      });
      const install = installRemoteFirstPartyComponentPayload({
        componentId: 'happier-cli', channel: 'stable', requireHomePayload: true, homeUrl, signal: controller.signal,
        preferGuestHomeArchiveDownload: scenario !== 'upload control',
        guestCli: { source: 'home-payload', line: '0.3', channel: 'stable',
          payloads: [{ target: { os: 'linux', arch: 'x64' }, url: archiveUrl, sha256: digest }] },
      }, {
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: request => io.exec({ command: request.remoteCommand, signal: request.signal }),
        cleanupRemoteText: command => io.exec({ command }),
        copyLocalDirectoryToRemote: async request => {
          const directory = join(request.remotePath, basename(request.localPath));
          const stage = await io.exec({ command: `mkdir -m 700 ${safeBashSingleQuote(directory)}`, signal: request.signal });
          expect(stage.status).toBe(0);
          const payload = await readFile(join(request.localPath, 'archive'));
          async function* chunks() { yield payload; }
          await deliverManagedNativeArchive({ chunks: chunks(), totalBytes: payload.length, guestPath: join(directory, 'archive'),
            resource, signal: request.signal }, io);
        },
      });
      if (scenario === 'cancel') await expect(install).rejects.toBe(cancelled);
      else if (scenario === 'mismatch') await expect(install).rejects.toMatchObject({ code: 'remote_command_failed' });
      else {
        await install;
        expect(await readFile(join(guestHome, '.happier/cli/current.version'), 'utf8')).toBe(`local-${digest}\n`);
      }
      const copied = scenario === 'upload control' || scenario === 'unreachable';
      const pulls = (await readFile(pullLog, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length;
      expect({ hostGets, putFiles, chunkPosts, pulls }).toEqual({
        hostGets: Number(copied), putFiles: Number(copied), chunkPosts: copied ? 22 : 0, pulls: Number(scenario !== 'upload control'),
      });
      if (scenario === 'upload control' || scenario === 'direct pull') {
        expect(execPosts).toBe(scenario === 'upload control' ? 51 : 15);
      }
      if (scenario === 'cancel' || scenario === 'mismatch') {
        await expect(access(join(guestHome, '.happier/cli/current'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(access(tarLog)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      expect((await readdir(join(guestHome, '.happier'))).filter(name => name.startsWith('bootstrap-'))).toEqual([]);
    } finally {
      await fixture.cleanup();
      await rm(root, { force: true, recursive: true });
    }
  });
});
