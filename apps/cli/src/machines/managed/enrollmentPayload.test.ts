import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { GuestCliIdentityV1Schema } from '@happier-dev/protocol/features';
import type { ManagedNativePayloadInstallation } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { installManagedNativePayload } from './enrollmentPayload';

const execFileAsync = promisify(execFile);

it.skipIf(process.platform === 'win32')('retires guest download staging after an enrollment exec loses its reply to cancellation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-enrollment-cleanup-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const tools = join(root, 'tools');
  await mkdir(tools);
  await writeFile(join(tools, 'curl'), '#!/bin/sh\nprintf archive\n', { mode: 0o755 });
  const cancellation = new AbortController();
  const installHome = join(root, '.happier');
  const uploads = async () => (await readdir(installHome)).filter(name => name.startsWith('bootstrap-upload.'));
  const nativeExec: ManagedNativePayloadInstallation['exec'] = async ({ command, signal }) => {
    // Managed native invocation inherits the operation signal absent an explicit override.
    (signal ?? cancellation.signal).throwIfAborted();
    const result = await execFileAsync('/bin/sh', ['-c', command], {
      env: { ...process.env, HOME: root, PATH: `${tools}:${process.env.PATH}` },
    });
    if (command.includes('curl -q')) {
      expect(await uploads()).toHaveLength(1);
      cancellation.abort();
      cancellation.signal.throwIfAborted();
    }
    return { status: 0, ...result };
  };
  const install = installManagedNativePayload({
    channel: 'stable', signal: cancellation.signal, homeUrl: 'https://home.example.test',
    os: 'linux', arch: 'x64', home: root, dedicatedIdentity: false, resource: {},
    exec: nativeExec, bootstrapExec: nativeExec, cleanupExec: nativeExec,
    putFile: async () => { throw new Error('Cancellation must never lead to a file upload'); },
    guestCli: GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'stable', payloads: [
      { target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: '/payload.tar.gz' },
    ] }),
  });
  await expect(install).rejects.toMatchObject({ name: 'AbortError' });
  expect(await uploads()).toEqual([]);
});
