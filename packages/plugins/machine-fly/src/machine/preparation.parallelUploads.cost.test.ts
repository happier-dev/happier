import { describe, expect, it } from 'vitest';
import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginAccountActionHandler } from '@happier-dev/plugin-sdk/actions';
import type { ConnectedAccountMaterializationRequest, ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { connectedAccountRuntime } from '../account.js';
import { activateAccount } from '../manifest.js';

const abortableDelay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const launch = {
  app: { name: 'session-app', ownership: 'created' as const, organizationSlug: 'selected-org' },
  region: 'iad',
  guest: { cpuKind: 'shared' as const, cpus: 1, memoryMb: 256 },
  volume: { kind: 'create' as const, sizeGb: 1 },
};

const makeFiles = (withLargeSplit = false) =>
  Array.from({ length: 6 }, (_, index) => ({
    path: `cli/part-${index}.bin`,
    contentsBase64: Buffer.from(
      withLargeSplit && index === 2 ? 'split-chunk-bytes-'.repeat(120) : `fly-part-${index}`,
    ).toString('base64'),
  }));

async function createFlyHarness(options: {
  operationId: string;
  mode: 'ok' | 'out-of-order-error' | 'mid-abort';
  abortController?: AbortController;
  splitUploads?: boolean;
}) {
  const handlers = new Map<string, PluginAccountActionHandler>();
  await activateAccount({
    actions: {
      register(id: string, handler: PluginAccountActionHandler) {
        handlers.set(id, handler);
        return { dispose() {} };
      },
    },
  } as unknown as PluginAccountApi);

  const appName = 'happier-prepared-' + options.operationId;
  const controller = options.abortController ?? new AbortController();
  let appPresent = false;
  let machinePresent = false;
  let activeContextWrites = 0;
  let peakContextWrites = 0;
  let authWriteCalls = 0;
  let authWrittenAfterContextComplete = false;
  let nohupCalls = 0;
  let nohupLaunchedAfterAllWrites = false;
  let abortedObservers = 0;
  const uploads = new Map<string, string[]>();
  const initializedDestinations = new Set<string>();
  const completedContextDestinations = new Set<string>();

  const accountContext = {
    signal: controller.signal,
    configuration: { values: { organizationSlug: 'selected-org' } },
    credentials: { get: async () => 'FlyV1 private-registry-token' },
  } as unknown as ConnectedAccountReadContext;

  const context = {
    signal: controller.signal,
    services: {
      connectedAccounts: {
        materialize: (_purpose: string, request: ConnectedAccountMaterializationRequest) =>
          connectedAccountRuntime.materialize(request, accountContext),
      },
      http: {
        request: async (request: HttpRequest, callOptions?: { signal?: AbortSignal }) => {
          const signal = callOptions?.signal ?? controller.signal;
          signal.throwIfAborted();
          const url = new URL(request.url);
          const method = request.method;
          const body = request.body
            ? JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown>
            : undefined;

          if (url.origin === 'https://registry.fly.io') {
            return { status: 404, finalUrl: request.url, headers: {}, body: new TextEncoder().encode('{}') };
          }
          if (url.pathname === '/v1/apps' && method === 'POST') {
            appPresent = true;
            return {
              status: 200,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({ id: 'owned-app', name: appName })),
            };
          }
          if (url.pathname === `/v1/apps/${appName}`) {
            if (method === 'DELETE') {
              appPresent = false;
              return { status: 202, finalUrl: request.url, headers: {}, body: new TextEncoder().encode('{}') };
            }
            return {
              status: appPresent ? 200 : 404,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({
                id: 'owned-app',
                name: appName,
                organization: { slug: 'selected-org' },
                machine_count: machinePresent ? 1 : 0,
                volume_count: 0,
              })),
            };
          }
          if (url.pathname.endsWith('/machines') && method === 'POST') {
            machinePresent = true;
            return {
              status: 200,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({
                id: 'builder-1',
                state: 'started',
                config: { metadata: { 'happier.preparation': options.operationId } },
              })),
            };
          }
          if (url.pathname.endsWith('/machines') && method === 'GET') {
            return {
              status: 200,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify(
                machinePresent
                  ? [{ id: 'builder-1', state: 'started', config: { metadata: { 'happier.preparation': options.operationId } } }]
                  : [],
              )),
            };
          }
          if (url.pathname.endsWith('/machines/builder-1')) {
            if (method === 'DELETE') {
              machinePresent = false;
              return { status: 202, finalUrl: request.url, headers: {}, body: new TextEncoder().encode('{}') };
            }
            return {
              status: machinePresent ? 200 : 404,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({
                id: 'builder-1',
                state: 'started',
                config: { metadata: { 'happier.preparation': options.operationId } },
              })),
            };
          }
          if (url.pathname.endsWith('/exec') && method === 'POST') {
            const command = (body?.command as string[] | undefined)?.join(' ') ?? '';
            const initDest = command.match(/: > '([^']+)'/)?.[1];
            const appendDest = command.match(/base64 -d >> '([^']+)'/)?.[1];

            if (initDest) {
              initializedDestinations.add(initDest);
              if (initDest.endsWith('/auth/config.json')) {
                authWriteCalls += 1;
                authWrittenAfterContextComplete = completedContextDestinations.size === 8 && activeContextWrites === 0;
              }
            }

            if (appendDest && typeof body?.stdin === 'string') {
              const isAuth = appendDest.endsWith('/auth/config.json');
              if (!isAuth) {
                activeContextWrites += 1;
                peakContextWrites = Math.max(peakContextWrites, activeContextWrites);
              }
              try {
                if (!isAuth && options.mode === 'out-of-order-error') {
                  if (appendDest.endsWith('part-0.bin')) {
                    await abortableDelay(30, signal);
                    return { status: 500, finalUrl: request.url, headers: {}, body: new TextEncoder().encode('{}') };
                  }
                  if (appendDest.endsWith('part-3.bin')) {
                    await abortableDelay(5, signal);
                    return { status: 502, finalUrl: request.url, headers: {}, body: new TextEncoder().encode('{}') };
                  }
                  await abortableDelay(12, signal);
                } else if (!isAuth && options.mode === 'mid-abort') {
                  if (appendDest.endsWith('part-1.bin')) {
                    await abortableDelay(6, signal);
                    controller.abort(new Error('fly_upload_aborted'));
                    signal.throwIfAborted();
                  }
                  try {
                    await abortableDelay(40, signal);
                  } catch (error) {
                    if (signal.aborted) abortedObservers += 1;
                    throw error;
                  }
                } else {
                  if (options.splitUploads && body.stdin.length > 1024) {
                    return {
                      status: 413,
                      finalUrl: request.url,
                      headers: {},
                      body: new TextEncoder().encode(JSON.stringify({ status: 'exec_request_too_large' })),
                    };
                  }
                  await abortableDelay(24, signal);
                }
                uploads.set(appendDest, [...(uploads.get(appendDest) ?? []), body.stdin]);
                if (!isAuth) completedContextDestinations.add(appendDest);
              } finally {
                if (!isAuth) activeContextWrites -= 1;
              }
            }

            if (command.includes('nohup')) {
              nohupCalls += 1;
              nohupLaunchedAfterAllWrites =
                completedContextDestinations.size === 8 && authWriteCalls === 1 && activeContextWrites === 0;
            }
            return {
              status: 200,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({ exit_code: 0, stdout: '', stderr: '' })),
            };
          }
          return { status: 404, finalUrl: request.url, headers: {}, body: new TextEncoder().encode('{}') };
        },
      },
    },
  } as unknown as PluginAccountActionContext;

  const run = async (id: string, input: unknown) => {
    const handler = handlers.get(id);
    if (!handler) throw new Error(`Missing handler ${id}`);
    return await handler(input, context) as { kind: string; code?: string; nativeOperationRef?: { value: unknown } };
  };

  return {
    run,
    uploads,
    stats: () => ({
      activeContextWrites,
      peakContextWrites,
      authWriteCalls,
      authWrittenAfterContextComplete,
      nohupCalls,
      nohupLaunchedAfterAllWrites,
      abortedObservers,
      initializedDestinations,
      completedContextDestinations,
    }),
  };
}

