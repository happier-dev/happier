import { afterEach, describe, expect, it, vi } from 'vitest';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { createFilesystemOwnerRpcContext, registerOwnerFilesystemRpcHandlers as registerFileSystemHandlers } from './fileSystem.testkit';
import { registerWriteFileHandler } from './fileSystem/writeFileHandler';
import { writeFileForRpc } from './fileSystem/writeFileForRpc';
import { executeFilesystemMutationAction, type FilesystemMutationDeps } from './fileSystem/pathMutationHandlers';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { FILESYSTEM_MUTATION_ACTION_IDS, FilesystemWriteFileInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { accountSettingsParse } from '@happier-dev/protocol';
import type { RpcActionExecutor } from './_actionDispatchAdapter';

type Handler = (data: any) => Promise<any>;

afterEach(() => {
  vi.doUnmock('fs/promises');
  vi.resetModules();
});

/** An Action settles a refusal as `ok: false`; a direct call and the older RPCs keep the `success: false` receipt. */
const refused = (errorCode?: string) => (value: unknown) => value !== null && typeof value === 'object'
  && (Reflect.get(value, 'ok') === false || Reflect.get(value, 'success') === false)
  && (errorCode === undefined || Reflect.get(value, 'errorCode') === errorCode);

function createRpcHandlerManager(): { handlers: Map<string, Handler>; registerHandler: (method: string, handler: Handler) => void } {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
}

function createMutationExecutor(
  deps: FilesystemMutationDeps,
  options?: Readonly<{ requireApproval?: true; approvalsCreate?: Parameters<typeof createActionExecutor>[0]['approvalsCreate'] }>,
): RpcActionExecutor {
  const { executor } = createCliActionExecutorHarness({
    token: 'admitted-daemon', sessionId: '', mode: 'plain', ctx: null,
    actionsSettingsProvider: createActionSettingsProvider({
      scopeKey: resolveAccountSettingsScopeKeyForToken('admitted-daemon'),
      accountSettings: accountSettingsParse({
      actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: options?.requireApproval ? {} : {
        'daemon.filesystem.createDirectory': ['rpc'], 'daemon.filesystem.rename': ['rpc'],
        'daemon.filesystem.delete': ['rpc'], 'daemon.filesystem.copy': ['rpc'],
        'daemon.filesystem.writeFile': ['rpc'],
      } },
    }) }),
  }, {
    filesystemActionExecute: request => {
      if (request.actionId === 'daemon.filesystem.writeFile') {
        return writeFileForRpc(FilesystemWriteFileInputSchema.parse(request.input), deps);
      }
      const actionId = FILESYSTEM_MUTATION_ACTION_IDS.find(id => id === request.actionId);
      if (!actionId) return Promise.resolve({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' });
      return executeFilesystemMutationAction({ ...deps, actionId, input: request.input });
    },
    ...(options?.approvalsCreate ? { approvalsCreate: options.approvalsCreate } : {}),
  });
  return {
    execute: (actionId, input, context) => executor.execute(actionId, input, {
      ...context, serverId: 'home', runtimeAccountId: 'account', actionRequestId: 'filesystem-request',
      externalActionTarget: { kind: 'machine', machineId: 'machine' },
    }),
  };
}

function mutationDeps(workingDirectory: string): FilesystemMutationDeps {
  return { workingDirectory, accessPolicy: { kind: 'osUser' },
    getAdditionalAllowedReadDirs: () => [], getAdditionalAllowedWriteDirs: () => [] };
}

describe('qualified checkout filesystem admission', () => {
  it('denies Account automation raw file writes while preserving present-person writes', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-raw-authority-'));
    const path = join(workspace, 'authority-sentinel');
    const mgr = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain', logger: () => {},
      // Home authentication/current Machine admission is the network boundary;
      // receiving RPC, Action adapters and filesystem effects remain real.
      authorizeRequest: async () => ({ ok: true }),
    });
    registerWriteFileHandler(mgr, { workingDirectory: workspace, accessPolicy: { kind: 'osUser' },
      getAdditionalAllowedWriteDirs: () => [], mutationMachineId: 'machine' });
    const write = (callerAuthority: 'present_user' | 'account_automation', content: string) => mgr.handleRequest({
      method: `machine:${RPC_METHODS.WRITE_FILE}`, params: { path, content: Buffer.from(content).toString('base64') },
      callerAuthority,
      machineAdmission: { actorAccountId: 'actor', custodianAccountId: 'actor', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
    });
    try {
      await expect(write('present_user', 'person-admitted')).resolves.toMatchObject({ success: true });
      expect(readFileSync(path, 'utf8')).toBe('person-admitted');
      const response = await write('account_automation', 'automated-raw-overwrite');
      expect({ response, contents: readFileSync(path, 'utf8') }).toMatchObject({
        response: { errorCode: RPC_ERROR_CODES.FORBIDDEN }, contents: 'person-admitted',
      });
      await expect(mgr.invokeLocal(RPC_METHODS.WRITE_FILE, {
        path, content: Buffer.from('local-automated-raw-overwrite').toString('base64'),
      }, { localActionContext: { authority: 'account_automation' }, rpcContext: {
        ...createFilesystemOwnerRpcContext(), callerAuthority: 'account_automation',
        machineAdmission: { actorAccountId: 'actor', custodianAccountId: 'actor', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      } }))
        .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(readFileSync(path, 'utf8')).toBe('person-admitted');
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it.each(['clone', '.dev/worktree/branch', 'copy-export'])('reads and mutates the admitted %s root rather than the daemon default', async (checkout) => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-qualified-checkout-'));
    const rootPath = join(workspace, checkout);
    mkdirSync(rootPath, { recursive: true });
    const bytes = Buffer.from([0, 255, 128, 10]);
    writeFileSync(join(rootPath, 'README'), bytes);
    writeFileSync(join(workspace, 'outside'), 'outside');
    symlinkSync(join(workspace, 'outside'), join(rootPath, 'outside-link'));
    const deps = mutationDeps(workspace);
    const mgr = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain' });
    const registration = registerFileSystemHandlers(mgr, workspace, {
      resolveMutationActionExecutor: () => createMutationExecutor(deps), mutationMachineId: 'machine',
    });
    try {
      // The predecessor's rootless OS-user read remains usable.
      await expect(mgr.invokeLocal(RPC_METHODS.READ_FILE, { path: join(rootPath, 'README') }))
        .resolves.toEqual({ success: true, content: bytes.toString('base64') });
      for (const method of ['daemon.filesystem.readFile', RPC_METHODS.READ_FILE]) {
        await expect(mgr.invokeLocal(method, { rootPath, path: 'README' }))
          .resolves.toEqual({ success: true, content: bytes.toString('base64') });
        await expect(mgr.invokeLocal(method, { rootPath, path: join(workspace, 'outside') }))
          .resolves.toSatisfy(refused());
      }
      await expect(mgr.invokeLocal('daemon.filesystem.writeFile', { rootPath, path: 'notes', content: bytes.toString('base64'), expectedHash: null }))
        .resolves.toMatchObject({ success: true });
      expect(readFileSync(join(rootPath, 'notes'))).toEqual(bytes);
      await expect(mgr.invokeLocal(RPC_METHODS.LIST_DIRECTORY, { rootPath, path: '.' }))
        .resolves.toMatchObject({ success: true, entries: expect.arrayContaining([expect.objectContaining({ name: 'notes', type: 'file' })]) });
      await expect(mgr.invokeLocal('daemon.filesystem.getDirectoryTree', { rootPath, path: '.', maxDepth: 1 }))
        .resolves.toMatchObject({ success: true, tree: { path: rootPath, children: expect.arrayContaining([expect.objectContaining({ name: 'README' })]) } });
      await expect(mgr.invokeLocal('daemon.filesystem.createDirectory', { rootPath, path: 'folder' })).resolves.toEqual({ success: true });
      await expect(mgr.invokeLocal('daemon.filesystem.rename', { rootPath, from: 'notes', to: 'folder/renamed', overwrite: false })).resolves.toEqual({ success: true });
      expect(readFileSync(join(rootPath, 'folder', 'renamed'))).toEqual(bytes);
      await expect(mgr.invokeLocal('daemon.filesystem.delete', { rootPath, path: 'folder', recursive: true })).resolves.toEqual({ success: true });
      expect(existsSync(join(rootPath, 'folder'))).toBe(false);
      for (const method of ['daemon.filesystem.writeFile', RPC_METHODS.WRITE_FILE]) {
        await expect(mgr.invokeLocal(method, { rootPath, path: '../escaped', content: bytes.toString('base64') }))
          .resolves.toSatisfy(refused());
      }
      await expect(mgr.invokeLocal(RPC_METHODS.LIST_DIRECTORY, { rootPath, path: '..' })).resolves.toSatisfy(refused());
      await expect(mgr.invokeLocal('daemon.filesystem.getDirectoryTree', { rootPath, path: '..', maxDepth: 0 })).resolves.toSatisfy(refused());
      await expect(mgr.invokeLocal('daemon.filesystem.createDirectory', { rootPath, path: '../escaped' })).resolves.toSatisfy(refused());
      await expect(mgr.invokeLocal('daemon.filesystem.rename', { rootPath, from: 'README', to: '../escaped', overwrite: false })).resolves.toSatisfy(refused());
      await expect(mgr.invokeLocal('daemon.filesystem.delete', { rootPath, path: join(workspace, 'outside'), recursive: false })).resolves.toSatisfy(refused());
      await expect(mgr.invokeLocal('daemon.filesystem.readFile', { rootPath, path: 'outside-link' })).resolves.toSatisfy(refused('access_denied'));
      await expect(mgr.invokeLocal('daemon.filesystem.writeFile', { rootPath, path: 'outside-link', content: bytes.toString('base64') })).resolves.toSatisfy(refused('access_denied'));
      await expect(mgr.invokeLocal('daemon.filesystem.copy', { rootPath, from: 'README', to: 'copied', recursive: false, overwrite: false })).resolves.toEqual({ success: true });
      expect(readFileSync(join(rootPath, 'copied'))).toEqual(bytes);
      await expect(mgr.invokeLocal('daemon.filesystem.copy', { rootPath, from: 'README', to: '../escaped', recursive: false, overwrite: false })).resolves.toSatisfy(refused());
      expect(readFileSync(join(workspace, 'outside'), 'utf8')).toBe('outside');
      // A supplied root cannot widen the host's restricted-root policy.
      const restricted = { ...deps, accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } as const };
      await expect(writeFileForRpc({ rootPath: workspace, path: 'outside', content: bytes.toString('base64') }, restricted))
        .resolves.toSatisfy(refused());
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe('filesystem path mutations', () => {
  it('replaces an overwritten directory entry and keeps that destination intact when the next staged copy is invalid', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-copy-replace-'));
    const bytes = Buffer.from([0, 255, 128, 10]);
    mkdirSync(join(workspace, 'source', '~'), { recursive: true });
    mkdirSync(join(workspace, 'source', 'deep'));
    mkdirSync(join(workspace, 'destination'));
    writeFileSync(join(workspace, 'source', 'binary'), bytes);
    writeFileSync(join(workspace, 'source', '~', 'binary'), bytes);
    for (const name of ['.git', 'node_modules', '.hidden']) {
      mkdirSync(join(workspace, 'source', name));
      writeFileSync(join(workspace, 'source', name, 'binary-child'), bytes);
    }
    writeFileSync(join(workspace, 'target.bin'), bytes);
    writeFileSync(join(workspace, 'destination', 'old-sentinel'), 'must not merge');
    symlinkSync('~/binary', join(workspace, 'source', 'literal-link'));
    symlinkSync('../../target.bin', join(workspace, 'source', 'deep', 'link'));
    try {
      const copy = (from: string) => executeFilesystemMutationAction({ ...mutationDeps(workspace),
        actionId: 'daemon.filesystem.copy', input: { rootPath: workspace,
          from, to: 'destination', overwrite: true, recursive: true },
      });
      await expect(copy('source')).resolves.toEqual({ success: true });
      expect(existsSync(join(workspace, 'destination', 'old-sentinel'))).toBe(false);
      expect(readFileSync(join(workspace, 'destination', 'binary'))).toEqual(bytes);
      for (const name of ['.git', 'node_modules', '.hidden']) {
        expect(readFileSync(join(workspace, 'destination', name, 'binary-child'))).toEqual(bytes);
      }
      expect(readlinkSync(join(workspace, 'destination', 'literal-link'))).toBe('~/binary');
      await expect(copy('source/deep')).resolves.toSatisfy(refused());
      expect(readFileSync(join(workspace, 'destination', 'binary'))).toEqual(bytes);
      expect(readFileSync(join(workspace, 'destination', 'literal-link'))).toEqual(bytes);
      expect(readFileSync(join(workspace, 'source', 'binary'))).toEqual(bytes);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it('preserves literal copied links and refuses links whose prospective target escapes the declared root', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-copy-links-'));
    const bytes = Buffer.from([0, 255, 128, 10]);
    mkdirSync(join(workspace, 'source', 'deep'), { recursive: true });
    mkdirSync(join(workspace, 'source', '~'));
    writeFileSync(join(workspace, 'source', '~', 'binary'), bytes);
    writeFileSync(join(workspace, 'target.bin'), bytes);
    symlinkSync('~/binary', join(workspace, 'source', 'literal-link'));
    symlinkSync('../../target.bin', join(workspace, 'source', 'deep', 'escaping-after-copy'));
    try {
      await expect(executeFilesystemMutationAction({ ...mutationDeps(workspace),
        actionId: 'daemon.filesystem.copy', input: { rootPath: workspace,
          from: 'source/deep/escaping-after-copy', to: 'copied-link', overwrite: false, recursive: false },
      })).resolves.toSatisfy(refused());
      expect(existsSync(join(workspace, 'copied-link'))).toBe(false);
      await expect(executeFilesystemMutationAction({ ...mutationDeps(workspace),
        actionId: 'daemon.filesystem.copy', input: { rootPath: workspace,
          from: 'source/literal-link', to: 'copied/literal-link', overwrite: false, recursive: false },
      })).resolves.toEqual({ success: true });
      expect(readlinkSync(join(workspace, 'copied', 'literal-link'))).toBe('~/binary');
      expect(readFileSync(join(workspace, 'source', 'literal-link'))).toEqual(bytes);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it('copies binary files into missing destination parents through the canonical local effect owner', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-copy-missing-parents-'));
    const bytes = Buffer.from([0, 255, 128, 10]);
    writeFileSync(join(workspace, 'source.bin'), bytes);
    try {
      await expect(executeFilesystemMutationAction({ ...mutationDeps(workspace),
        actionId: 'daemon.filesystem.copy', input: { rootPath: workspace, from: 'source.bin',
          to: 'missing/deep/copy.bin', overwrite: false, recursive: false },
      })).resolves.toEqual({ success: true });
      expect(readFileSync(join(workspace, 'missing', 'deep', 'copy.bin'))).toEqual(bytes);
      expect(readFileSync(join(workspace, 'source.bin'))).toEqual(bytes);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it.each(['daemon.filesystem.createDirectory', 'daemon.filesystem.writeFile'] as const)('requires the current full owner for %s and leaves effects untouched while canonical approval is pending', async (actionId) => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-live-owner-'));
    const mgr = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain' });
    let owner: RpcActionExecutor | null = null;
    const requests: unknown[] = [];
    const registration = registerFileSystemHandlers(mgr, workspace, {
      mutationMachineId: 'machine', resolveMutationActionExecutor: () => owner,
    });
    const input = { rootPath: workspace, path: 'pending', ...(actionId === 'daemon.filesystem.writeFile'
      ? { content: Buffer.from('retained exact bytes').toString('base64'), expectedHash: null } : {}) };
    try {
      await expect(mgr.invokeLocal(actionId, input)).resolves.toMatchObject({
        ok: false, errorCode: 'filesystem_action_owner_unavailable',
      });
      expect(existsSync(join(workspace, 'pending'))).toBe(false);
      owner = createMutationExecutor(mutationDeps(workspace), { requireApproval: true,
        // Approval Artifact persistence is the genuine external boundary.
        approvalsCreate: async ({ request }) => { requests.push(request); return { artifactId: 'approval' }; },
      });
      await expect(mgr.invokeLocal(actionId, input)).resolves.toMatchObject({
        kind: 'approval_request_created', artifactId: 'approval', actionId,
      });
      expect(requests).toEqual([expect.objectContaining({ actionArgs: input })]);
      expect(existsSync(join(workspace, 'pending'))).toBe(false);
      owner = null;
      await expect(mgr.invokeLocal(actionId, input)).resolves.toMatchObject({
        ok: false, errorCode: 'filesystem_action_owner_unavailable',
      });
      await expect(mgr.invokeLocal(actionId === 'daemon.filesystem.writeFile' ? RPC_METHODS.WRITE_FILE : RPC_METHODS.CREATE_DIRECTORY,
        { path: 'legacy', ...(actionId === 'daemon.filesystem.writeFile' ? { content: Buffer.from('legacy').toString('base64') } : {}) }))
        .resolves.toMatchObject({ success: true });
      expect(existsSync(join(workspace, 'pending'))).toBe(false);
      expect(existsSync(join(workspace, 'legacy'))).toBe(true);
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('uses the supplied Action executor authority for every registered mutation', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-action-dispatch-'));
    const executorRoot = mkdtempSync(join(tmpdir(), 'happier-files-executor-root-'));
    const mgr = createRpcHandlerManager();
    const registration = registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace, {
      actionExecutor: {
        async execute(actionId, input) {
          const mutationId = FILESYSTEM_MUTATION_ACTION_IDS.find((id) => id === actionId);
          if (!mutationId) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return {
            ok: true,
            result: await executeFilesystemMutationAction({
              actionId: mutationId, input, workingDirectory: executorRoot,
              accessPolicy: { kind: 'restrictedRoots', roots: [executorRoot] },
              getAdditionalAllowedReadDirs: () => [], getAdditionalAllowedWriteDirs: () => [],
            }),
          };
        },
      },
    });
    try {
      writeFileSync(join(workspace, 'source'), 'retain');
      const requests = [
        ['daemon.filesystem.createDirectory', { rootPath: workspace, path: 'denied' }],
        ['daemon.filesystem.rename', { rootPath: workspace, from: 'source', to: 'renamed', overwrite: false }],
        ['daemon.filesystem.delete', { rootPath: workspace, path: 'source', recursive: false }],
        ['daemon.filesystem.copy', { rootPath: workspace, from: 'source', to: 'copy', overwrite: false, recursive: false }],
      ] as const;
      for (const [method, input] of requests) {
        const handler = mgr.handlers.get(method);
        if (!handler) throw new Error(`expected ${method} Action handler`);
        await expect(handler(input)).resolves.toSatisfy(refused('access_denied'));
      }
      expect(readFileSync(join(workspace, 'source'), 'utf8')).toBe('retain');
      expect(existsSync(join(workspace, 'denied'))).toBe(false);
      expect(existsSync(join(workspace, 'renamed'))).toBe(false);
      expect(existsSync(join(workspace, 'copy'))).toBe(false);
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(executorRoot, { recursive: true, force: true });
    }
  });

  it('dispatches registered mutation Actions to the real filesystem with strict captured roots', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-actions-'));
    const outside = mkdtempSync(join(tmpdir(), 'happier-files-outside-'));
    const mgr = createRpcHandlerManager();
    const registration = registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace, {
      actionExecutor: createMutationExecutor(mutationDeps(workspace)),
    });
    const invoke = async (method: string, input: unknown) => {
      const handler = mgr.handlers.get(method);
      if (!handler) throw new Error(`expected ${method} Action handler`);
      return await handler(input);
    };
    try {
      await expect(invoke('daemon.filesystem.createDirectory', { rootPath: workspace, path: 'nested' })).resolves.toEqual({ success: true });
      const bytes = Buffer.from([0, 255, 128, 10]);
      writeFileSync(join(workspace, 'source.bin'), bytes);
      writeFileSync(join(workspace, 'destination.bin'), 'retain');
      await expect(invoke('daemon.filesystem.rename', {
        rootPath: workspace, from: 'source.bin', to: 'destination.bin', overwrite: false,
      })).resolves.toSatisfy(refused());
      expect(readFileSync(join(workspace, 'destination.bin'), 'utf8')).toBe('retain');
      await expect(invoke('daemon.filesystem.copy', {
        rootPath: workspace, from: 'source.bin', to: 'nested/copy.bin', overwrite: false, recursive: false,
      })).resolves.toEqual({ success: true });
      expect(readFileSync(join(workspace, 'nested/copy.bin'))).toEqual(bytes);
      await expect(invoke('daemon.filesystem.delete', { rootPath: workspace, path: 'nested', recursive: false })).resolves.toSatisfy(refused());
      await expect(invoke('daemon.filesystem.delete', { rootPath: workspace, path: 'nested', recursive: true })).resolves.toEqual({ success: true });
      expect(existsSync(join(workspace, 'nested'))).toBe(false);
      await expect(invoke('daemon.filesystem.copy', {
        rootPath: workspace, from: 'source.bin', to: join(outside, 'leak.bin'), overwrite: false, recursive: false,
      })).resolves.toSatisfy(refused());
      await expect(invoke('daemon.filesystem.copy', {
        rootPath: workspace, from: '.', to: 'root-copy', overwrite: false, recursive: true,
      })).resolves.toSatisfy(refused());
      await expect(invoke('daemon.filesystem.delete', { rootPath: workspace, path: '.', recursive: true })).resolves.toSatisfy(refused());
      expect(existsSync(join(outside, 'leak.bin'))).toBe(false);
      await expect(invoke('daemon.filesystem.createDirectory', {
        rootPath: workspace, path: 'invalid', unauthorized: true,
      })).resolves.toSatisfy(refused());
      await expect(invoke('daemon.filesystem.rename', {
        rootPath: workspace, from: 'source.bin', to: 'missing-flag.bin',
      })).resolves.toSatisfy(refused());
      await expect(invoke('copyPath', {
        from: 'source.bin', to: 'missing-root.bin', overwrite: false, recursive: false,
      })).resolves.toSatisfy(refused('invalid_input'));
      expect(existsSync(join(workspace, 'missing-root.bin'))).toBe(false);
      expect(existsSync(join(workspace, 'invalid'))).toBe(false);
      expect(existsSync(join(workspace, 'source.bin'))).toBe(true);
      const unrootedRequests = [
        ['daemon.filesystem.createDirectory', { path: 'implicit-root' }],
        ['daemon.filesystem.rename', { from: 'source.bin', to: 'implicit-root.bin', overwrite: false }],
        ['daemon.filesystem.delete', { path: 'source.bin', recursive: false }],
        ['daemon.filesystem.copy', { from: 'source.bin', to: 'implicit-copy.bin', overwrite: false, recursive: false }],
      ] as const;
      for (const [method, input] of unrootedRequests) {
        await expect(invoke(method, input)).resolves.toSatisfy(refused('invalid_input'));
      }
      expect(existsSync(join(workspace, 'implicit-root'))).toBe(false);
      expect(existsSync(join(workspace, 'implicit-root.bin'))).toBe(false);
      expect(existsSync(join(workspace, 'implicit-copy.bin'))).toBe(false);
      expect(readFileSync(join(workspace, 'source.bin'))).toEqual(bytes);
      // Incumbent methods translate historical missing-root/choice fields only
      // at the alias seam, while keeping the same mutation owner.
      await expect(invoke(RPC_METHODS.CREATE_DIRECTORY, { path: 'legacy' })).resolves.toEqual({ success: true });
      await expect(invoke(RPC_METHODS.RENAME_PATH, { from: 'source.bin', to: 'legacy/source.bin' })).resolves.toEqual({ success: true });
      expect(readFileSync(join(workspace, 'legacy/source.bin'))).toEqual(bytes);
      await expect(invoke(RPC_METHODS.DELETE_PATH, { path: 'legacy/source.bin' })).resolves.toEqual({ success: true });
      expect(existsSync(join(workspace, 'legacy/source.bin'))).toBe(false);
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('does not destroy an overwrite destination when the rename source is missing or contains it', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-rename-safe-'));
    const mgr = createRpcHandlerManager();
    const registration = registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);
    try {
      mkdirSync(join(workspace, 'parent'));
      writeFileSync(join(workspace, 'parent/source.bin'), 'retain');
      const rename = mgr.handlers.get(RPC_METHODS.RENAME_PATH);
      if (!rename) throw new Error('expected rename handler');
      await expect(rename({ from: 'missing', to: 'parent', overwrite: true })).resolves.toSatisfy(refused());
      expect(readFileSync(join(workspace, 'parent/source.bin'), 'utf8')).toBe('retain');
      await expect(rename({ from: 'parent/source.bin', to: 'parent', overwrite: true })).resolves.toSatisfy(refused());
      expect(readFileSync(join(workspace, 'parent/source.bin'), 'utf8')).toBe('retain');
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it.each(['osUser', 'restrictedRoots'] as const)('preserves incumbent alias %s admission without weakening semantic roots', async kind => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-legacy-root-'));
    const outside = mkdtempSync(join(tmpdir(), 'happier-files-legacy-outside-'));
    const mgr = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain' });
    const registration = registerFileSystemHandlers(mgr, workspace, {
      accessPolicy: kind === 'osUser' ? { kind } : { kind, roots: [workspace, outside] },
      actionExecutor: createMutationExecutor({ ...mutationDeps(workspace),
        accessPolicy: kind === 'osUser' ? { kind } : { kind, roots: [workspace, outside] } }),
    });
    const invoke = (method: string, input: unknown) => mgr.invokeLocal(method, input);
    try {
      const nested = join(outside, 'nested');
      await expect(invoke('daemon.filesystem.createDirectory', { rootPath: workspace, path: nested })).resolves.toSatisfy(refused());
      await expect(invoke(RPC_METHODS.CREATE_DIRECTORY, { path: nested })).resolves.toEqual({ success: true });
      await expect(invoke(RPC_METHODS.CREATE_DIRECTORY, { rootPath: workspace, path: join(outside, 'rooted-alias') })).resolves.toSatisfy(refused());
      await expect(invoke(RPC_METHODS.CREATE_DIRECTORY, { path: join(outside, 'spoofed-scope'), incumbentPolicyScope: true })).resolves.toSatisfy(refused('invalid_input'));
      expect(existsSync(join(outside, 'rooted-alias'))).toBe(false);
      expect(existsSync(join(outside, 'spoofed-scope'))).toBe(false);
      const bytes = Buffer.from([255, 0, 128]);
      const source = join(nested, 'source.bin');
      const destination = join(workspace, 'moved.bin');
      writeFileSync(source, bytes);
      if (kind === 'restrictedRoots') {
        const unauthorized = join(tmpdir(), `happier-files-unadmitted-${basename(workspace)}`, 'denied.bin');
        await expect(invoke(RPC_METHODS.RENAME_PATH, { from: source, to: unauthorized })).resolves.toSatisfy(refused('access_denied'));
        expect(readFileSync(source)).toEqual(bytes);
        expect(existsSync(unauthorized)).toBe(false);
      }
      await expect(invoke('daemon.filesystem.rename', { rootPath: workspace, from: source, to: destination, overwrite: false })).resolves.toSatisfy(refused());
      await expect(invoke(RPC_METHODS.RENAME_PATH, { from: source, to: destination })).resolves.toEqual({ success: true });
      expect(readFileSync(destination)).toEqual(bytes);
      await expect(invoke(RPC_METHODS.DELETE_PATH, { path: nested, recursive: true })).resolves.toEqual({ success: true });
      expect(existsSync(nested)).toBe(false);
      if (kind === 'restrictedRoots') {
        await expect(invoke(RPC_METHODS.DELETE_PATH, { path: outside, recursive: true })).resolves.toSatisfy(refused('root_refused'));
      }
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses copy through nested symlinks outside the declared root and requires explicit recursion', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-copy-confined-'));
    const outside = mkdtempSync(join(tmpdir(), 'happier-files-copy-outside-'));
    const mgr = createRpcHandlerManager();
    const registration = registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace, {
      actionExecutor: createMutationExecutor(mutationDeps(workspace)),
    });
    try {
      mkdirSync(join(workspace, 'source'));
      writeFileSync(join(workspace, 'source/file.bin'), Buffer.from([0, 255]));
      writeFileSync(join(outside, 'secret'), 'private');
      symlinkSync(outside, join(workspace, 'source/outside'), 'junction');
      const copy = mgr.handlers.get('copyPath');
      if (!copy) throw new Error('expected copy Action handler');
      await expect(copy({ rootPath: workspace, from: 'source', to: 'copy', overwrite: false, recursive: false })).resolves.toSatisfy(refused());
      await expect(copy({ rootPath: workspace, from: 'source', to: 'copy', overwrite: false, recursive: true })).resolves.toSatisfy(refused());
      expect(existsSync(join(workspace, 'copy/outside'))).toBe(false);
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('copies directory bytes recursively and refuses overwrite conflicts through the registered Action', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-copy-tree-'));
    const mgr = createRpcHandlerManager();
    const registration = registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace, {
      actionExecutor: createMutationExecutor(mutationDeps(workspace)),
    });
    try {
      mkdirSync(join(workspace, 'source/nested'), { recursive: true });
      const bytes = Buffer.from([255, 0, 254, 128]);
      writeFileSync(join(workspace, 'source/nested/binary'), bytes);
      const copy = mgr.handlers.get('copyPath');
      if (!copy) throw new Error('expected copy Action handler');
      const input = { rootPath: workspace, from: 'source', to: 'copy', overwrite: false, recursive: true };
      await expect(copy(input)).resolves.toEqual({ success: true });
      expect(readFileSync(join(workspace, 'copy/nested/binary'))).toEqual(bytes);
      writeFileSync(join(workspace, 'copy/nested/binary'), 'retain');
      await expect(copy(input)).resolves.toSatisfy(refused());
      expect(readFileSync(join(workspace, 'copy/nested/binary'), 'utf8')).toBe('retain');
      await expect(copy({ ...input, overwrite: true })).resolves.toEqual({ success: true });
      expect(readFileSync(join(workspace, 'copy/nested/binary'))).toEqual(bytes);
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('admits the declared root under both source and destination policies and protects configured roots', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-action-policy-'));
    const readOnly = mkdtempSync(join(tmpdir(), 'happier-files-action-readonly-'));
    const mgr = createRpcHandlerManager();
    const registration = registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace, {
      accessPolicy: { kind: 'restrictedRoots', roots: [workspace] },
      getAdditionalAllowedReadDirs: () => [readOnly],
      actionExecutor: createMutationExecutor({ ...mutationDeps(workspace),
        accessPolicy: { kind: 'restrictedRoots', roots: [workspace] }, getAdditionalAllowedReadDirs: () => [readOnly] }),
    });
    try {
      writeFileSync(join(readOnly, 'source'), 'private');
      const copy = mgr.handlers.get('copyPath');
      const remove = mgr.handlers.get(RPC_METHODS.DELETE_PATH);
      if (!copy || !remove) throw new Error('expected mutation Action handlers');
      await expect(copy({ rootPath: readOnly, from: 'source', to: 'copy', overwrite: false, recursive: false })).resolves.toSatisfy(refused());
      expect(existsSync(join(readOnly, 'copy'))).toBe(false);
      await expect(copy({ rootPath: workspace, from: join(readOnly, 'source'), to: 'copy', overwrite: false, recursive: false })).resolves.toSatisfy(refused());
      expect(existsSync(join(workspace, 'copy'))).toBe(false);
      await expect(remove({ rootPath: workspace, path: '.', recursive: true })).resolves.toSatisfy(refused('root_refused'));
      expect(readFileSync(join(readOnly, 'source'), 'utf8')).toBe('private');
    } finally {
      await registration.dispose();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(readOnly, { recursive: true, force: true });
    }
  });

  it('statFile returns exists=false for missing paths', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');

      const result = await statFile({ path: 'missing.txt' });
      expect(result).toMatchObject({ success: true, exists: false });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('statFile returns file metadata for existing files', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      writeFileSync(join(workspace, 'file.txt'), 'hello\n', 'utf8');

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');

      const result = await statFile({ path: 'file.txt' });
      expect(result).toMatchObject({ success: true, exists: true, kind: 'file' });
      expect(typeof result.sizeBytes).toBe('number');
      expect(typeof result.modifiedMs).toBe('number');
      expect(result.contentHash).toBeUndefined();
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it.each([5, 7])('statFile hashes the bytes read and preserves high-precision mtime when stat reports %i bytes', async (size) => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      writeFileSync(join(workspace, 'file.txt'), 'hello\n', 'utf8');
      const statMock = vi.fn(async () => ({
        isDirectory: () => false,
        isFile: () => true,
        size,
        mtime: new Date(100),
        mtimeMs: 100.125,
      }));
      vi.resetModules();
      vi.doMock('fs/promises', async (importOriginal) => {
        const original = await importOriginal<typeof import('fs/promises')>();
        return { ...original, stat: statMock };
      });
      const { registerOwnerFilesystemRpcHandlers: registerHandlersWithPreciseStat } = await import('./fileSystem.testkit');
      const mgr = createRpcHandlerManager();
      registerHandlersWithPreciseStat(mgr as unknown as RpcHandlerManager, workspace);

      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');

      await expect(statFile({ path: 'file.txt', includeContentHash: true })).resolves.toEqual({
        success: true,
        exists: true,
        kind: 'file',
        sizeBytes: 6,
        modifiedMs: 100.125,
        contentHash: createHash('sha256').update('hello\n').digest('hex'),
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('statFile hashes a stable small file with a file-sized read buffer', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    const body = Buffer.from('hello');
    const reads: { capacity: number; position: number | null }[] = [];
    try {
      writeFileSync(join(workspace, 'file.txt'), body);
      vi.resetModules();
      vi.doMock('fs/promises', async (importOriginal) => {
        const original = await importOriginal<typeof import('fs/promises')>();
        return { ...original, open: async (...args: Parameters<typeof original.open>) => {
          const handle = await original.open(...args);
          return {
            stat: handle.stat.bind(handle),
            close: handle.close.bind(handle),
            read: async (buffer: Buffer, offset: number, length: number, position: number | null) => {
              reads.push({ capacity: buffer.byteLength, position });
              return handle.read(buffer, offset, length, position);
            },
          };
        } };
      });
      const { registerOwnerFilesystemRpcHandlers } = await import('./fileSystem.testkit');
      const manager = createRpcHandlerManager();
      registerOwnerFilesystemRpcHandlers(manager as unknown as RpcHandlerManager, workspace);
      const statFile = manager.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');

      await expect(statFile({ path: 'file.txt', includeContentHash: true })).resolves.toMatchObject({
        success: true, exists: true, sizeBytes: body.byteLength,
        contentHash: createHash('sha256').update(body).digest('hex'),
      });
      // One byte of space beyond the observed size lets this read detect growth.
      expect(reads).toEqual([
        { capacity: body.byteLength + 1, position: 0 },
        { capacity: body.byteLength + 1, position: body.byteLength },
      ]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('statFile reports an exact content hash for an equal-size edit', async () => {
    // The exact failure a size+mtime revision cannot see: a rewrite that keeps
    // the length and puts the modification time back. The opt-in content hash
    // names those bytes; changedMs remains metadata for older consumers.
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      const filePath = join(workspace, 'file.txt');
      // A modification time set from one Date on both writes, so the two stats
      // report it identically rather than merely closely.
      const pinnedModified = new Date(1_700_000_000_000);
      writeFileSync(filePath, 'hello', 'utf8');
      utimesSync(filePath, pinnedModified, pinnedModified);

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);
      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');

      const before = await statFile({ path: 'file.txt', includeContentHash: true });

      writeFileSync(filePath, 'world', 'utf8');
      utimesSync(filePath, pinnedModified, pinnedModified);
      const after = await statFile({ path: 'file.txt', includeContentHash: true });

      expect(after.sizeBytes).toBe(before.sizeBytes);
      expect(after.modifiedMs).toBe(before.modifiedMs);
      expect(typeof before.changedMs).toBe('number');
      expect(after.changedMs).toBeGreaterThan(before.changedMs);
      expect(typeof before.contentHash).toBe('string');
      expect(typeof after.contentHash).toBe('string');
      expect(after.contentHash).not.toBe(before.contentHash);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('statFile hashes bytes when every timestamp collides', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      const filePath = join(workspace, 'file.txt');
      const pinnedModified = new Date(1_700_000_000_000);
      writeFileSync(filePath, 'hello', 'utf8');
      utimesSync(filePath, pinnedModified, pinnedModified);

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);
      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');
      const before = await statFile({ path: 'file.txt', includeContentHash: true });

      writeFileSync(filePath, 'world', 'utf8');
      utimesSync(filePath, pinnedModified, pinnedModified);
      const after = await statFile({ path: 'file.txt', includeContentHash: true });

      expect(after.sizeBytes).toBe(before.sizeBytes);
      expect(after.modifiedMs).toBe(before.modifiedMs);
      expect(after.contentHash).not.toBe(before.contentHash);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('does not hash a file that grows beyond the inline ceiling during the read', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      writeFileSync(join(workspace, 'file.txt'), 'hello', 'utf8');
      const boundedRead = vi.fn(async (buffer: Buffer, offset: number, length: number) => {
        buffer.fill(0x61, offset, offset + length);
        return { bytesRead: length };
      });
      const openMock = vi.fn(async () => ({
        // The workspace source type-checks the opened handle before reading.
        stat: vi.fn(async () => ({ isFile: () => true, isDirectory: () => false })),
        read: boundedRead,
        close: vi.fn(async () => undefined),
      }));
      vi.resetModules();
      vi.doMock('fs/promises', async (importOriginal) => {
        const original = await importOriginal<typeof import('fs/promises')>();
        return { ...original, open: openMock };
      });
      const { registerOwnerFilesystemRpcHandlers: registerHandlersWithBoundedRead } = await import('./fileSystem.testkit');
      const mgr = createRpcHandlerManager();
      registerHandlersWithBoundedRead(mgr as unknown as RpcHandlerManager, workspace);

      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');
      const result = await statFile({ path: 'file.txt', includeContentHash: true });

      // The mocked read fills the existing cap plus one byte, representing a
      // growth race. The response must omit a digest for that oversized buffer.
      expect(boundedRead).toHaveBeenCalledWith(expect.any(Buffer), 0, expect.any(Number), 0);
      expect(result).toMatchObject({ success: true, exists: true, kind: 'file', sizeBytes: 5 });
      expect(result.contentHash).toBeUndefined();
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('renamePath creates parent dirs and supports overwriting', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-rename-'));
    try {
      writeFileSync(join(workspace, 'from.txt'), 'hello\n', 'utf8');
      writeFileSync(join(workspace, 'from2.txt'), 'hello2\n', 'utf8');
      writeFileSync(join(workspace, 'to.txt'), 'old\n', 'utf8');

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const renamePath = mgr.handlers.get(RPC_METHODS.RENAME_PATH);
      if (!renamePath) throw new Error('expected renamePath handler');

      const noOverwrite = await renamePath({ from: 'from.txt', to: 'to.txt', overwrite: false });
      expect(noOverwrite).toMatchObject({ success: false });

      const overwrite = await renamePath({ from: 'from.txt', to: 'to.txt', overwrite: true });
      expect(overwrite).toMatchObject({ success: true });

      const nestedRename = await renamePath({ from: 'from2.txt', to: 'nested/to.txt', overwrite: false });
      expect(nestedRename).toMatchObject({ success: true });
      expect(statSync(join(workspace, 'nested', 'to.txt')).isFile()).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it.each(['same entry', 'free destination', 'distinct hard link'] as const)(
    'renames only the capitalization when appropriate (%s)', async (shape) => {
      const workspace = mkdtempSync(join(tmpdir(), 'happier-files-rename-case-'));
      const from = join(workspace, 'notes');
      const to = join(workspace, 'Notes');
      try {
        if (shape === 'distinct hard link') {
          writeFileSync(from, 'original');
          // A case-sensitive volume can have two entries for the same inode.
          if (existsSync(to)) return;
          linkSync(from, to);
        } else {
          mkdirSync(from);
          writeFileSync(join(from, 'draft'), 'original');
        }
        // Supply the lookup fact of a case-insensitive filesystem while keeping
        // the directory listing and rename effect on real entries.
        const source = shape === 'same entry' ? {
          ...localWorkspaceSource,
          lstat: (path: string) => localWorkspaceSource.lstat(path === to ? from : path),
        } : localWorkspaceSource;
        const rename = () => executeFilesystemMutationAction({
          ...mutationDeps(workspace), actionId: 'daemon.filesystem.rename',
          input: { rootPath: workspace, from: 'notes', to: 'Notes', overwrite: false },
        });
        const result = await runWithWorkspaceSource(source, rename);
        if (shape === 'distinct hard link') {
          expect(result).toMatchObject({ success: false });
          expect(readdirSync(workspace).sort()).toEqual(['Notes', 'notes']);
          expect(readFileSync(to, 'utf8')).toBe('original');
        } else {
          expect(result).toEqual({ success: true });
          expect(readdirSync(workspace)).toEqual(['Notes']);
          expect(readFileSync(join(to, 'draft'), 'utf8')).toBe('original');
        }
      } finally { rmSync(workspace, { recursive: true, force: true }); }
    });

  it.each(['file over file', 'folder over folder', 'file over folder', 'folder over file'] as const)(
    'keeps source and destination when a rename over an existing entry fails, then replaces it (%s)', async shape => {
      const workspace = mkdtempSync(join(tmpdir(), 'happier-files-rename-failure-'));
      const [sourceKind, destinationKind] = shape.split(' over ');
      const put = (kind: string | undefined, path: string, content: string) => {
        if (kind === 'folder') mkdirSync(path);
        writeFileSync(kind === 'folder' ? join(path, 'child') : path, content);
        return () => readFileSync(kind === 'folder' ? join(path, 'child') : path, 'utf8');
      };
      const from = join(workspace, 'from');
      const to = join(workspace, 'to');
      const readSource = put(sourceKind, from, 'new');
      const readDestination = put(destinationKind, to, 'old');
      const input = { rootPath: workspace, from: 'from', to: 'to', overwrite: true };
      // The operating system refuses only the step that would put the source in place.
      const failing: WorkspaceSource = { ...localWorkspaceSource, rename: async (source, destination) => {
        if (source === from) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        await localWorkspaceSource.rename(source, destination);
      } };
      try {
        await expect(runWithWorkspaceSource(failing, () => executeFilesystemMutationAction({
          ...mutationDeps(workspace), actionId: 'daemon.filesystem.rename', input })))
          .resolves.toMatchObject({ success: false, error: 'EACCES: permission denied' });
        expect([readSource(), readDestination(), readdirSync(workspace).sort()]).toEqual(['new', 'old', ['from', 'to']]);

        await expect(executeFilesystemMutationAction({ ...mutationDeps(workspace), actionId: 'daemon.filesystem.rename', input }))
          .resolves.toEqual({ success: true });
        expect(readdirSync(workspace)).toEqual(['to']);
        expect(readFileSync(sourceKind === 'folder' ? join(to, 'child') : to, 'utf8')).toBe('new');
      } finally { rmSync(workspace, { recursive: true, force: true }); }
    });

  it('names the cause and where the previous entry is when it cannot be put back either', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-rename-restore-'));
    mkdirSync(join(workspace, 'from'));
    mkdirSync(join(workspace, 'to'));
    writeFileSync(join(workspace, 'to', 'child'), 'old');
    const failing: WorkspaceSource = { ...localWorkspaceSource, rename: async (source, destination) => {
      if (destination === join(workspace, 'to')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      await localWorkspaceSource.rename(source, destination);
    } };
    try {
      const result = await runWithWorkspaceSource(failing, () => executeFilesystemMutationAction({ ...mutationDeps(workspace),
        actionId: 'daemon.filesystem.rename', input: { rootPath: workspace, from: 'from', to: 'to', overwrite: true } }));
      const kept = readdirSync(workspace).find(name => name !== 'from');
      if (!kept) throw new Error('The previous entry is gone');
      expect(readFileSync(join(workspace, kept, 'child'), 'utf8')).toBe('old');
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('EACCES: permission denied') });
      expect(result).toMatchObject({ error: expect.stringContaining(join(workspace, kept)) });
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  // Windows has no owner-only permission bits.
  it.skipIf(process.platform === 'win32')('keeps the permissions of copied files and folders', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-copy-mode-'));
    const mode = (path: string) => statSync(join(workspace, path)).mode & 0o777;
    try {
      writeFileSync(join(workspace, '.env'), 'private');
      chmodSync(join(workspace, '.env'), 0o600);
      mkdirSync(join(workspace, 'keys'));
      writeFileSync(join(workspace, 'keys', 'id'), 'private');
      writeFileSync(join(workspace, 'keys', 'run'), 'tool');
      chmodSync(join(workspace, 'keys', 'id'), 0o400);
      chmodSync(join(workspace, 'keys', 'run'), 0o750);
      chmodSync(join(workspace, 'keys'), 0o500);
      const copy = (from: string, to: string) => executeFilesystemMutationAction({ ...mutationDeps(workspace),
        actionId: 'daemon.filesystem.copy', input: { rootPath: workspace, from, to, overwrite: false, recursive: true } });
      for (const target of ['.env.copy', 'missing/.env']) {
        await expect(copy('.env', target)).resolves.toEqual({ success: true });
        expect(mode(target)).toBe(0o600);
      }
      for (const target of ['keys-copy', 'missing/keys']) {
        await expect(copy('keys', target)).resolves.toEqual({ success: true });
        expect([mode(target), mode(`${target}/id`), mode(`${target}/run`)]).toEqual([0o700, 0o400, 0o750]);
      }
    } finally {
      for (const path of ['keys', 'keys-copy', 'missing/keys']) if (existsSync(join(workspace, path))) chmodSync(join(workspace, path), 0o700);
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('deletePath refuses to delete directories without recursive=true', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-delete-'));
    try {
      mkdirSync(join(workspace, 'dir'), { recursive: true });
      writeFileSync(join(workspace, 'dir', 'file.txt'), 'hello\n', { encoding: 'utf8', flag: 'w' });

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const deletePath = mgr.handlers.get(RPC_METHODS.DELETE_PATH);
      if (!deletePath) throw new Error('expected deletePath handler');

      const refused = await deletePath({ path: 'dir', recursive: false });
      expect(refused).toMatchObject({ success: false });

      const removed = await deletePath({ path: 'dir', recursive: true });
      expect(removed).toMatchObject({ success: true });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('deletePath refuses to delete the workspace root', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-delete-root-'));
    try {
      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const deletePath = mgr.handlers.get(RPC_METHODS.DELETE_PATH);
      if (!deletePath) throw new Error('expected deletePath handler');

      const result = await deletePath({ path: '.', recursive: true });
      expect(result).toMatchObject({ success: false });
      expect(String(result.error ?? '')).toContain('working directory root');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
