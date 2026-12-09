import { describe, expect, it } from 'vitest';
import type { PluginApi, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { ManagedDependencyStatus } from '@happier-dev/plugin-sdk/managed-services';
import { LUME_PLUGIN } from '../manifest.js';
import { createLumeNativeClient } from './nativeClient.js';
import { withLumeSshGuest, type LumeSshHost } from './sshGuest.js';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 15));

describe('machine-lume Pass 3 performance cost contracts', () => {
  it('check action overlaps ssh-keyscan tool resolution and lume-cli dependency status concurrently (peak 1 -> 2)', async () => {
    const actions = new Map<string, ActionHandler>();
    await LUME_PLUGIN.activate({
      actions: {
        register(id: string, handler: ActionHandler) {
          actions.set(id, handler);
          return { dispose() {} };
        },
      },
    } as unknown as PluginApi);

    let inFlight = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const barrier = () => new Promise<void>((resolve) => {
      gates.push(resolve);
      if (gates.length === 2) {
        for (const release of gates.splice(0)) release();
      }
    });

    const context = {
      signal: new AbortController().signal,
      invokedAtMs: 1000,
      services: {
        exec: {
          systemTools: {
            resolve: async ({ toolId }: { toolId: string }) => {
              inFlight += 1;
              peak = Math.max(peak, inFlight);
              try {
                await Promise.race([barrier(), tick()]);
                return {
                  executable: { kind: 'systemTool', id: { pluginId: LUME_PLUGIN.manifest.id, localId: toolId } },
                  executablePath: `/usr/bin/${toolId}`,
                };
              } finally {
                inFlight -= 1;
              }
            },
          },
          run: async () => ({
            termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
            stdout: new Uint8Array(),
            stderr: new Uint8Array(),
            stdoutTruncated: false,
            stderrTruncated: false,
          }),
        },
        http: {
          request: async (input: { url: string }) => {
            const path = new URL(input.url).pathname;
            const payload = path === '/lume/host/status'
              ? { version: '0.6.1' }
              : path === '/lume/config'
                ? { cachingEnabled: true }
                : [];
            return {
              status: 200,
              finalUrl: input.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify(payload)),
            };
          },
        },
        logger: { warn: () => {} },
        managedServices: {
          dependencies: {
            status: async (): Promise<ManagedDependencyStatus> => {
              inFlight += 1;
              peak = Math.max(peak, inFlight);
              try {
                await Promise.race([barrier(), tick()]);
                return {
                  state: 'ready',
                  id: 'lume-cli',
                  version: '0.6.1',
                  sourceId: 'system',
                  executable: { kind: 'managedDependency', id: { pluginId: LUME_PLUGIN.manifest.id, localId: 'lume-cli' } },
                };
              } finally {
                inFlight -= 1;
              }
            },
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const result = await actions.get('check')!({}, context);
    expect(result).toMatchObject({ available: true });
    expect(peak).toBe(2);

    // Preserve refusal precedence: when ssh-keyscan fails AND lume is missing, ssh-keyscan error stays authoritative and HTTP is untouched.
    let httpCallsOnFailure = 0;
    const failingContext = {
      ...context,
      services: {
        ...context.services,
        http: {
          request: async () => {
            httpCallsOnFailure += 1;
            throw new Error('unexpected HTTP');
          },
        },
        exec: {
          ...context.services.exec,
          systemTools: {
            resolve: async () => {
              throw Object.assign(new Error('missing keyscan'), { code: 'provider_unavailable' });
            },
          },
        },
        managedServices: {
          dependencies: {
            status: async (): Promise<ManagedDependencyStatus> => ({ state: 'missing', id: 'lume-cli', supported: true }),
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const failedResult = await actions.get('check')!({}, failingContext);
    expect(failedResult).toMatchObject({ available: false, code: 'provider_unavailable' });
    expect(httpCallsOnFailure).toBe(0);
  });

  it('withLumeSshGuest initiates ssh tool resolution immediately after host trust before temp directory creation settles', async () => {
    const carrier: LumeSshHost = {
      kind: 'ssh',
      address: '127.0.0.1',
      port: 22,
      user: 'lume',
      hostKeyEvidence: {
        hostKey: '127.0.0.1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey',
        fingerprint: 'SHA256:test',
      },
    };

    let trustSettled = false;
    let resolveStartedSynchronouslyAfterTrust = false;

    const exec = {
      systemTools: {
        resolve: async ({ toolId }: { toolId: string }) => {
          // If resolve starts before awaiting createHappierTempDir(), it enters on the exact microtask after trust resolves.
          if (trustSettled) resolveStartedSynchronouslyAfterTrust = true;
          return {
            executable: { kind: 'systemTool', id: { pluginId: 'happier.machine.lume', localId: toolId } },
            executablePath: `/usr/bin/${toolId}`,
          };
        },
      },
      run: async () => ({
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
      }),
    } as unknown as ExecService;

    await withLumeSshGuest({
      exec,
      carrier,
      establishSshHostTrust: async () => {
        trustSettled = true;
        // Clear the flag on the very next macrotask/microtask turn after createHappierTempDir would yield.
        queueMicrotask(() => {
          queueMicrotask(() => {
            trustSettled = false;
          });
        });
      },
    }, async () => 'done');

    expect(resolveStartedSynchronouslyAfterTrust).toBe(true);
  });

  it('nativeClient.connection() avoids redundant second-schema property reads on mismatched/stopped VM polls (40 -> 0)', async () => {
    let connectionFieldReads = 0;
    const rawVm = {
      name: 'vm-poll',
      locationName: 'home',
      status: 'provisioning',
      os: 'macos',
      cpuCount: 4,
      memorySize: 8 * 1024 ** 3,
      diskSize: { total: 50 * 1024 ** 3, allocated: 10 * 1024 ** 3 },
      ipAddress: null,
      sshAvailable: false,
    };

    const client = createLumeNativeClient({
      baseUrl: 'http://127.0.0.1:7777',
      command: {
        exec: { run: async () => { throw new Error('unexpected'); } },
        executable: { kind: 'managedDependency', id: { pluginId: 'happier.machine.lume', localId: 'lume-cli' } },
      },
      fetch: async () => {
        const response = new Response('{}', { status: 200 });
        response.json = async () => new Proxy(rawVm, {
          get(target, prop, receiver) {
            if (prop === 'ipAddress' || prop === 'sshAvailable') connectionFieldReads += 1;
            return Reflect.get(target, prop, receiver);
          },
        });
        return response;
      },
    });

    for (let i = 0; i < 20; i += 1) {
      const result = await client.connection({ storage: 'home', vmName: 'vm-poll' });
      expect(result).toMatchObject({ kind: 'pending' });
    }
    // BEFORE: second Zod schema always parses ipAddress + sshAvailable on every provisioning poll (40 reads).
    // AFTER: checks status before reading/validating private connection fields (0 extraneous reads).
    expect(connectionFieldReads).toBe(0);
  });
});
