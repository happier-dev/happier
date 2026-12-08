import { describe, expect, it } from 'vitest';
import type { PluginApi, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN } from './manifest.js';
import { inspectSsh, putSshFile, runSshExec } from './transport.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

const bindingBytes = new TextEncoder().encode(JSON.stringify({
  v: 1,
  target: 'user@example.test',
  port: 22,
  knownHostsPath: '/tmp/known_hosts',
  authMode: 'password',
  credential: 'secret',
}));

describe('machine-ssh Pass 2 perf cost contracts', () => {
  it('overlaps ssh-client and scp tool resolution in check()', async () => {
    let inFlight = 0;
    let peak = 0;
    const context = {
      signal: new AbortController().signal,
      invokedAtMs: 1000,
      services: {
        exec: {
          systemTools: {
            resolve: async ({ toolId }: { toolId: string }) => {
              inFlight++;
              peak = Math.max(peak, inFlight);
              await tick();
              inFlight--;
              return { executable: `/usr/bin/${toolId}`, toolId, source: 'system' };
            },
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const handlers = new Map<string, ActionHandler>();
    await PLUGIN.activate({
      actions: {
        register(id: string, handler: ActionHandler) {
          handlers.set(id, handler);
          return { dispose() {} };
        },
      },
    } as unknown as PluginApi);
    const result = await handlers.get('check')!({}, context);
    expect(result).toEqual({ available: true });
    expect(peak).toBe(2);
  });

  it('overlaps credential materialization with OpenSSH tool resolution in inspectSsh, runSshExec, and putSshFile', async () => {
    const makeContext = () => {
      let inFlight = 0;
      let peak = 0;
      const context = {
        signal: new AbortController().signal,
        invokedAtMs: 1000,
        services: {
          machineProvisioners: {
            materializeBootstrapCredential: async () => {
              inFlight++;
              peak = Math.max(peak, inFlight);
              await tick();
              inFlight--;
              return { kind: 'bytes', bytes: bindingBytes, dispose: async () => {} };
            },
          },
          exec: {
            systemTools: {
              resolve: async ({ toolId }: { toolId: string }) => {
                inFlight++;
                peak = Math.max(peak, inFlight);
                await tick();
                inFlight--;
                return { executable: `/usr/bin/${toolId}`, toolId, source: 'system' };
              },
            },
            run: async () => ({
              termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
              stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
            }),
          },
        },
      } as unknown as PluginInvocationContext;
      return { context, getPeak: () => peak };
    };

    const inspectCtx = makeContext();
    expect(await inspectSsh({ resource: { remoteHostId: 'h-1' } }, inspectCtx.context)).toMatchObject({ availability: 'present' });
    expect(inspectCtx.getPeak()).toBe(2);

    const execCtx = makeContext();
    await runSshExec({ resource: { remoteHostId: 'h-1' }, argv: ['echo', 'hi'] }, execCtx.context);
    expect(execCtx.getPeak()).toBe(2);

    const putCtx = makeContext();
    expect(await putSshFile({
      resource: { remoteHostId: 'h-1' },
      guestPath: '/tmp/test',
      bytesBase64: Buffer.from('hi').toString('base64'),
    }, putCtx.context)).toEqual({ kind: 'confirmed' });
    expect(putCtx.getPeak()).toBe(2);
  });
});