describe('Fly sandbox preparation parallel payload upload contract', () => {
  it('overlaps all credential-free staged writes with 413 chunk-split parity and writes registry auth strictly after context staging', async () => {
    const files = makeFiles(true);
    const h = await createFlyHarness({ operationId: 'op-fly-parallel', mode: 'ok', splitUploads: true });

    const built = await h.run('prepare-build', {
      operationId: 'op-fly-parallel',
      input: {
        launch: {
          provider: { pluginId: 'happier.machine.fly', localId: 'fly' },
          schemaVersion: 1,
          choices: launch,
        },
        cli: {
          identity: 'release:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf ok',
          files,
        },
      },
    });

    const stats = h.stats();
    expect(built.kind).toBe('pending');
    expect(stats.completedContextDestinations.size).toBe(files.length + 2);
    expect(stats.initializedDestinations.size).toBe(files.length + 3);
    expect(stats.peakContextWrites).toBe(files.length + 2);
    expect(stats.activeContextWrites).toBe(0);
    expect(stats.authWriteCalls).toBe(1);
    expect(stats.authWrittenAfterContextComplete).toBe(true);
    expect(stats.nohupCalls).toBe(1);
    expect(stats.nohupLaunchedAfterAllWrites).toBe(true);

    // Exact decoded bytes preserved for every file, including the 413-split file.
    for (let index = 0; index < files.length; index += 1) {
      const chunks = h.uploads.get(`/tmp/happier-preparation/context/cli/part-${index}.bin`) ?? [];
      if (index === 2) expect(chunks.length).toBeGreaterThan(1);
      else expect(chunks).toHaveLength(1);
      expect(Buffer.concat(chunks.map(chunk => Buffer.from(chunk, 'base64'))))
        .toEqual(Buffer.from(files[index]!.contentsBase64, 'base64'));
    }
  });

  it('preserves declaration-order error on out-of-order partial staging failures without writing registry auth or launching buildctl', async () => {
    const files = makeFiles();
    const h = await createFlyHarness({ operationId: 'op-fly-partial', mode: 'out-of-order-error' });

    const built = await h.run('prepare-build', {
      operationId: 'op-fly-partial',
      input: {
        launch: {
          provider: { pluginId: 'happier.machine.fly', localId: 'fly' },
          schemaVersion: 1,
          choices: launch,
        },
        cli: {
          identity: 'release:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf ok',
          files,
        },
      },
    });

    const stats = h.stats();
    expect(built).toMatchObject({
      kind: 'unknown',
      code: 'fly_preparation_http_500',
      nativeOperationRef: { value: { operationId: 'op-fly-partial', appId: 'owned-app', machineId: 'builder-1' } },
    });
    expect(stats.peakContextWrites).toBe(files.length + 2);
    expect(stats.activeContextWrites).toBe(0);
    expect(stats.authWriteCalls).toBe(0);
    expect(stats.nohupCalls).toBe(0);

    // Cleanup via prepare-destroy confirms complete builder & app removal.
    expect(await h.run('prepare-destroy', { nativeOperation: built.nativeOperationRef })).toEqual({ kind: 'confirmed' });
  });

  it('aborts in-flight Fly staging writes cleanly on AbortSignal cancellation without writing registry auth or launching buildctl', async () => {
    const files = makeFiles();
    const controller = new AbortController();
    const h = await createFlyHarness({ operationId: 'op-fly-abort', mode: 'mid-abort', abortController: controller });

    const built = await h.run('prepare-build', {
      operationId: 'op-fly-abort',
      input: {
        launch: {
          provider: { pluginId: 'happier.machine.fly', localId: 'fly' },
          schemaVersion: 1,
          choices: launch,
        },
        cli: {
          identity: 'release:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf ok',
          files,
        },
      },
    });

    const stats = h.stats();
    expect(built).toMatchObject({
      kind: 'unknown',
      code: 'fly_preparation_transport_unconfirmed',
      nativeOperationRef: { value: { operationId: 'op-fly-abort', appId: 'owned-app', machineId: 'builder-1' } },
    });
    expect(stats.peakContextWrites).toBe(files.length + 2);
    expect(stats.activeContextWrites).toBe(0);
    expect(stats.abortedObservers).toBeGreaterThanOrEqual(files.length + 1);
    expect(stats.authWriteCalls).toBe(0);
    expect(stats.nohupCalls).toBe(0);
  });
});
