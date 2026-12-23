import { Buffer } from 'node:buffer';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { HttpRequest, HttpResponse } from '@happier-dev/plugin-sdk/http';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import { DOCKER_SANDBOXES_PLUGIN } from './manifest.js';
import { DOCKER_ACCOUNT_SERVICE } from './machine/dockerAccount.js';
import { createDockerSandboxesProvider } from './machine/provider.js';
import { endpointCredentialFixture, sandboxFixture } from './cloud/fixtures.js';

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

const processResult = (exitCode = 0, stdout = ''): PluginProcessResult => ({
  termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } },
  stdout: new TextEncoder().encode(stdout),
  stderr: new Uint8Array(),
  stdoutTruncated: false,
  stderrTruncated: false,
});

const json = (value: unknown, status = 200) => ({
  status,
  body: new TextEncoder().encode(JSON.stringify(value)),
  headers: {},
});

const makeFiles = (prefix: string) =>
  Array.from({ length: 6 }, (_, index) => ({
    path: `cli/${prefix}-${index}.bin`,
    contentsBase64: Buffer.from(`${prefix}-payload-${index}`).toString('base64'),
  }));

describe('Docker Sandboxes (cloud + local) parallel payload upload contract', () => {
  async function createCloudHarness(options: {
    mode: 'ok' | 'out-of-order-error' | 'mid-abort';
    abortController?: AbortController;
  }) {
    let builderPresent = false;
    let activePuts = 0;
    let peakPuts = 0;
    let totalPuts = 0;
    let fileEndpointCredentialCalls = 0;
    let setupExecCalls = 0;
    let snapshotPostCalls = 0;
    let abortedObservers = 0;
    let uploadsCompleteBeforeSetup = false;
    const uploadedByPath = new Map<string, string>();
    let snapshot: { name: string; uid: string; etag: string; status: string; displayName: string; sandbox: string } | undefined;

    const sandbox = () => ({
      ...sandboxFixture,
      core: {
        ...sandboxFixture.core,
        labels: { 'happier-managed-id': 'prepare-op-cloud-parallel' },
        status: 'running',
      },
    });

    const http = vi.fn(async (request: HttpRequest, callOptions?: { signal?: AbortSignal }): Promise<HttpResponse> => {
      callOptions?.signal?.throwIfAborted();
      const url = new URL(request.url);
      if (url.hostname === 'hub.docker.com') {
        return { ...json({ access_token: 'fixture-management-token' }), finalUrl: request.url };
      }
      if (url.hostname === 'sandbox.invalid') {
        if (request.method === 'PUT') {
          const guestPath = url.searchParams.get('path') ?? '';
          totalPuts += 1;
          activePuts += 1;
          peakPuts = Math.max(peakPuts, activePuts);
          try {
            if (options.mode === 'out-of-order-error') {
              if (guestPath.endsWith('-0.bin')) {
                await abortableDelay(30, callOptions?.signal);
                return { ...json({ code: 'failedPrecondition' }, 400), finalUrl: request.url };
              }
              if (guestPath.endsWith('-3.bin')) {
                await abortableDelay(5, callOptions?.signal);
                return { ...json({ code: 'unavailable' }, 503), finalUrl: request.url };
              }
              await abortableDelay(12, callOptions?.signal);
              return { ...json({}, 204), finalUrl: request.url };
            }
            if (options.mode === 'mid-abort') {
              if (guestPath.endsWith('-1.bin')) {
                await abortableDelay(6, callOptions?.signal);
                options.abortController?.abort(new Error('cloud_upload_cancelled'));
                callOptions?.signal?.throwIfAborted();
              }
              try {
                await abortableDelay(40, callOptions?.signal);
              } catch (error) {
                if (callOptions?.signal?.aborted) abortedObservers += 1;
                throw error;
              }
              return { ...json({}, 204), finalUrl: request.url };
            }
            const match = /-(\d+)\.bin$/.exec(guestPath);
            const index = match ? Number(match[1]) : 0;
            await abortableDelay(36 - index * 4, callOptions?.signal);
            uploadedByPath.set(guestPath, Buffer.from(request.body ?? new Uint8Array()).toString('utf8'));
            return { ...json({}, 204), finalUrl: request.url };
          } finally {
            activePuts -= 1;
          }
        }
        const payload = JSON.parse(new TextDecoder().decode(request.body)) as { cmd: string[] };
        if (payload.cmd.join(' ').includes('printf ok')) {
          setupExecCalls += 1;
          uploadsCompleteBeforeSetup = uploadedByPath.size === 6 && activePuts === 0;
        }
        return { ...json({ exitCode: 0, stdout: '', stderr: '', incomplete: false }), finalUrl: request.url };
      }
      if (url.pathname.endsWith('/endpoint-credentials')) {
        const body = JSON.parse(new TextDecoder().decode(request.body)) as { permissions: string[] };
        if (body.permissions.includes('sandboxesFilesWrite')) fileEndpointCredentialCalls += 1;
        return {
          ...json({ ...endpointCredentialFixture, expireTime: new Date(Date.now() + 60_000).toISOString() }),
          finalUrl: request.url,
        };
      }
      if (url.pathname.endsWith('/sandboxes') && request.method === 'POST') {
        builderPresent = true;
        return { ...json(sandbox(), 201), finalUrl: request.url };
      }
      if (url.pathname.endsWith('/sandboxes/fixture/snapshots') && request.method === 'POST') {
        snapshotPostCalls += 1;
        const body = JSON.parse(new TextDecoder().decode(request.body)) as { displayName: string };
        snapshot = {
          name: 'snapshots/prepared-parallel',
          uid: 'prepared-parallel',
          etag: '"etag-1"',
          status: 'ready',
          displayName: body.displayName,
          sandbox: sandboxFixture.name,
        };
        return { ...json(snapshot, 201), finalUrl: request.url };
      }
      if (url.pathname.endsWith('/sandboxes/fixture')) {
        if (request.method === 'DELETE') {
          builderPresent = false;
          return { ...json({}, 204), finalUrl: request.url };
        }
        return { ...(builderPresent ? json(sandbox()) : json({ code: 'notFound' }, 404)), finalUrl: request.url };
      }
      throw new Error(`Unexpected Docker Cloud route: ${request.method} ${request.url}`);
    });

    const services = {
      http: { request: http },
      machineProvisioners: { waitForNativeObservation: vi.fn(async () => {}) },
      connectedAccounts: {
        getBinding: async () => ({ account: { service: DOCKER_ACCOUNT_SERVICE, accountId: 'fixture-account' } }),
        materialize: async () => ({ kind: 'environment', env: { DOCKER_ID: 'fixture-user', DOCKER_PAT: 'fixture-pat' } }),
      },
    } as unknown as PluginTestServicesFixture;

    const kit = await createPluginTestkit({
      manifest: DOCKER_SANDBOXES_PLUGIN.manifest,
      module: DOCKER_SANDBOXES_PLUGIN,
      services,
    });
    const buildPayload = {
      operationId: 'op-cloud-parallel',
      input: {
        launch: {
          provider: { pluginId: DOCKER_ACCOUNT_SERVICE.pluginId, localId: 'docker-cloud' },
          schemaVersion: 1,
          choices: { imageRef: 'ubuntu:24.04' },
        },
        cli: {
          identity: 'cli:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/bin/happier',
          installScript: 'printf ok',
          files: makeFiles('cloud'),
        },
      },
    };
    return {
      kit,
      buildPayload,
      dispose: () => kit.dispose(),
      stats: () => ({
        activePuts,
        peakPuts,
        totalPuts,
        fileEndpointCredentialCalls,
        setupExecCalls,
        snapshotPostCalls,
        abortedObservers,
        uploadsCompleteBeforeSetup,
        uploadedByPath,
      }),
    };
  }

  it('overlaps all Docker Cloud putFile uploads through the real plugin action with one coalesced endpoint credential and matched counts', async () => {
    const h = await createCloudHarness({ mode: 'ok' });
    try {
      const result = await h.kit.invokeAction('cloud-prepare-build', h.buildPayload, { surface: 'plugin' });
      const stats = h.stats();
      expect(result).toMatchObject({ kind: 'ready' });
      expect(stats.totalPuts).toBe(6);
      expect(stats.uploadedByPath.size).toBe(6);
      expect(stats.fileEndpointCredentialCalls).toBe(1);
      expect(stats.peakPuts).toBe(6);
      expect(stats.activePuts).toBe(0);
      expect(stats.uploadsCompleteBeforeSetup).toBe(true);
      for (let index = 0; index < 6; index += 1) {
        expect(stats.uploadedByPath.get(`/tmp/.happier-preparation-op-cloud-parallel/cli/cloud-${index}.bin`))
          .toBe(`cloud-payload-${index}`);
      }
    } finally {
      await h.dispose();
    }
  });

  it('preserves declaration-order error on Docker Cloud out-of-order partial upload failures with zero setup or snapshot calls', async () => {
    const h = await createCloudHarness({ mode: 'out-of-order-error' });
    try {
      const result = await h.kit.invokeAction('cloud-prepare-build', h.buildPayload, { surface: 'plugin' });
      const stats = h.stats();
      expect(result).toMatchObject({
        kind: 'unknown',
        code: 'docker_cloud_failedPrecondition',
        nativeOperationRef: { value: { operationId: 'op-cloud-parallel', sandboxName: 'sandboxes/fixture' } },
      });
      expect(stats.peakPuts).toBe(6);
      expect(stats.totalPuts).toBe(6);
      expect(stats.activePuts).toBe(0);
      expect(stats.setupExecCalls).toBe(0);
      expect(stats.snapshotPostCalls).toBe(0);
    } finally {
      await h.dispose();
    }
  });

  it('aborts in-flight Docker Cloud uploads cleanly on AbortSignal cancellation with zero setup or snapshot calls', async () => {
    const controller = new AbortController();
    const h = await createCloudHarness({ mode: 'mid-abort', abortController: controller });
    try {
      const result = await h.kit.invokeAction('cloud-prepare-build', h.buildPayload, {
        surface: 'plugin',
        signal: controller.signal,
      });
      const stats = h.stats();
      expect(result).toMatchObject({
        kind: 'unknown',
        code: 'docker_cloud_unavailable',
        nativeOperationRef: { value: { operationId: 'op-cloud-parallel', sandboxName: 'sandboxes/fixture' } },
      });
      expect(stats.peakPuts).toBe(6);
      expect(stats.activePuts).toBe(0);
      expect(stats.abortedObservers).toBeGreaterThanOrEqual(5);
      expect(stats.setupExecCalls).toBe(0);
      expect(stats.snapshotPostCalls).toBe(0);
    } finally {
      await h.dispose();
    }
  });

  it('overlaps all local Docker Sandboxes payload writes with matched counts, exact bytes, partial failure determinism, and cancellation', async () => {
    const files = makeFiles('local');
    const buildReq = {
      operationId: 'build-parallel',
      input: {
        launch: {
          provider: { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' },
          schemaVersion: 1,
          choices: { templateId: 'docker.io/sbx/shell:latest', name: 'my-sandbox' },
        },
        cli: {
          identity: 'cli-linux-x64',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/happier',
          installScript: 'install-cli',
          files,
        },
      },
    };

    // 1. Happy path: all 6 writes overlap concurrently with exact bytes before setup & template save.
    {
      const builders = new Set<string>();
      const templates = new Set<string>();
      let activeUploads = 0;
      let peakUploads = 0;
      let totalUploads = 0;
      let uploadsCompleteBeforeSetup = false;
      const uploadedByPath = new Map<string, string>();

      const run = vi.fn<ExecService['run']>(async (request, options) => {
        options?.signal?.throwIfAborted();
        const args = [...(request.args ?? [])];
        if (args.includes('happier-prepare-file')) {
          const guestPath = args.at(-1)!;
          const match = /-(\d+)\.bin$/.exec(guestPath);
          const index = match ? Number(match[1]) : 0;
          totalUploads += 1;
          activeUploads += 1;
          peakUploads = Math.max(peakUploads, activeUploads);
          try {
            await abortableDelay(36 - index * 4, options?.signal);
            uploadedByPath.set(guestPath, Buffer.from(request.stdin ?? new Uint8Array()).toString('utf8'));
            return processResult();
          } finally {
            activeUploads -= 1;
          }
        }
        if (args.at(-1) === '-s') {
          uploadsCompleteBeforeSetup = uploadedByPath.size === 6 && activeUploads === 0;
        }
        if (args[0] === 'create') builders.add(args[args.indexOf('--name') + 1]!);
        if (args[0] === 'ls') {
          return processResult(0, JSON.stringify({ sandboxes: [...builders].map(name => ({ name, status: 'stopped' })) }));
        }
        if (args[0] === 'template' && args[1] === 'ls') return processResult(0, [...templates].join('\n'));
        if (args[0] === 'template' && args[1] === 'save') templates.add(args[3]!);
        if (args[0] === 'rm') builders.delete(args.at(-1)!);
        return processResult();
      });

      const provider = createDockerSandboxesProvider({ run }, { kind: 'systemTool', id: 'sbx' }, 123);
      const result = await provider.buildPreparation(buildReq);
      expect(result.kind).toBe('ready');
      expect(totalUploads).toBe(6);
      expect(uploadedByPath.size).toBe(6);
      expect(peakUploads).toBe(6);
      expect(activeUploads).toBe(0);
      expect(uploadsCompleteBeforeSetup).toBe(true);
      for (let index = 0; index < 6; index += 1) {
        expect(uploadedByPath.get(`/tmp/happier-prepared-build-parallel/cli/local-${index}.bin`))
          .toBe(`local-payload-${index}`);
      }
    }

    // 2. Out-of-order PluginError partial failure preserves declaration-order error & prevents setup/save.
    {
      const firstError = new PluginError({ code: 'local_first_upload_denied' });
      const fourthError = new PluginError({ code: 'local_fourth_upload_failed' });
      const builders = new Set<string>();
      let activeUploads = 0;
      let peakUploads = 0;
      let setupCalls = 0;
      let saveCalls = 0;

      const run = vi.fn<ExecService['run']>(async (request) => {
        const args = [...(request.args ?? [])];
        if (args.includes('happier-prepare-file')) {
          const guestPath = args.at(-1)!;
          activeUploads += 1;
          peakUploads = Math.max(peakUploads, activeUploads);
          try {
            if (guestPath.endsWith('-0.bin')) {
              await abortableDelay(30);
              throw firstError;
            }
            if (guestPath.endsWith('-3.bin')) {
              await abortableDelay(5);
              throw fourthError;
            }
            await abortableDelay(12);
            return processResult();
          } finally {
            activeUploads -= 1;
          }
        }
        if (args.at(-1) === '-s') setupCalls += 1;
        if (args[0] === 'template' && args[1] === 'save') saveCalls += 1;
        if (args[0] === 'create') builders.add(args[args.indexOf('--name') + 1]!);
        if (args[0] === 'ls') {
          return processResult(0, JSON.stringify({ sandboxes: [...builders].map(name => ({ name, status: 'stopped' })) }));
        }
        if (args[0] === 'template' && args[1] === 'ls') return processResult(0, '');
        return processResult();
      });

      const provider = createDockerSandboxesProvider({ run }, { kind: 'systemTool', id: 'sbx' }, 123);
      await expect(provider.buildPreparation(buildReq)).rejects.toBe(firstError);
      expect(peakUploads).toBe(6);
      expect(activeUploads).toBe(0);
      expect(setupCalls).toBe(0);
      expect(saveCalls).toBe(0);
    }

    // 3. Partial non-zero exit returns retained cleanup custody without setup or template save.
    {
      const builders = new Set<string>();
      let activeUploads = 0;
      let peakUploads = 0;
      let setupCalls = 0;
      let saveCalls = 0;

      const run = vi.fn<ExecService['run']>(async (request) => {
        const args = [...(request.args ?? [])];
        if (args.includes('happier-prepare-file')) {
          const guestPath = args.at(-1)!;
          activeUploads += 1;
          peakUploads = Math.max(peakUploads, activeUploads);
          try {
            await abortableDelay(15);
            return processResult(guestPath.endsWith('-4.bin') ? 17 : 0);
          } finally {
            activeUploads -= 1;
          }
        }
        if (args.at(-1) === '-s') setupCalls += 1;
        if (args[0] === 'template' && args[1] === 'save') saveCalls += 1;
        if (args[0] === 'create') builders.add(args[args.indexOf('--name') + 1]!);
        if (args[0] === 'ls') {
          return processResult(0, JSON.stringify({ sandboxes: [...builders].map(name => ({ name, status: 'stopped' })) }));
        }
        if (args[0] === 'template' && args[1] === 'ls') return processResult(0, '');
        if (args[0] === 'rm') builders.delete(args.at(-1)!);
        return processResult();
      });

      const provider = createDockerSandboxesProvider({ run }, { kind: 'systemTool', id: 'sbx' }, 123);
      const failed = await provider.buildPreparation(buildReq);
      expect(failed).toMatchObject({
        kind: 'unknown',
        code: 'docker_sandbox_prepare_setup_failed',
        nativeOperationRef: { value: { operationId: 'build-parallel' } },
      });
      expect(peakUploads).toBe(6);
      expect(activeUploads).toBe(0);
      expect(setupCalls).toBe(0);
      expect(saveCalls).toBe(0);
      expect(await provider.destroyPreparation({ nativeOperation: { operationId: 'build-parallel', launch: buildReq.input.launch.choices } }))
        .toEqual({ kind: 'confirmed' });
      expect(builders.size).toBe(0);
    }

    // 4. Mid-flight AbortSignal cancels all overlapping uploads cleanly with zero setup or template save.
    {
      const controller = new AbortController();
      const abortReason = new Error('local_upload_aborted');
      const builders = new Set<string>();
      let activeUploads = 0;
      let peakUploads = 0;
      let abortedObservers = 0;
      let setupCalls = 0;
      let saveCalls = 0;

      const run = vi.fn<ExecService['run']>(async (request, options) => {
        options?.signal?.throwIfAborted();
        const args = [...(request.args ?? [])];
        if (args.includes('happier-prepare-file')) {
          const guestPath = args.at(-1)!;
          activeUploads += 1;
          peakUploads = Math.max(peakUploads, activeUploads);
          try {
            if (guestPath.endsWith('-1.bin')) {
              await abortableDelay(6, options?.signal);
              controller.abort(abortReason);
              options?.signal?.throwIfAborted();
            }
            try {
              await abortableDelay(40, options?.signal);
            } catch (error) {
              if (options?.signal?.aborted) abortedObservers += 1;
              throw error;
            }
            return processResult();
          } finally {
            activeUploads -= 1;
          }
        }
        if (args.at(-1) === '-s') setupCalls += 1;
        if (args[0] === 'template' && args[1] === 'save') saveCalls += 1;
        if (args[0] === 'create') builders.add(args[args.indexOf('--name') + 1]!);
        if (args[0] === 'ls') {
          return processResult(0, JSON.stringify({ sandboxes: [...builders].map(name => ({ name, status: 'stopped' })) }));
        }
        if (args[0] === 'template' && args[1] === 'ls') return processResult(0, '');
        return processResult();
      });

      const provider = createDockerSandboxesProvider({ run }, { kind: 'systemTool', id: 'sbx' }, 123, controller.signal);
      await expect(provider.buildPreparation(buildReq)).rejects.toBe(abortReason);
      expect(peakUploads).toBe(6);
      expect(activeUploads).toBe(0);
      expect(abortedObservers).toBeGreaterThanOrEqual(5);
      expect(setupCalls).toBe(0);
      expect(saveCalls).toBe(0);
    }
  });
});
