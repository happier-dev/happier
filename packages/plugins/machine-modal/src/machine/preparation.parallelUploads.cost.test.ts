import { PluginError } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import type { App, Image } from 'modal';
import { createModalPreparationRoles, type ModalPreparationClient } from './preparation.js';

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

const makeFiles = () =>
  Array.from({ length: 6 }, (_, index) => ({
    path: `bin/part-${index}.bin`,
    contentsBase64: Buffer.from(`modal-part-${index}`).toString('base64'),
  }));

const makeBuildInput = (operationId: string, files: ReturnType<typeof makeFiles>) => ({
  operationId,
  input: {
    launch: {
      provider: { pluginId: 'happier.machine.modal', localId: 'modal' },
      schemaVersion: 1,
      choices: {
        appReference: 'selected',
        imageReference: 'ubuntu:24.04',
        resources: { cpu: 0.125, memoryMb: 128 },
        timeoutMs: 300000,
      },
    },
    cli: {
      identity: 'release:0.3.0',
      versionId: '0.3.0',
      binaryPath: '/opt/happier/cli/happier',
      installScript: 'printf CLI',
      files,
    },
    setupScript: 'printf SETUP',
  },
});

function createBoundary(writeBytesImpl: (data: Uint8Array, path: string) => Promise<void>) {
  let exit: number | null = 0;
  let imageDeleted = false;
  const image = { imageId: 'im-built' } as Image;
  const sandbox = {
    sandboxId: 'sb-parallel',
    poll: vi.fn(async () => exit),
    stdin: {
      writeBytes: vi.fn(async (_data: Uint8Array) => {}),
      close: vi.fn(async () => {}),
    },
    filesystem: {
      writeBytes: vi.fn(writeBytesImpl),
    },
    terminate: vi.fn(async () => { exit = 137; }),
    experimentalGetExitSnapshot: vi.fn(async () => image),
  };
  const client: ModalPreparationClient = {
    apps: { fromName: vi.fn(async () => ({ appId: 'ap-selected' }) as App) },
    images: {
      fromRegistry: vi.fn(() => ({ imageId: 'im-base' }) as Image),
      fromId: vi.fn(async () => {
        if (imageDeleted) throw Object.assign(new Error('absent'), { name: 'NotFoundError' });
        return image;
      }),
      delete: vi.fn(async () => { imageDeleted = true; }),
    },
    sandboxes: {
      create: vi.fn(async () => sandbox),
      fromId: vi.fn(async () => sandbox),
    },
    listBuilds: vi.fn(async function* () { yield sandbox; }),
  };
  return { client, sandbox, setExit(value: number | null) { exit = value; } };
}

