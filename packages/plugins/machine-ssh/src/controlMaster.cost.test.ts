import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginExecSpawnRequest, PluginProcessHandle } from '@happier-dev/plugin-sdk/exec';
import { MANAGED_NATIVE_GUEST_PLATFORM_COMMAND } from '@happier-dev/plugin-sdk/machine-provisioners/ssh';
import * as transport from './transport.js';

const { inspectSsh, putSshFile, runSshExec, streamSsh } = transport;

type ControlMasterOptionMap = {
  controlMaster?: string;
  controlPath?: string;
  controlPersist?: string;
};

function parseControlOptions(args: readonly string[] | undefined): ControlMasterOptionMap {
  const parsed: ControlMasterOptionMap = {};
  if (!args) return parsed;
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] !== '-o') continue;
    const option = args[i + 1] ?? '';
    if (option.startsWith('ControlMaster=')) parsed.controlMaster = option.slice('ControlMaster='.length);
    if (option.startsWith('ControlPath=')) parsed.controlPath = option.slice('ControlPath='.length);
    if (option.startsWith('ControlPersist=')) parsed.controlPersist = option.slice('ControlPersist='.length);
  }
  return parsed;
}

afterEach(async () => {
  if ('closeSshControlMasters' in transport && typeof transport.closeSshControlMasters === 'function') {
    await (transport.closeSshControlMasters as () => Promise<void>)();
  }
});

