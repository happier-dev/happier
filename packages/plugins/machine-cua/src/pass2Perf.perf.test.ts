import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createCuaNativeClient } from './machine/nativeClient.js';
import { createCuaLocalSpace } from './machine/localSpace.js';
import { createCuaByoc } from './machine/byoc.js';
import { remoteNative } from './machine/remoteConnection.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

const okResult = (stdout = ''): PluginProcessResult => ({
  termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
  stdout: new TextEncoder().encode(stdout),
  stderr: new Uint8Array(),
  stdoutTruncated: false,
  stderrTruncated: false,
});

describe('machine-cua Pass 2 perf cost contracts', () => {
  it('batches mkdir, bounds(6) uploads, and reuses private directory in prepareGuest()', async () => {
    let totalSpawns = 0;
    let inFlightCp = 0;
    let cpPeak = 0;
    let mkdirCalls = 0;
    let mktempCalls = 0;

    const native = createCuaNativeClient({
      executable: '/usr/bin/cua',
      exec: {
        run: async ({ args }) => {
          totalSpawns++;
          if (args.includes('shell')) {
            const cmd = args[args.length - 1] ?? '';
            if (cmd.startsWith('mktemp -d')) {
              mktempCalls++;
              return okResult(`/tmp/happier-cua.dir${mktempCalls}\n`);
            }
            if (cmd.startsWith('mkdir -p')) mkdirCalls++;
            return okResult('');
          }
          if (args.includes('cp')) {
            inFlightCp++;
            cpPeak = Math.max(cpPeak, inFlightCp);
            await tick();
            inFlightCp--;
            const src = args[args.indexOf('cp') + 1]!;
            const bytes = await readFile(src);
            return okResult(JSON.stringify({ direction: 'upload', size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }));
          }
          return okResult('{}');
        },
      },
    });

    const files = Array.from({ length: 8 }, (_, i) => ({
      path: `${i < 4 ? 'bin' : 'lib'}/file-${i}.js`,
      contentsBase64: Buffer.from(`payload-${i}`).toString('base64'),
    }));
    await native.prepareGuest('local:vm-1', {
      identity: 'public:test', versionId: 'v1', binaryPath: '/opt/happier/bin/happier',
      installScript: 'mkdir -p /opt/happier/bin && cp bin/file-0.js /opt/happier/bin/happier',
      files,
    }, 'echo hi');
    expect(mktempCalls).toBe(1);
    expect(mkdirCalls).toBe(1);
    expect(cpPeak).toBeGreaterThanOrEqual(4);
    expect(cpPeak).toBeLessThanOrEqual(6);
    expect(totalSpawns).toBeLessThanOrEqual(13);
  });

  it('overlaps dual CLI reads in localSpace.inspect(), byoc.inspect(), and remoteNative()', async () => {
    let inFlightSpace = 0;
    let spacePeak = 0;
    const spaceNative = createCuaNativeClient({
      executable: '/usr/bin/cua',
      exec: {
        run: async ({ args }) => {
          inFlightSpace++;
          spacePeak = Math.max(spacePeak, inFlightSpace);
          await tick();
          inFlightSpace--;
          if (args.includes('info')) {
            return okResult(JSON.stringify({ id: 'local:vm-1', name: 'vm-1', location: 'local', runtime_type: 'qemu', state: 'running', image: null, ephemeral: false }));
          }
          return okResult(JSON.stringify({ spaces: [{ id: 'local:vm-1', provider: 'local', image: 'ubuntu:24.04' }] }));
        },
      },
    });
    const space = createCuaLocalSpace(spaceNative);
    await space.inspect({ kind: 'space', runtimeId: 'qemu', spaceId: 'local:vm-1', sandboxId: 'local:vm-1' });
    expect(spacePeak).toBe(2);

    let inFlightByoc = 0;
    let byocPeak = 0;
    const byocNative = createCuaNativeClient({
      executable: '/usr/bin/cua',
      exec: {
        run: async ({ args }) => {
          inFlightByoc++;
          byocPeak = Math.max(byocPeak, inFlightByoc);
          await tick();
          inFlightByoc--;
          if (args.includes('status')) {
            return okResult(JSON.stringify({
              providers: [],
              resources: [{ provider: 'aws', sandbox: 'aws:vm-1', type: 'instance', id: 'i-1', machine: '', region: 'us-east-1', state: 'running', expires: '', expired: false }],
            }));
          }
          return okResult(JSON.stringify({
            id: 'aws:vm-1', name: 'vm-1', location: 'aws', status: 'running', state: 'running', image: 'img', ephemeral: false,
            expires_at: null, provider_details: { provider: 'aws', id: 'i-1' },
          }));
        },
      },
    });
    const byoc = createCuaByoc(byocNative);
    const obs = await byoc.inspect({ cloud: 'aws', nativeResourceId: 'i-1', sandboxId: 'aws:vm-1', ownedAttachmentIds: [] });
    expect(obs.existence).toBe('present');
    expect(byocPeak).toBe(2);

    let inFlightRemote = 0;
    let remotePeak = 0;
    const ctx = {
      signal: new AbortController().signal,
      services: {
        connectedAccounts: {
          materialize: async (purpose: string) => {
            inFlightRemote++;
            remotePeak = Math.max(remotePeak, inFlightRemote);
            await tick();
            inFlightRemote--;
            return purpose === 'cua-account'
              ? { kind: 'environment', env: { CUA_HOME: '/tmp/cua', CUA_CREDENTIAL_STORE: 'file' } }
              : { kind: 'environment', env: { CUA_HOME: '/tmp/cua' } };
          },
        },
        managedServices: {
          dependencies: {
            status: async () => {
              inFlightRemote++;
              remotePeak = Math.max(remotePeak, inFlightRemote);
              await tick();
              inFlightRemote--;
              return { state: 'ready', executable: { kind: 'managedDependency', id: { pluginId: 'happier.machine.cua', localId: 'cua-cli' } } };
            },
          },
        },
        exec: { run: async () => okResult('') },
      },
    } as unknown as PluginInvocationContext;
    await remoteNative(ctx);
    expect(remotePeak).toBe(3);
  });
});