describe('Modal sandbox preparation parallel payload upload contract', () => {
  it('overlaps all CLI payload and setup script writes with matched counts and exact bytes strictly before stdin launch', async () => {
    const files = makeFiles();
    const expectedWriteCount = files.length + 1;
    let activeWrites = 0;
    let peakWrites = 0;
    let totalWrites = 0;
    let writesCompleteAtStdin = false;
    const writtenByPath = new Map<string, string>();

    const { client, sandbox } = createBoundary(async (data, path) => {
      totalWrites += 1;
      activeWrites += 1;
      peakWrites = Math.max(peakWrites, activeWrites);
      const match = /-(\d+)$/.exec(path);
      const index = match ? Number(match[1]) : files.length;
      try {
        await abortableDelay(40 - index * 4);
        writtenByPath.set(path, Buffer.from(data).toString('utf8'));
      } finally {
        activeWrites -= 1;
      }
    });
    sandbox.stdin.writeBytes.mockImplementation(async () => {
      writesCompleteAtStdin = writtenByPath.size === expectedWriteCount && activeWrites === 0;
    });

    const roles = createModalPreparationRoles(client);
    const result = await roles.prepareBuild(makeBuildInput('op-modal-parallel', files));

    expect(result.kind).toBe('ready');
    expect(totalWrites).toBe(expectedWriteCount);
    expect(writtenByPath.size).toBe(expectedWriteCount);
    expect(writesCompleteAtStdin).toBe(true);
    expect(peakWrites).toBe(expectedWriteCount);
    expect(activeWrites).toBe(0);
    for (let index = 0; index < files.length; index += 1) {
      expect(writtenByPath.get(`/tmp/.happier-preparation-op-modal-parallel-${index}`)).toBe(`modal-part-${index}`);
    }
    expect(writtenByPath.get('/tmp/.happier-preparation-op-modal-parallel.sh')).toContain('printf SETUP');
  });

  it('preserves declaration-order failure on out-of-order partial upload failures without launching stdin and retains cleanup custody', async () => {
    const files = makeFiles();
    const expectedWriteCount = files.length + 1;
    const firstError = new PluginError({ code: 'modal_first_upload_denied' });
    const fourthError = new PluginError({ code: 'modal_fourth_upload_failed' });

    let activeWrites = 0;
    let peakWrites = 0;
    let totalWrites = 0;
    const orderedBoundary = createBoundary(async (_data, path) => {
      totalWrites += 1;
      activeWrites += 1;
      peakWrites = Math.max(peakWrites, activeWrites);
      try {
        if (path.endsWith('-0')) {
          await abortableDelay(30);
          throw firstError;
        }
        if (path.endsWith('-3')) {
          await abortableDelay(5);
          throw fourthError;
        }
        await abortableDelay(12);
      } finally {
        activeWrites -= 1;
      }
    });

    await expect(
      createModalPreparationRoles(orderedBoundary.client).prepareBuild(makeBuildInput('op-modal-order', files)),
    ).rejects.toBe(firstError);
    expect(peakWrites).toBe(expectedWriteCount);
    expect(totalWrites).toBe(expectedWriteCount);
    expect(activeWrites).toBe(0);
    expect(orderedBoundary.sandbox.stdin.writeBytes).not.toHaveBeenCalled();
    expect(orderedBoundary.sandbox.stdin.close).not.toHaveBeenCalled();

    // Non-PluginError partial failure retains nativeOperationRef custody for prepareDestroy without running stdin.
    let partialActive = 0;
    const partialBoundary = createBoundary(async (_data, path) => {
      partialActive += 1;
      try {
        await abortableDelay(10);
        if (path.endsWith('-4')) throw new Error('private transfer error');
      } finally {
        partialActive -= 1;
      }
    });
    partialBoundary.setExit(null);
    const partialResult = await createModalPreparationRoles(partialBoundary.client)
      .prepareBuild(makeBuildInput('op-modal-partial', files));
    expect(partialResult).toMatchObject({
      kind: 'unknown',
      code: 'modal_preparation_build_unconfirmed',
      nativeOperationRef: { value: { sandboxId: 'sb-parallel', operationId: 'op-modal-partial' } },
    });
    expect(partialActive).toBe(0);
    expect(partialBoundary.sandbox.stdin.writeBytes).not.toHaveBeenCalled();
    if (partialResult.kind !== 'unknown') throw new Error('Expected retained partial custody');
    expect(await createModalPreparationRoles(partialBoundary.client)
      .prepareDestroy({ nativeOperation: partialResult.nativeOperationRef })).toEqual({ kind: 'confirmed' });
    expect(partialBoundary.sandbox.terminate).toHaveBeenCalledOnce();
  });

  it('handles pre-aborted and mid-flight AbortSignal cancellation without launching stdin and retains cleanup custody', async () => {
    const files = makeFiles();
    const expectedWriteCount = files.length + 1;

    // Pre-aborted makes zero sandbox creations or writes.
    const preBoundary = createBoundary(async () => {});
    const preController = new AbortController();
    preController.abort(new Error('modal_pre_abort'));
    const preResult = await createModalPreparationRoles(preBoundary.client, preController.signal)
      .prepareBuild(makeBuildInput('op-modal-pre-abort', files));
    expect(preResult).toEqual({ kind: 'refused', code: 'modal_operation_cancelled' });
    expect(preBoundary.client.sandboxes.create).not.toHaveBeenCalled();
    expect(preBoundary.sandbox.filesystem.writeBytes).not.toHaveBeenCalled();

    // Mid-flight abort settles all concurrent writes cleanly and never writes stdin.
    const midController = new AbortController();
    let activeWrites = 0;
    let peakWrites = 0;
    let abortedObservers = 0;
    const midBoundary = createBoundary(async (_data, path) => {
      activeWrites += 1;
      peakWrites = Math.max(peakWrites, activeWrites);
      try {
        if (path.endsWith('-1')) {
          await abortableDelay(6, midController.signal);
          midController.abort(new Error('modal_mid_abort'));
          midController.signal.throwIfAborted();
        }
        try {
          await abortableDelay(40, midController.signal);
        } catch (error) {
          if (midController.signal.aborted) abortedObservers += 1;
          throw error;
        }
      } finally {
        activeWrites -= 1;
      }
    });
    midBoundary.setExit(null);

    const midResult = await createModalPreparationRoles(midBoundary.client, midController.signal)
      .prepareBuild(makeBuildInput('op-modal-mid-abort', files));
    expect(midResult).toMatchObject({
      kind: 'unknown',
      nativeOperationRef: { value: { sandboxId: 'sb-parallel', operationId: 'op-modal-mid-abort' } },
    });
    expect(peakWrites).toBe(expectedWriteCount);
    expect(activeWrites).toBe(0);
    expect(abortedObservers).toBeGreaterThanOrEqual(expectedWriteCount - 1);
    expect(midBoundary.sandbox.stdin.writeBytes).not.toHaveBeenCalled();
    expect(midBoundary.sandbox.stdin.close).not.toHaveBeenCalled();
  });
});