describe.skipIf(process.platform === 'win32')('machine-ssh ControlMaster multiplexing cost contract (W46-D)', () => {
  it('reuses one scoped ControlMaster socket across repeated inspect, exec, and scp calls (N -> 1 handshakes) while keeping streamSsh dedicated and cleaning 0700 temp dir', async () => {
    const activeMasters = new Set<string>();
    const observedControlPaths = new Set<string>();
    let handshakes = 0;
    let streamUsedControlMaster = false;
    let currentCredential = 'fixture-ssh-secret-v1';
    let failMaterialize = false;

    const recordInvocation = (request: PluginExecSpawnRequest, isStream = false) => {
      const opts = parseControlOptions(request.args);
      if (isStream) {
        if (opts.controlMaster || opts.controlPath) streamUsedControlMaster = true;
        handshakes++;
        return;
      }
      if (opts.controlMaster === 'auto' && opts.controlPath && opts.controlPath !== 'none') {
        observedControlPaths.add(opts.controlPath);
        if (!activeMasters.has(opts.controlPath)) {
          activeMasters.add(opts.controlPath);
          handshakes++;
        }
      } else {
        handshakes++;
      }
    };

    const makeContext = () => ({
      invokedAtMs: 1_800_000_000_000,
      signal: new AbortController().signal,
      services: {
        machineProvisioners: {
          materializeBootstrapCredential: async () => {
            if (failMaterialize) throw new PluginError({ code: 'credential_unavailable' });
            const bytes = new TextEncoder().encode(JSON.stringify({
              v: 1, target: 'guest@mux.example.test', port: 2222,
              knownHostsPath: '/qa/known_hosts', authMode: 'password', credential: currentCredential,
            }));
            return { kind: 'bytes' as const, bytes, async dispose() { bytes.fill(0); } };
          },
        },
        exec: {
          systemTools: {
            resolve: async ({ toolId }: { toolId: string }) => ({ executable: `/usr/bin/${toolId}` }),
          },
          run: async (request: PluginExecSpawnRequest) => {
            recordInvocation(request);
            return {
              stdout: Buffer.from('%OS%\nLinux\nx86_64\n/home/guest\n'),
              stderr: Buffer.alloc(0),
              stdoutTruncated: false,
              stderrTruncated: false,
              termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
            };
          },
          spawn: async (request: PluginExecSpawnRequest, options?: { outputDelivery?: string }) => {
            recordInvocation(request, options?.outputDelivery === 'invocation');
            const result = {
              stdout: Buffer.from('ok\n'),
              stderr: Buffer.alloc(0),
              stdoutTruncated: false,
              stderrTruncated: false,
              termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
            };
            return {
              write: async () => {},
              closeStdin: async () => {},
              wait: async () => result,
              waitForExit: async () => result.termination,
              onOutput: () => ({ [Symbol.dispose]() {} }),
              dispose: async () => {},
            } as unknown as PluginProcessHandle;
          },
        },
      },
    }) as unknown as PluginInvocationContext;

    // 8 finite setup commands against the same remote host: before = 8 handshakes, after = 1.
    await inspectSsh({ resource: { remoteHostId: 'host-mux-1' } }, makeContext());
    await runSshExec({ resource: { remoteHostId: 'host-mux-1' }, argv: ['sh', '-c', MANAGED_NATIVE_GUEST_PLATFORM_COMMAND], allowWake: false }, makeContext());
    await runSshExec({ resource: { remoteHostId: 'host-mux-1' }, argv: ['id', '-u'], allowWake: false }, makeContext());
    await putSshFile({ resource: { remoteHostId: 'host-mux-1' }, guestPath: '/tmp/a', bytesBase64: 'QQ==', mode: 0o600 }, makeContext());
    await putSshFile({ resource: { remoteHostId: 'host-mux-1' }, guestPath: '/tmp/b', bytesBase64: 'Qg==', mode: 0o600 }, makeContext());
    await runSshExec({ resource: { remoteHostId: 'host-mux-1' }, argv: ['chmod', '600', '/tmp/a'], allowWake: false }, makeContext());
    await runSshExec({ resource: { remoteHostId: 'host-mux-1' }, argv: ['true'], allowWake: false }, makeContext());
    await inspectSsh({ resource: { remoteHostId: 'host-mux-1' } }, makeContext());

    expect(handshakes).toBe(1);
    expect(observedControlPaths.size).toBe(1);
    const firstSocket = [...observedControlPaths][0]!;
    expect(Buffer.byteLength(firstSocket, 'utf8')).toBeLessThanOrEqual(86);
    expect(firstSocket).not.toContain(currentCredential);
    const firstDir = dirname(firstSocket);
    expect((await stat(firstDir)).mode & 0o777).toBe(0o700);

    // streamSsh stays dedicated (does not join the shared mux master).
    await streamSsh({ resource: { remoteHostId: 'host-mux-1' }, argv: ['sh', '-c', 'true'] }, makeContext());
    expect(streamUsedControlMaster).toBe(false);

    // Credential rotation allocates a fresh socket and removes the previous 0700 control dir.
    currentCredential = 'fixture-ssh-secret-v2';
    await runSshExec({ resource: { remoteHostId: 'host-mux-1' }, argv: ['true'], allowWake: false }, makeContext());
    expect(observedControlPaths.size).toBe(2);
    await expect(stat(firstDir)).rejects.toMatchObject({ code: 'ENOENT' });

    // Credential refusal immediately evicts and removes the active 0700 control dir.
    const secondSocket = [...observedControlPaths][1]!;
    const secondDir = dirname(secondSocket);
    expect((await stat(secondDir)).mode & 0o777).toBe(0o700);
    failMaterialize = true;
    await expect(runSshExec({ resource: { remoteHostId: 'host-mux-1' }, argv: ['true'], allowWake: false }, makeContext()))
      .rejects.toMatchObject({ code: 'credential_unavailable' });
    await expect(stat(secondDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('falls back cleanly when ControlMaster is unsupported by OpenSSH and disables it for subsequent calls', async () => {
    const recordedArgs: Array<readonly string[]> = [];
    let controlDirSeen: string | undefined;

    const makeContext = () => ({
      invokedAtMs: 1_800_000_000_000,
      signal: new AbortController().signal,
      services: {
        machineProvisioners: {
          materializeBootstrapCredential: async () => {
            const bytes = new TextEncoder().encode(JSON.stringify({
              v: 1, target: 'guest@legacy-ssh.example.test', port: 22,
              knownHostsPath: '/qa/known_hosts', authMode: 'password', credential: 'legacy-pw',
            }));
            return { kind: 'bytes' as const, bytes, async dispose() { bytes.fill(0); } };
          },
        },
        exec: {
          systemTools: {
            resolve: async ({ toolId }: { toolId: string }) => ({ executable: `/usr/bin/${toolId}` }),
          },
          run: async (request: PluginExecSpawnRequest) => {
            recordedArgs.push([...(request.args ?? [])]);
            const opts = parseControlOptions(request.args);
            if (opts.controlPath) {
              controlDirSeen = dirname(opts.controlPath);
              return {
                stdout: Buffer.alloc(0),
                stderr: Buffer.from('command-line line 0: Bad configuration option: controlmaster\n'),
                stdoutTruncated: false,
                stderrTruncated: false,
                termination: { observed: { kind: 'exit' as const, exitCode: 255 }, requestedBy: { kind: 'none' as const } },
              };
            }
            return {
              stdout: Buffer.from('fallback-ok\n'),
              stderr: Buffer.alloc(0),
              stdoutTruncated: false,
              stderrTruncated: false,
              termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
            };
          },
        },
      },
    }) as unknown as PluginInvocationContext;

    const first = await inspectSsh({ resource: { remoteHostId: 'host-legacy-1' } }, makeContext());
    expect(first).toMatchObject({ availability: 'present', power: 'running' });
    // The safe probe retries directly and remembers that mux is unsupported.
    expect(recordedArgs).toHaveLength(2);
    expect(parseControlOptions(recordedArgs[0]).controlMaster).toBe('auto');
    expect(parseControlOptions(recordedArgs[1]).controlMaster).toBeUndefined();
    expect(controlDirSeen).toBeTruthy();
    await expect(stat(controlDirSeen!)).rejects.toMatchObject({ code: 'ENOENT' });

    // Call 2 skips ControlMaster immediately (1 attempt, 0 mux flags).
    await runSshExec({ resource: { remoteHostId: 'host-legacy-1' }, argv: ['echo', 'again'], allowWake: false }, makeContext());
    expect(recordedArgs).toHaveLength(3);
    expect(parseControlOptions(recordedArgs[2]).controlMaster).toBeUndefined();
  });

  it('returns the original guest result without repeating its side effect after exit 255', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-ssh-exec-'));
    const executable = join(directory, 'ssh');
    const effects = join(directory, 'effects');
    const diagnostic = 'nested ssh: ControlPath failed\n';
    try {
      // The SSH process boundary forwards the guest shell's output and status.
      await writeFile(executable, '#!/bin/sh\nfor last do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o700 });
      const context = {
        signal: new AbortController().signal,
        services: {
          machineProvisioners: {
            materializeBootstrapCredential: async () => ({
              kind: 'bytes' as const,
              bytes: Buffer.from(JSON.stringify({
                v: 1, target: 'guest@exec.example.test', knownHostsPath: '/qa/known_hosts',
                authMode: 'password', credential: 'fixture-password',
              })),
              async dispose() { this.bytes.fill(0); },
            }),
          },
          exec: {
            systemTools: { resolve: async () => ({ executable }) },
            run: async (request: PluginExecSpawnRequest) => {
              const process = spawnSync(executable, request.args);
              if (process.error) throw process.error;
              return {
                stdout: process.stdout, stderr: process.stderr, stdoutTruncated: false, stderrTruncated: false,
                termination: { observed: { kind: 'exit' as const, exitCode: process.status }, requestedBy: { kind: 'none' as const } },
              };
            },
          },
        },
      } as unknown as PluginInvocationContext;
      const result = await runSshExec({
        resource: { remoteHostId: 'host-exec-255' }, allowWake: false,
        argv: ['sh', '-c', 'echo saved >> "$1"; echo guest-output; echo "nested ssh: ControlPath failed" >&2; exit 255', 'sh', effects],
      }, context);
      expect(await readFile(effects, 'utf8')).toBe('saved\n');
      expect(result).toMatchObject({
        termination: { observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } },
        stdoutBase64: Buffer.from('guest-output\n').toString('base64'),
        stderrBase64: Buffer.from(diagnostic).toString('base64'),
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('sends -O exit when closing a live socket and removes all 0700 control directories on closeSshControlMasters', async () => {
    let socketPathSeen: string | undefined;
    const exitCalls: Array<readonly string[]> = [];

    const context = {
      invokedAtMs: 1_800_000_000_000,
      signal: new AbortController().signal,
      services: {
        machineProvisioners: {
          materializeBootstrapCredential: async () => {
            const bytes = new TextEncoder().encode(JSON.stringify({
              v: 1, target: 'guest@close.example.test', port: 22,
              knownHostsPath: '/qa/known_hosts', authMode: 'password', credential: 'close-pw',
            }));
            return { kind: 'bytes' as const, bytes, async dispose() { bytes.fill(0); } };
          },
        },
        exec: {
          systemTools: {
            resolve: async ({ toolId }: { toolId: string }) => ({ executable: `/usr/bin/${toolId}` }),
          },
          run: async (request: PluginExecSpawnRequest) => {
            const opts = parseControlOptions(request.args);
            if (request.args?.includes('-O')) {
              exitCalls.push([...(request.args ?? [])]);
            } else if (opts.controlPath) {
              socketPathSeen = opts.controlPath;
              // Simulate OpenSSH creating the live control socket file inside the 0700 dir.
              await writeFile(opts.controlPath, '');
            }
            return {
              stdout: Buffer.from('ok\n'),
              stderr: Buffer.alloc(0),
              stdoutTruncated: false,
              stderrTruncated: false,
              termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
            };
          },
        },
      },
    } as unknown as PluginInvocationContext;

    await inspectSsh({ resource: { remoteHostId: 'host-close-1' } }, context);
    expect(socketPathSeen).toBeTruthy();
    const controlDir = dirname(socketPathSeen!);
    expect((await stat(controlDir)).mode & 0o777).toBe(0o700);

    expect('closeSshControlMasters' in transport).toBe(true);
    await (transport as { closeSshControlMasters: (ctx?: PluginInvocationContext) => Promise<void> }).closeSshControlMasters(context);
    expect(exitCalls).toHaveLength(1);
    expect(exitCalls[0]).toEqual(expect.arrayContaining(['-O', 'exit', `ControlPath=${socketPathSeen}`, 'guest@close.example.test']));
    await expect(stat(controlDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
