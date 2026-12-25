import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonFilesystemListDirectoryResponseSchema, DaemonFilesystemListRootsResponseSchema } from '@happier-dev/protocol/machines/fileBrowser';
import { createFilesystemEffectAdmission } from '../fileSystem/accessPolicy/filesystemEffectAdmission';

import { registerMachineFileBrowserHandlers } from './registerMachineFileBrowserHandlers';

type Handler = (data: unknown, context?: RpcHandlerContext) => Promise<unknown> | unknown;

const tempDirectories: string[] = [];

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'happier-machine-browser-'));
  tempDirectories.push(directory);
  return directory;
}

function createRegistrar(): { handlers: Map<string, Handler>; registrar: RpcHandlerRegistrar } {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registrar: {
      registerHandler(method, handler) {
        handlers.set(method, handler as Handler);
      },
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirectories.length > 0) {
    const directory = tempDirectories.pop();
    if (!directory) continue;
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('registerMachineFileBrowserHandlers', () => {
  it('lists a folder for an Action addressed to this Machine, by its admission or as its isolated reader', async () => {
    const root = createTempDirectory();
    mkdirSync(join(root, 'child'));
    const addressed = (machineId: string) => ({ v: 1, kind: 'targeted_action_rpc', target: { kind: 'machine', machineId },
      input: { machineId, path: root, includeFiles: false } });
    const admitted: RpcHandlerContext = { signal: new AbortController().signal, machineAdmission: { actorAccountId: 'account',
      custodianAccountId: 'account', machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true };
    const receiver = createRegistrar();
    registerMachineFileBrowserHandlers({ rpcHandlerManager: receiver.registrar, workingDirectory: root });
    const list = receiver.handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY)!;
    expect(await list(addressed('machine'), admitted)).toMatchObject({ ok: true, entries: [{ name: 'child' }] });
    expect(await list(addressed('another'), admitted)).toMatchObject({ errorCode: 'invalid_action_transport_input' });
    // The isolated reader answers one request the Machine already admitted, and holds no admission of its own.
    const isolated = createRegistrar();
    registerMachineFileBrowserHandlers({ rpcHandlerManager: isolated.registrar, workingDirectory: root, machineId: 'machine' });
    expect(await isolated.handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY)!(addressed('machine')))
      .toMatchObject({ ok: true, entries: [{ name: 'child' }] });
  });

  it.each(['~', '~/projects', '~\\projects'])('browses home intent %s inside the selected native identity', async (intent) => {
    const root = createTempDirectory();
    const memberHome = join(root, 'member-home');
    mkdirSync(join(memberHome, 'projects'), { recursive: true });
    mkdirSync(join(memberHome, 'projects', 'child'));
    vi.stubEnv('HOME', memberHome);
    vi.stubEnv('USERPROFILE', memberHome);
    const { handlers, registrar } = createRegistrar();
    registerMachineFileBrowserHandlers({ rpcHandlerManager: registrar, workingDirectory: memberHome });
    const result = DaemonFilesystemListDirectoryResponseSchema.parse(await handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY)!({
      path: intent, includeFiles: false,
    }));
    expect(result).toMatchObject({ ok: true, path: realpathSync(intent === '~' ? memberHome : join(memberHome, 'projects')) });
    if (!result.ok) throw new Error(result.error);
    expect(result.entries.map(entry => entry.name)).toEqual([intent === '~' ? 'projects' : 'child']);
  });

  it('uses the canonical 500-entry listing boundary for machine browsing', async () => {
    const root = createTempDirectory();
    for (let index = 1; index <= 500; index++) {
      writeFileSync(join(root, `f${String(index).padStart(4, '0')}.txt`), 'x');
    }
    const { handlers, registrar } = createRegistrar();
    registerMachineFileBrowserHandlers({ rpcHandlerManager: registrar, workingDirectory: root,
      deps: { resolveRoots: async () => [{ id: root, label: root, path: root }] } });
    const list = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY)!;
    for (const truncated of [false, true]) {
      if (truncated) writeFileSync(join(root, 'f0501.txt'), 'x');
      const result = DaemonFilesystemListDirectoryResponseSchema.parse(await list({ path: root, includeFiles: true }));
      expect(result).toMatchObject({ ok: true, truncated });
      if (!result.ok) throw new Error(result.error);
      expect(result.entries).toHaveLength(500);
      expect(result.entries.at(-1)?.name).toBe('f0500.txt');
    }
  });

  it('preserves filesystem admission cause in both file browser result readers', async () => {
    const { handlers, registrar } = createRegistrar();
    registerMachineFileBrowserHandlers({ rpcHandlerManager: registrar, workingDirectory: '/workspace',
      effectAdmission: createFilesystemEffectAdmission() });
    for (const [method, schema] of [
      [RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS, DaemonFilesystemListRootsResponseSchema],
      [RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, DaemonFilesystemListDirectoryResponseSchema],
    ] as const) {
      expect(schema.parse(await handlers.get(method)!({ path: '/workspace' }))).toMatchObject({
        ok: false, errorCode: 'filesystem_identity_custody_unavailable', details: { reason: 'requester_identity_unavailable' },
      });
    }
  });
  it('carries the OS reason code when a browsed directory no longer exists', async () => {
    const root = createTempDirectory();
    const { handlers, registrar } = createRegistrar();
    registerMachineFileBrowserHandlers({
      rpcHandlerManager: registrar,
      workingDirectory: root,
      deps: { resolveRoots: async () => [{ id: root, label: root, path: root }] },
    });
    const listDirectory = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY);
    if (!listDirectory) throw new Error('expected machine file browser directory handler');
    await expect(listDirectory({ path: join(root, 'missing') })).resolves.toMatchObject({
      ok: false,
      errorCode: 'ENOENT',
    });
  });

  it('dispatches machine file-browser RPCs through ActionSpec when an executor is provided', async () => {
    const execute = vi.fn(async () => ({
      ok: true,
      result: { ok: true, roots: [] },
    }));
    const { handlers, registrar } = createRegistrar();

    registerMachineFileBrowserHandlers({
      rpcHandlerManager: registrar,
      workingDirectory: '/tmp',
      actionExecutor: { execute },
    } as any);

    const listRoots = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS);
    if (!listRoots) {
      throw new Error('expected machine file-browser root handler');
    }

    await expect(listRoots({})).resolves.toEqual({ ok: true, roots: [] });

    expect(execute).toHaveBeenCalledWith(
      'daemon.filesystem.listRoots',
      {},
      expect.objectContaining({ surface: 'rpc' }),
    );
  });

  it('registers machine-root browse handlers and lists directories lazily', async () => {
    const root = createTempDirectory();
    mkdirSync(join(root, 'folder'));
    writeFileSync(join(root, 'notes.txt'), 'hello');
    const resolvedRoot = realpathSync(root);
    const { handlers, registrar } = createRegistrar();

    registerMachineFileBrowserHandlers({
      rpcHandlerManager: registrar,
      workingDirectory: root,
      deps: {
        resolveRoots: async () => [{ id: root, label: root, path: root }],
        maxEntries: 200,
        statConcurrency: 4,
        platform: 'darwin',
      },
    });

    expect(handlers.has(RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS)).toBe(true);
    expect(handlers.has(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY)).toBe(true);

    const listRoots = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS);
    const listDirectory = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY);
    if (!listRoots || !listDirectory) {
      throw new Error('expected machine file browser handlers to be registered');
    }

    await expect(listRoots({})).resolves.toEqual({
      ok: true,
      roots: [{ id: root, label: root, path: root }],
    });

    await expect(listDirectory({ path: root, includeFiles: false })).resolves.toEqual({
      ok: true,
      path: resolvedRoot,
      entries: [
        {
          name: 'folder',
          path: join(resolvedRoot, 'folder'),
          type: 'directory',
          size: expect.any(Number),
          modified: expect.any(Number),
        },
      ],
      truncated: false,
    });
  });

  it.skipIf(process.platform === 'win32')('lists the literal directory when a trimmed sibling also exists', async () => {
    const root = realpathSync(createTempDirectory());
    const ordinary = join(root, 'folder');
    const spaced = join(root, 'folder ');
    mkdirSync(join(ordinary, 'ordinary-child'), { recursive: true });
    mkdirSync(join(spaced, 'literal-child'), { recursive: true });
    vi.stubEnv('HOME', root);
    const { handlers, registrar } = createRegistrar();

    registerMachineFileBrowserHandlers({
      rpcHandlerManager: registrar,
      workingDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });

    const listDirectory = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY);
    if (!listDirectory) throw new Error('expected machine file browser directory handler to be registered');

    await expect(listDirectory({ path: root, includeFiles: false })).resolves.toMatchObject({
      ok: true,
      entries: [
        { name: 'folder', path: ordinary, type: 'directory' },
        { name: 'folder ', path: spaced, type: 'directory' },
      ],
    });
    for (const path of [spaced, '~/folder ', '~\\folder ']) {
      await expect(listDirectory({ path, includeFiles: false })).resolves.toMatchObject({
        ok: true,
        path: spaced,
        entries: [{ name: 'literal-child', path: join(spaced, 'literal-child'), type: 'directory' }],
      });
    }
  });

  it('uses the injected platform consistently for both roots and directory browsing', async () => {
    const { handlers, registrar } = createRegistrar();
    const seenPlatforms: Array<NodeJS.Platform | undefined> = [];
    const seenWorkingDirectories: Array<string | undefined> = [];

    registerMachineFileBrowserHandlers({
      rpcHandlerManager: registrar,
      workingDirectory: '/tmp',
      deps: {
        resolveRoots: async (input) => {
          seenPlatforms.push(input?.platform);
          seenWorkingDirectories.push(input?.workingDirectory);
          return [{ id: '/', label: '/', path: '/' }];
        },
        maxEntries: 200,
        statConcurrency: 4,
        platform: 'win32',
      },
    });

    const listRoots = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS);
    const listDirectory = handlers.get(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY);
    if (!listRoots || !listDirectory) {
      throw new Error('expected machine file browser handlers to be registered');
    }

    await listRoots({});
    await listDirectory({ path: '/', includeFiles: false });

    expect(seenPlatforms).toEqual(['win32', 'win32']);
    expect(seenWorkingDirectories).toEqual(['/tmp', '/tmp']);
  });
});
