import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { createDirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { createPreparedFilesystemTransferActionExecutor, projectPreparedFilesystemActionResult } from './createPreparedFilesystemTransferActionExecutor';
import { createPreparedFilesystemTransferClient } from './preparedFilesystemTransferClient';
import { startAdmittedTransferTcpProxy } from './admittedTransferTcpProxy.testkit';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('Entry-tree prepared filesystem transfer W53-B bounded-concurrency cost contract', () => {
  it('prepares, downloads, and uploads multi-file entry_tree directory copies with bounded concurrency (<= 6) and exact parity', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-w53b-entry-copy-'));
    const sourceRoot = join(directory, 'source');
    const destinationRoot = join(directory, 'destination');
    const treeDir = join(sourceRoot, 'bundle');
    await Promise.all([mkdir(treeDir, { recursive: true }), mkdir(destinationRoot, { recursive: true })]);

    const fileCount = 18;
    const expectedFiles = new Map<string, Buffer>();
    for (let i = 0; i < fileCount; i += 1) {
      const name = `file-${String(i).padStart(2, '0')}.bin`;
      const content = Buffer.from(`payload-${i}-${'x'.repeat(256 + i)}`);
      expectedFiles.set(name, content);
      await writeFile(join(treeDir, name), content);
    }

    const reservation = createServer();
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback port');
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));

    const rawLifecycle = createDirectTransferServerLifecycle({ bindPort: address.port, listenerClasses: ['loopback_http'] });
    let inFlightPrep = 0;
    let peakPrep = 0;
    const lifecycle: typeof rawLifecycle = {
      ...rawLifecycle,
      prepareImportSession: async (...args) => {
        inFlightPrep += 1;
        peakPrep = Math.max(peakPrep, inFlightPrep);
        await delay(10);
        try {
          return await rawLifecycle.prepareImportSession(...args);
        } finally {
          inFlightPrep -= 1;
        }
      },
    };

    const owner = createPreparedFilesystemTransferActionExecutor({
      lifecycle,
      workingDirectory: directory,
      accessPolicy: { kind: 'restrictedRoots', roots: [sourceRoot, destinationRoot] },
    });
    const store = createActionOperationStore();
    let opCounter = 0;
    const runner = createActionOperationRunner({
      store,
      generateOperationId: () => `w53b-op-${++opCounter}`,
      resolveAction: actionId => ({
        actionId,
        title: actionId,
        operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'activity' } },
      }),
    });

    let inFlightDownload = 0;
    let peakDownload = 0;
    let inFlightUpload = 0;
    let peakUpload = 0;
    const nativeFetch = globalThis.fetch;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url.includes('/chunks/')) {
        inFlightDownload += 1;
        peakDownload = Math.max(peakDownload, inFlightDownload);
        await delay(15);
        try { return await nativeFetch(input, init); } finally { inFlightDownload -= 1; }
      }
      if (method === 'PUT' && url.includes('/imports/') && url.includes('/chunks/')) {
        inFlightUpload += 1;
        peakUpload = Math.max(peakUpload, inFlightUpload);
        await delay(15);
        try { return await nativeFetch(input, init); } finally { inFlightUpload -= 1; }
      }
      return nativeFetch(input, init);
    });

    try {
      const client = createPreparedFilesystemTransferClient({
        openMachineTunnel: async ({ targetMachineId }) => {
          const admission = { homeId: 'home-w53b', accountId: 'account-w53b', grantId: `${targetMachineId}-w53b` };
          const proxy = await startAdmittedTransferTcpProxy(() => rawLifecycle.resolveFiniteTransferApplicationTarget(
            admission.grantId, new AbortController().signal, admission));
          return { ...proxy, finiteAdmission: admission };
        },
        executeAction: async (actionId, input, context) => {
          if (actionId === 'action.operations.get') {
            return {
              ok: true as const,
              result: await createActionOperationRpcHandlers({
                store,
                runner,
                machineId: context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : '',
                resolveAccountId: async () => 'account-w53b',
              }).get({
                operationId: 'operationId' in Object(input) ? (input as { operationId: string }).operationId : '',
                waitForTerminal: true,
              }),
            };
          }
          return await runner.observe({
            actionId,
            scope: {
              accountId: 'account-w53b',
              machineId: context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : '',
            },
            execute: async ({ operationAcceptance, signal }) => projectPreparedFilesystemActionResult(await owner({
              actionId: actionId as 'daemon.filesystem.download' | 'daemon.filesystem.copy',
              input,
              context: {
                ...context,
                runtimeAccountId: 'account-w53b',
                operationAcceptance,
                signal,
              },
            })),
          });
        },
      });

      const copied = await client.copy({
        source: { serverId: 'home-w53b', machineId: 'machine-source', rootPath: sourceRoot, path: 'bundle' },
        destination: { serverId: 'home-w53b', machineId: 'machine-dest', rootPath: destinationRoot, path: 'bundle-copy' },
        overwrite: false,
        recursive: true,
      });

      expect(copied, JSON.stringify(copied)).toMatchObject({ success: true, status: 'completed' });
      expect(peakPrep).toBeGreaterThanOrEqual(4);
      expect(peakPrep).toBeLessThanOrEqual(6);
      expect(peakDownload).toBeGreaterThanOrEqual(4);
      expect(peakDownload).toBeLessThanOrEqual(6);
      expect(peakUpload).toBeGreaterThanOrEqual(4);
      expect(peakUpload).toBeLessThanOrEqual(6);

      for (const [name, expected] of expectedFiles) {
        expect(await readFile(join(destinationRoot, 'bundle-copy', name))).toEqual(expected);
      }
    } finally {
      fetchSpy.mockRestore();
      await rawLifecycle.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
