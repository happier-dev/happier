import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, relative, resolve, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createNativeAgentCurrentSessionUiServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createPublicAcpPermissionHandler } from '@/agent/acp/runtime/publicSession/createPublicAcpPermissionHandler';

import type { RpcHandler } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { confineWorkspaceTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { registerFileSystemHandlers } from '@/rpc/handlers/fileSystem/registerFileSystemHandlers';
import { registerWorkspaceFileSearchHandler } from '@/rpc/handlers/workspaceFileSearch';
import { registerWorkspaceFileListHandler } from '@/rpc/handlers/workspaceFileList';
import { previewWorkspaceFileReplace, applyWorkspaceFileReplace } from '@/rpc/handlers/workspaceFileReplace';
import { buildWorkspaceFileRestoreOperation } from '@happier-dev/protocol/machines/workspaceFilesReplace';
import { createFilesystemEffectRpcRegistrar } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { runScmCommand } from '@/scm/runtime';
import { createWriteFileRpcActionExecutor } from '@/rpc/handlers/fileSystem/writeFileHandler';
import { executeFilesystemMutationAction } from '@/rpc/handlers/fileSystem/pathMutationHandlers';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createHash } from 'node:crypto';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { resolveWorkspaceFileUploadTarget } from '@/transfers/targets/resolveWorkspaceFileUploadTarget';
import { resolveWorkspaceFileDownloadSource } from '@/transfers/targets/resolveWorkspaceFileDownloadSource';
import { localWorkspaceSource } from './localWorkspaceSource';
import { replaceUnboundWorkspaceSource, runWithWorkspaceSource, type WorkspaceChildProcess, type WorkspaceSource } from './workspaceSource';
import { listDirectoryEntries } from '@/rpc/handlers/fileSystem/directoryListing/listDirectoryEntries';
import { run as runDifftastic } from '@/integrations/difftastic/index';
import { executeWorkspaceShell, WORKSPACE_SHELL_OUTPUT_TAIL_BYTES } from './executeWorkspaceShell';
import { createAcpClientFsMethods } from '@/agent/acp/fs/acpClientFsMethods';
import { agent, methods, RequestError } from '@agentclientprotocol/sdk/unstable';
import { createAcpClientConnection } from '@/agent/acp/connection/createAcpClientConnection';
import { createAcpWorkspaceTerminal } from '@/agent/acp/connection/acpWorkspaceTerminal';
import { bindHostedSessionId, readHostedSessionScope, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';

/** Guard: a consumer reached outside a captured source must fail, never read this Machine's disk. */
const unboundSource = new Proxy({ kind: 'target', id: 'unbound' } as WorkspaceSource, {
  get: (target, key) => key in target ? Reflect.get(target, key)
    : () => { throw Object.assign(new Error('workspace source is not bound'), { code: 'workspace_source_unbound' }); },
});

/**
 * A container stand-in: it presents the SAME absolute paths as this Machine's
 * workspace (`visibleRoot`) but its bytes live elsewhere (`backingRoot`), the
 * way a Session's execution target does. Every operation is confined to the
 * target root with the target's own link facts through the path policy owner.
 */
function createFakeTargetSource(visibleRoot: string, backingRoot: string, platform = process.platform) {
  const calls: string[] = [];
  const disposed: string[] = [];
  const visiblePath = platform === 'win32' ? { join, relative, sep } : posix;
  const toBacking = (path: string) => {
    const rest = visiblePath.relative(visibleRoot, path);
    if (rest === '..' || rest.startsWith(`..${visiblePath.sep}`)) throw Object.assign(new Error('outside target'), { code: 'EACCES' });
    return join(backingRoot, rest);
  };
  const fromBacking = (path: string) => {
    const rest = relative(backingRoot, path);
    return rest === '..' || rest.startsWith(`..${sep}`)
      ? visiblePath.join('/__outside_target__', path)
      : visiblePath.join(visibleRoot, ...rest.split(sep));
  };
  const facts = {
    realpath: async (path: string) => fromBacking(await fs.realpath(toBacking(path))),
    readlink: async (path: string) => {
      const target = await fs.readlink(toBacking(path));
      return fromBacking(resolve(toBacking(path), '..', target));
    },
  };
  const confined = async (path: string) => {
    const result = await confineWorkspaceTargetPath({ targetPath: path, rootPath: visibleRoot, facts, platform });
    if (!result.valid) throw Object.assign(new Error(result.error), { code: 'access_denied' });
    return toBacking(result.resolvedPath);
  };
  const fakeChild = (stdout: string, exitCode = 0, keepRunning = false): WorkspaceChildProcess => {
    const child = new EventEmitter() as unknown as WorkspaceChildProcess & EventEmitter;
    const out = new PassThrough();
    const err = new PassThrough();
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      out.end(stdout);
      err.end();
      setImmediate(() => child.emit('close', code, signal));
    };
    Object.assign(child, { stdin: new PassThrough(), stdout: out, stderr: err, terminateTree: async () => finish(null, 'SIGTERM') });
    if (!keepRunning) setImmediate(() => finish(exitCode, null));
    return child;
  };
  const source: WorkspaceSource = {
    kind: 'target',
    id: 'target:fake',
    rootPath: visibleRoot,
    stat: async path => { calls.push('stat'); return await fs.stat(await confined(path)); },
    lstat: async path => { calls.push('lstat'); return await fs.lstat(await confined(path)); },
    readdir: async path => { calls.push('readdir'); return await fs.readdir(await confined(path), { withFileTypes: true }); },
    realpath: async path => facts.realpath(path),
    readlink: async path => facts.readlink(path),
    readFile: async path => { calls.push('readFile'); return await fs.readFile(await confined(path)); },
    hashFile: async path => createHash('sha256').update(await fs.readFile(await confined(path))).digest('hex'),
    open: async path => { calls.push('open'); return await fs.open(await confined(path), 'r'); },
    writeFile: async (path, bytes) => { await fs.writeFile(await confined(path), bytes); },
    mkdir: async (path, options) => { calls.push('mkdir'); await fs.mkdir(await confined(path), options); },
    rmdir: async path => { await fs.rmdir(await confined(path)); },
    rename: async (from, to) => { calls.push('rename'); await fs.rename(await confined(from), await confined(to)); },
    rm: async (path, options) => { calls.push('rm'); await fs.rm(await confined(path), options); },
    copyFile: async (from, to) => { await fs.copyFile(await confined(from), await confined(to)); },
    symlink: async (linkTarget, path) => { await fs.symlink(linkTarget, await confined(path)); },
    // Synchronous like the interface: lexical confinement to the backing root.
    openWrite: (path, options) => { calls.push('openWrite'); return localWorkspaceSource.openWrite(toBacking(path), options); },
    replaceFile: (async (input: Parameters<WorkspaceSource['replaceFile']>[0]) => {
      calls.push('replaceFile');
      const destPath = await confined(input.destPath);
      // The holder executes the same guarded replace inside the target.
      return await localWorkspaceSource.replaceFile({ ...input, destPath } as never);
    }) as WorkspaceSource['replaceFile'],
    resolveExecutable: async command => `/target/bin/${command}`,
    spawn: request => {
      calls.push(`spawn:${request.command}:${request.cwd}`);
      if (request.command === 'fixture-terminal') return fakeChild('target-output-éB', 7);
      if (request.command === 'fixture-blocked') return fakeChild('', 0, true);
      if (request.command === '/target/bin/bash') {
        return fakeChild('b'.repeat(WORKSPACE_SHELL_OUTPUT_TAIL_BYTES) + 'target-workspace-tail', 7);
      }
      if (request.command === 'difft') return fakeChild('target-difft-output');
      if (request.command !== 'rg') return fakeChild('target-scm-output');
      return fakeChild(request.args.includes('--files') || request.args.includes('--files-with-matches')
        ? `target-only.txt${request.args.includes('--null') ? '\0' : '\n'}`
        : [
          { type: 'begin', data: { path: { text: 'target-only.txt' } } },
          { type: 'match', data: { path: { text: 'target-only.txt' }, lines: { text: 'TARGET\n' }, line_number: 1,
            submatches: [{ match: { text: 'TARGET' }, start: 0, end: 6 }] } },
          { type: 'end', data: { path: { text: 'target-only.txt' }, binary_offset: null } },
          { type: 'summary', data: {} },
        ].map(record => JSON.stringify(record)).join('\n') + '\n');
    },
    // The target's own rg takes operands directly.
    toolLaunch: async request => ({ command: request.tool === 'ripgrep' ? 'rg' : 'difft', args: [...request.args, ...(request.paths ?? [])] }),
    watchTree: () => { calls.push('watchTree'); return () => { disposed.push('watchTree'); }; },
    watchFile: (path) => { calls.push(`watchFile:${path}`); return () => { disposed.push('watchFile'); }; },
  };
  return { source, calls, disposed };
}

describe('workspace source consumers', () => {
  let visibleRoot: string;
  let backingRoot: string;
  let outside: string;

  let restoreUnbound: () => void = () => undefined;
  afterEach(() => restoreUnbound());

  beforeEach(async () => {
    restoreUnbound = replaceUnboundWorkspaceSource(unboundSource);
    visibleRoot = await fs.mkdtemp(join(tmpdir(), 'ws-source-local-'));
    backingRoot = await fs.mkdtemp(join(tmpdir(), 'ws-source-target-'));
    outside = await fs.mkdtemp(join(tmpdir(), 'ws-source-outside-'));
    await fs.writeFile(join(visibleRoot, 'same.txt'), 'LOCAL');
    await fs.writeFile(join(visibleRoot, 'local-only.txt'), 'L');
    await fs.writeFile(join(backingRoot, 'same.txt'), 'TARGET');
    await fs.writeFile(join(backingRoot, 'target-only.txt'), 'T');
    await fs.writeFile(join(outside, 'secret.txt'), 'SECRET');
  });
  afterEach(async () => {
    await Promise.all([visibleRoot, backingRoot, outside].map(path => fs.rm(path, { recursive: true, force: true })));
  });

  const ownerContext = (): RpcHandlerContext => ({ signal: new AbortController().signal, callerAuthority: 'present_user',
    machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true });

  function registerSelected(source: WorkspaceSource, managedId?: string) {
    const handlers = new Map<string, RpcHandler>();
    const registrar = { registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler as RpcHandler); } };
    const admission = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home',
      resolveWorkspaceTarget: placement => placement.rootPath === visibleRoot
        && (!managedId || placement.workspace?.managedId === managedId) ? source : null,
    });
    const filesystem = registerFileSystemHandlers(registrar, visibleRoot, {
      effectAdmission: admission, accessPolicy: { kind: 'restrictedRoots', roots: [visibleRoot] },
    });
    const admitted = createFilesystemEffectRpcRegistrar(registrar, admission);
    registerWorkspaceFileSearchHandler(admitted, visibleRoot, { accessPolicy: { kind: 'restrictedRoots', roots: [visibleRoot] } });
    registerWorkspaceFileListHandler(admitted, visibleRoot, { accessPolicy: { kind: 'restrictedRoots', roots: [visibleRoot] } });
    const call = (method: string, input: unknown) => handlers.get(method)!(input, ownerContext());
    // Admitted Actions bind the same selection before reaching their effect owners.
    const deps = { workingDirectory: visibleRoot, accessPolicy: { kind: 'restrictedRoots' as const, roots: [visibleRoot] },
      getAdditionalAllowedReadDirs: () => [], getAdditionalAllowedWriteDirs: () => [] };
    const action = async <T>(input: unknown, effect: () => Promise<T>) =>
      runWithWorkspaceSource(await admission.selectWorkspaceSource(undefined, input), effect);
    const write = (input: Record<string, unknown>) => action(input, async () =>
      (await createWriteFileRpcActionExecutor(deps).execute('daemon.filesystem.writeFile', input, ownerContext())));
    const mutate = (actionId: 'daemon.filesystem.createDirectory' | 'daemon.filesystem.rename' | 'daemon.filesystem.delete', input: Record<string, unknown>) =>
      action(input, () => executeFilesystemMutationAction({ ...deps, actionId, input }));
    return { call, write, mutate, action, dispose: () => filesystem.dispose() };
  }

  it('serves ACP text operations from the captured Session workspace after leaving its scope', async () => {
    const root = process.platform === 'win32' ? '/session-workspace' : visibleRoot;
    const { source } = createFakeTargetSource(root, backingRoot, 'linux');
    let approveWrite = false;
    let updateDuringApproval = false;
    const requesters: Array<string | undefined> = [];
    const fsMethods = runInHostedSessionScope({ environment: {} }, () => {
      bindHostedSessionId('workspace-session');
      return runWithWorkspaceSource(source, () => createAcpClientFsMethods({
        cwd: root,
        permissionHandler: {
          async handleToolCall() {
            requesters.push(readHostedSessionScope()?.sessionId);
            if (updateDuringApproval) await fs.writeFile(join(backingRoot, 'same.txt'), 'CONCURRENT');
            return { decision: approveWrite ? 'approved' : 'denied' };
          },
        },
      }));
    });
    const read = { sessionId: 'session', path: 'same.txt' };
    const write = { ...read, content: 'UPDATED' };
    await expect(fsMethods.readTextFile(read)).resolves.toEqual({ content: 'TARGET' });
    await expect(runInHostedSessionScope({ environment: {} }, () => {
      bindHostedSessionId('transport-session');
      return fsMethods.writeTextFile(write);
    })).rejects.toMatchObject({ code: 403 });
    await expect(fs.readFile(join(backingRoot, 'same.txt'), 'utf8')).resolves.toBe('TARGET');
    approveWrite = true;
    await fsMethods.writeTextFile(write);
    await expect(fs.readFile(join(backingRoot, 'same.txt'), 'utf8')).resolves.toBe('UPDATED');
    updateDuringApproval = true;
    await expect(fsMethods.writeTextFile(write)).rejects.toMatchObject({ data: { errno: 'hash_mismatch' } });
    await expect(fs.readFile(join(backingRoot, 'same.txt'), 'utf8')).resolves.toBe('CONCURRENT');
    await expect(fs.readFile(join(visibleRoot, 'same.txt'), 'utf8')).resolves.toBe('LOCAL');
    expect(new Set(requesters)).toEqual(new Set(['workspace-session']));
  });

  it('serves approved ACP terminal traffic through the holder and stops it with the Session', async () => {
    const root = process.platform === 'win32' ? '/session-workspace' : visibleRoot;
    const { source, calls } = createFakeTargetSource(root, backingRoot, 'linux');
    const spawn = vi.spyOn(source, 'spawn');
    let approve = false;
    const requesters: Array<string | undefined> = [];
    const terminal = runInHostedSessionScope({ environment: {} }, () => {
      bindHostedSessionId('workspace-session');
      return createAcpWorkspaceTerminal({
        source, rootPath: root,
        permissionHandler: {
          async handleToolCall(_id, _name, input) {
            expect(input).not.toHaveProperty('env');
            requesters.push(readHostedSessionScope()?.sessionId);
            return { decision: approve ? 'approved' : 'denied' };
          },
        },
        async beforeRequest(sessionId) { if (sessionId !== 'provider-session') throw RequestError.invalidParams(); },
        onCleanupFailure(error) { throw error; },
      });
    });
    const acpAgent = agent({ name: 'workspace-terminal-fixture' })
      .onRequest('test/terminal', () => ({}), async ({ client }) => {
        const request = {
          sessionId: 'provider-session', command: 'fixture-terminal', outputByteLimit: 2,
          env: [
            { name: 'TERM', value: 'dumb' },
            { name: 'GIT_CONFIG_COUNT', value: '0' },
            { name: 'HAPPIER_TEST_EXTRA_ENV', value: 'omitted' },
          ],
        };
        const created = await client.request(methods.client.terminal.create, request);
        if (!created || typeof created !== 'object' || !('terminalId' in created) || typeof created.terminalId !== 'string') {
          throw new Error('ACP terminal creation returned no terminal ID');
        }
        const { terminalId } = created;
        const target = { sessionId: request.sessionId, terminalId };
        const status = await client.request(methods.client.terminal.waitForExit, target);
        const output = await client.request(methods.client.terminal.output, target);
        await expect(client.request(methods.client.terminal.output, { ...target, sessionId: 'other' })).rejects.toThrow();
        await client.request(methods.client.terminal.release, target);
        await expect(client.request(methods.client.terminal.output, target)).rejects.toThrow();
        return { status, output };
      })
      .onRequest('test/blocked', () => ({}), async ({ client }) => client.request(methods.client.terminal.create, {
        sessionId: 'provider-session', command: 'fixture-blocked',
      }))
      .onRequest('test/wait-blocked', (value) => value as { terminalId: string }, async ({ client, params }) => (
        client.request(methods.client.terminal.waitForExit, { sessionId: 'provider-session', terminalId: params.terminalId })
      ));
    const connection = createAcpClientConnection({
      name: 'workspace-terminal-test', transport: acpAgent,
      handlers: { terminal: terminal.handlers, sessionUpdate() {}, requestPermission: () => ({ outcome: { outcome: 'cancelled' } }) },
    });
    try {
      await expect(connection.peer.requestExtension('test/terminal', {})).rejects.toMatchObject({ code: 403 });
      expect(calls).not.toContain(`spawn:fixture-terminal:${root}`);
      approve = true;
      await expect(connection.peer.requestExtension('test/terminal', {})).resolves.toEqual({
        status: { exitCode: 7, signal: null },
        output: { output: 'B', truncated: true, exitStatus: { exitCode: 7, signal: null } },
      });
      expect(spawn).toHaveBeenLastCalledWith({ command: 'fixture-terminal', args: [], cwd: root, env: { TERM: 'dumb' } });
      const blocked = await connection.peer.requestExtension('test/blocked', {});
      const exit = connection.peer.requestExtension('test/wait-blocked', blocked);
      await terminal.stopWhile(async () => {});
      await expect(exit).resolves.toEqual({ exitCode: null, signal: 'SIGTERM' });
      expect(new Set(requesters)).toEqual(new Set(['workspace-session']));
    } finally {
      connection.close();
      await connection.closed;
      await terminal.dispose();
    }
  });

  it('offers only a one-time approval for each ACP workspace terminal launch', async () => {
    const root = process.platform === 'win32' ? '/session-workspace' : visibleRoot;
    const { source, calls } = createFakeTargetSource(root, backingRoot, 'linux');
    const sessionId = 'terminal-approval-session';
    const rpc = new ServerBoundPermissionRpcHandlerManager(sessionId);
    const session = createMutableApiSessionClientFixture({
      sessionId,
      overrides: { rpcHandlerManager: rpc as unknown as ApiSessionClient['rpcHandlerManager'] },
    });
    const hostPermission = new ProviderEnforcedPermissionHandler(session, {
      logPrefix: '[ACP terminal approval test]', getWorkspaceWrites: () => 'allow',
    });
    hostPermission.setPermissionMode('default');
    const lifetime = new AbortController();
    const { interactions } = createNativeAgentCurrentSessionUiServices({
      permissionHandler: hostPermission, pluginId: 'happier.agent.test', contributionId: 'test',
      runtimeId: 'test', sessionId, occurrenceId: 'occurrence-1', signal: lifetime.signal, isCurrent: () => true,
    });
    const permissionHandler = createPublicAcpPermissionHandler({
      interactions, signal: lifetime.signal,
      resolveRequestId: toolCallId => `turn-1:${toolCallId}`,
      resolveTurnId: () => 'turn-1',
      resolveCausalPermissionAuthority: () => ({
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
      }),
    });
    const terminal = createAcpWorkspaceTerminal({
      source, rootPath: root, permissionHandler, async beforeRequest() {},
      onCleanupFailure(error) { throw error; },
    });
    try {
      for (let launch = 0; launch < 2; launch++) {
        const created = terminal.handlers.create({ sessionId, command: 'fixture-terminal' }, lifetime.signal);
        void created.catch(() => undefined);
        await vi.waitFor(() => expect(Object.keys(session.__getAgentState().requests ?? {})).toHaveLength(1));
        const [id, request] = Object.entries(session.__getAgentState().requests ?? {})[0]!;
        expect(request.source).toBe(NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE);
        expect(calls.filter(call => call === `spawn:fixture-terminal:${root}`)).toHaveLength(launch);
        await rpc.handlers.get('session.permission.respond')!({ id, turnId: 'turn-1', approved: true, decision: 'approved' });
        const { terminalId } = await created;
        await terminal.handlers.release({ sessionId, terminalId });
      }
      expect(calls.filter(call => call === `spawn:fixture-terminal:${root}`)).toHaveLength(2);
    } finally {
      lifetime.abort();
      await hostPermission.reset();
      await terminal.dispose();
      await session.close();
    }
  });

  it('searches, previews, replaces and restores the explicitly addressed managed filesystem at the same controller path', async () => {
    await fs.writeFile(join(visibleRoot, 'target-only.txt'), 'LOCAL');
    await fs.writeFile(join(visibleRoot, 'target-decoy.txt'), 'LOCAL');
    await fs.writeFile(join(backingRoot, 'target-only.txt'), 'TARGET');
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const { call, action, dispose } = registerSelected(target.source, 'guest');
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'checkout', managedId: 'guest',
      controller: { machineId: 'machine', installationId: 'installation' }, rootPath: visibleRoot };
    const matcher = { query: 'TARGET', replacement: 'REPLACED', matchCase: true, regex: false };
    const policy = { kind: 'restrictedRoots' as const, roots: [visibleRoot] };
    try {
      const search = await call(RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH, { rootPath: visibleRoot, workspace, query: matcher.query });
      expect(search).toMatchObject({ ok: true, files: [{ path: 'target-only.txt', matches: [{ text: 'TARGET' }] }] });
      expect(await call(RPC_METHODS.DAEMON_WORKSPACE_FILES_LIST, { rootPath: visibleRoot, workspace, glob: 'target-*.txt' }))
        .toEqual({ ok: true, paths: ['target-only.txt'], truncated: false });
      const previewInput = { rootPath: visibleRoot, workspace, ...matcher };
      const preview = await action(previewInput, () => previewWorkspaceFileReplace(previewInput, visibleRoot, policy));
      expect(preview).toMatchObject({ ok: true, files: [{ path: 'target-only.txt', matchCount: 1 }] });
      if (!preview.ok) throw new Error('Managed preview failed');
      const replaceInput = { rootPath: visibleRoot, workspace, operation: { kind: 'replace' as const, matcher,
        files: preview.files.map(file => ({ path: file.path, expectedHash: file.hash, excludedMatches: [] })) } };
      const replaced = await action(replaceInput, () => applyWorkspaceFileReplace(replaceInput, visibleRoot, policy));
      expect(replaced).toMatchObject({ ok: true, results: [{ status: 'replaced' }] });
      await expect(fs.readFile(join(backingRoot, 'target-only.txt'), 'utf8')).resolves.toBe('REPLACED');
      await expect(fs.readFile(join(visibleRoot, 'target-only.txt'), 'utf8')).resolves.toBe('LOCAL');
      if (!replaced.ok) throw new Error('Managed replacement failed');
      const restoreInput = { rootPath: visibleRoot, workspace, operation: buildWorkspaceFileRestoreOperation(replaced.results) };
      expect(await action(restoreInput, () => applyWorkspaceFileReplace(restoreInput, visibleRoot, policy)))
        .toMatchObject({ ok: true, results: [{ status: 'restored' }] });
      await expect(fs.readFile(join(backingRoot, 'target-only.txt'), 'utf8')).resolves.toBe('TARGET');
      await expect(fs.readFile(join(visibleRoot, 'target-only.txt'), 'utf8')).resolves.toBe('LOCAL');
    } finally { await dispose(); }
  });

  it('routes every admitted file panel operation to the source chosen at admission (same path, different content)', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const { call, write, dispose } = registerSelected(target.source);
    try {
      const read = await call('daemon.filesystem.readFile', { rootPath: visibleRoot, path: join(visibleRoot, 'same.txt') }) as { success: boolean; content: string };
      expect(Buffer.from(read.content, 'base64').toString()).toBe('TARGET');

      const ranged = await call('daemon.filesystem.readFile', { rootPath: visibleRoot, path: join(visibleRoot, 'same.txt'), offset: 0, length: 3 }) as { content: string };
      expect(Buffer.from(ranged.content, 'base64').toString()).toBe('TAR');

      const listed = await call(RPC_METHODS.LIST_DIRECTORY, { rootPath: visibleRoot, path: visibleRoot }) as { entries: Array<{ name: string }> };
      expect(listed.entries.map(entry => entry.name).sort()).toEqual(['same.txt', 'target-only.txt']);

      const tree = await call('daemon.filesystem.getDirectoryTree', { rootPath: visibleRoot, path: visibleRoot, maxDepth: 1 }) as { tree: { children: Array<{ name: string }> } };
      expect(tree.tree.children.map(child => child.name).sort()).toEqual(['same.txt', 'target-only.txt']);

      const written = await write({ rootPath: visibleRoot, path: join(visibleRoot, 'new.txt'),
        content: Buffer.from('WRITTEN').toString('base64'), expectedHash: null });
      expect(written).toMatchObject({ ok: true, result: { success: true } });
      await expect(fs.readFile(join(backingRoot, 'new.txt'), 'utf8')).resolves.toBe('WRITTEN');
      await expect(fs.stat(join(visibleRoot, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' });

      const search = await call(RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH, { rootPath: visibleRoot, query: 'TARGET' }) as { ok: boolean; files: Array<{ path: string }> };
      expect(search).toMatchObject({ ok: true, files: [{ path: 'target-only.txt' }] });

      const files = await call(RPC_METHODS.DAEMON_WORKSPACE_FILES_LIST, { rootPath: visibleRoot }) as { ok: boolean; files?: unknown };
      expect(JSON.stringify(files)).toContain('target-only.txt');
      expect(target.calls).toContain(`spawn:rg:${visibleRoot}`);
    } finally { await dispose(); }
  });

  it.each([true, false])('expands a folder with one read for itself when the listing brings the facts (brings them: %s)', async bringsFacts => {
    const names = Array.from({ length: 600 }, (_, index) => `file-${String(index).padStart(3, '0')}.txt`);
    await fs.mkdir(join(backingRoot, 'many', 'nested'), { recursive: true });
    await Promise.all(names.map(name => fs.writeFile(join(backingRoot, 'many', name), name)));
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const { readdir } = target.source;
    const source: WorkspaceSource = bringsFacts ? { ...target.source, readdir: async path => await Promise.all(
      (await readdir(path)).map(async entry => ({ name: entry.name, isFile: () => entry.isFile(),
        isDirectory: () => entry.isDirectory(), isSymbolicLink: () => entry.isSymbolicLink(),
        stats: await fs.stat(join(backingRoot, 'many', entry.name)) })),
    ) } : target.source;
    const { call, dispose } = registerSelected(source);
    try {
      const { tree } = await call('daemon.filesystem.getDirectoryTree', { rootPath: visibleRoot,
        path: join(visibleRoot, 'many'), maxDepth: 1 }) as { tree: { children: Array<Record<string, unknown>> } };
      expect(tree.children.map(child => child.name)).toEqual(['nested', ...names]);
      expect(tree.children[0]).toMatchObject({ type: 'directory' });
      expect(tree.children[1]).toEqual({ name: names[0], path: join(visibleRoot, 'many', names[0]!), type: 'file',
        size: names[0]!.length, modified: (await fs.stat(join(backingRoot, 'many', names[0]!))).mtime.getTime() });
      expect(target.calls).toEqual(['stat', 'readdir', ...(bringsFacts ? [] : tree.children.map(() => 'stat'))]);
    } finally { await dispose(); }
  });

  it('routes path mutations to the selected source and leaves this Machine untouched', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const { mutate, dispose } = registerSelected(target.source);
    try {
      expect(await mutate('daemon.filesystem.createDirectory', { rootPath: visibleRoot, path: join(visibleRoot, 'made') })).toMatchObject({ success: true });
      expect(await mutate('daemon.filesystem.rename', { rootPath: visibleRoot, from: join(visibleRoot, 'same.txt'),
        to: join(visibleRoot, 'renamed.txt'), overwrite: false })).toMatchObject({ success: true });
      expect(await mutate('daemon.filesystem.delete', { rootPath: visibleRoot, path: join(visibleRoot, 'target-only.txt'), recursive: false })).toMatchObject({ success: true });
      expect((await fs.readdir(backingRoot)).sort()).toEqual(['made', 'renamed.txt']);
      expect((await fs.readdir(visibleRoot)).sort()).toEqual(['local-only.txt', 'same.txt']);
    } finally { await dispose(); }
  });

  it('refuses link and dot-dot escapes from the target root with the target link facts', async () => {
    await fs.symlink(outside, join(backingRoot, 'escape'));
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const { call, dispose } = registerSelected(target.source);
    try {
      const viaLink = await call('daemon.filesystem.readFile', { rootPath: visibleRoot, path: join(visibleRoot, 'escape', 'secret.txt') }) as { success: boolean; content?: string };
      expect(viaLink.success).toBe(false);
      const viaDots = await call('daemon.filesystem.readFile', { rootPath: visibleRoot, path: join(visibleRoot, '..', relative(resolve(visibleRoot, '..'), outside), 'secret.txt') }) as { success: boolean };
      expect(viaDots.success).toBe(false);
    } finally { await dispose(); }
  });

  it('uses the admitted target preimage for read and guarded write', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const { call, write, dispose } = registerSelected(target.source);
    try {
      const request = { rootPath: visibleRoot, path: join(visibleRoot, 'same.txt') };
      const decoyHash = createHash('sha256').update(await fs.readFile(request.path)).digest('hex');
      const content = Buffer.from('EDITED').toString('base64');
      const result = await write({ ...request, content, expectedHash: decoyHash });
      expect(result).toMatchObject({ ok: true, result: { success: false, errorCode: 'hash_mismatch' } });
      await expect(fs.readFile(join(backingRoot, 'same.txt'), 'utf8')).resolves.toBe('TARGET');

      const read = await call('daemon.filesystem.readFile', request) as { success: boolean; content: string };
      expect(read.success).toBe(true);
      const expectedHash = createHash('sha256').update(Buffer.from(read.content, 'base64')).digest('hex');
      await expect(write({ ...request, content, expectedHash })).resolves.toMatchObject({ ok: true, result: { success: true } });
      await expect(fs.readFile(join(backingRoot, 'same.txt'), 'utf8')).resolves.toBe('EDITED');
      await expect(fs.readFile(request.path, 'utf8')).resolves.toBe('LOCAL');
    } finally { await dispose(); }
  });

  it('returns the bounded shell output and exit status from the target', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'checkout', managedId: 'guest',
      controller: { machineId: 'machine', installationId: 'installation' }, rootPath: visibleRoot };
    const context: RpcHandlerContext = { ...ownerContext(), sessionActionOrigin: {
      v: 1, caller: { kind: 'session', sessionId: 'controller-session', starterDepth: 0, turnDepth: 0 },
      sourceTurnId: 'turn', requestId: 'workspace-shell', callerPermissionMode: 'default',
    } };
    const admission = createFilesystemEffectAdmission({
      resolveWorkspaceTarget: () => target.source,
      readRetainedSessionWorkspace: async sessionId => sessionId === 'controller-session'
        ? { agent: 'controller', workspace } : null,
    });
    const request = { rootPath: visibleRoot, workspace };
    await expect(admission.selectWorkspaceSource(context, { ...request, workspace: { ...workspace, rootPath: outside } }, true))
      .rejects.toMatchObject({ code: 'workspace_target_unavailable' });
    await expect(admission.selectWorkspaceSource(ownerContext(), request, true))
      .rejects.toMatchObject({ code: 'workspace_target_unavailable' });
    expect(target.calls).toEqual([]);
    const source = await admission.selectWorkspaceSource(context, request, true);
    const result = await executeWorkspaceShell({
      source, rootPath: visibleRoot, command: 'ignored by the test holder',
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ exitCode: 7, stdoutTruncated: true, stderrTruncated: false });
    expect(result.stdout.endsWith('target-workspace-tail')).toBe(true);
    expect(Buffer.byteLength(result.stdout)).toBe(WORKSPACE_SHELL_OUTPUT_TAIL_BYTES);
    expect(target.calls).toContain(`spawn:/target/bin/bash:${visibleRoot}`);
  });

  it('cancels the shell through the target process tree', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const child = new EventEmitter() as unknown as WorkspaceChildProcess & EventEmitter;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const controller = new AbortController();
    const stop = new Error('Requester stopped the workspace shell');
    const terminateTree = async () => {
      stdout.end();
      stderr.end();
      child.emit('close', null, 'SIGTERM');
    };
    Object.assign(child, { stdin: new PassThrough(), stdout, stderr, terminateTree });
    const source: WorkspaceSource = {
      ...target.source,
      spawn: () => {
        setImmediate(() => controller.abort(stop));
        return child;
      },
    };
    await expect(executeWorkspaceShell({
      source, rootPath: visibleRoot, command: 'wait', signal: controller.signal,
    })).rejects.toBe(stop);
  });

  it('refuses a shell directory that escapes the target through a symlink', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    await fs.mkdir(join(visibleRoot, 'linked'));
    await fs.symlink(outside, join(backingRoot, 'linked'), 'junction');
    await expect(executeWorkspaceShell({
      source: target.source, rootPath: visibleRoot, cwd: 'linked', command: 'pwd',
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ rpcErrorCode: 'access_denied' });
    expect(target.calls).toEqual([]);
  });

  it('runs SCM commands through the selected source with the cwd interpreted in the target', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const result = await runWithWorkspaceSource(target.source, () => runScmCommand({ bin: 'git', cwd: visibleRoot, args: ['status'] }));
    expect(result).toMatchObject({ success: true, stdout: 'target-scm-output' });
    expect(target.calls).toContain(`spawn:/target/bin/git:${visibleRoot}`);
  });

  it('runs git push in a target with the target\'s own Git: no host config inspection or host-file reads', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    await runWithWorkspaceSource(target.source, () => runScmCommand({ bin: 'git', cwd: visibleRoot, args: ['push', 'origin', 'main'] }));
    // The host push transport would inspect Git config origins (reported by the guest) and read those host files.
    expect(target.calls.filter(call => call.startsWith('spawn:'))).toEqual([`spawn:/target/bin/git:${visibleRoot}`]);
  });

  it('keeps today\'s local behaviour when no target is selected', async () => {
    const { call, dispose } = registerSelected(createFakeTargetSource(visibleRoot, backingRoot).source);
    const other = await fs.mkdtemp(join(tmpdir(), 'ws-source-other-'));
    try {
      await fs.writeFile(join(other, 'same.txt'), 'OTHER-LOCAL');
      const handlers = new Map<string, RpcHandler>();
      registerFileSystemHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler as RpcHandler); } }, other, {
        effectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home', resolveWorkspaceTarget: () => null }),
      });
      const read = await handlers.get('daemon.filesystem.readFile')!({ rootPath: other, path: join(other, 'same.txt') },
        ownerContext()) as { content: string };
      expect(Buffer.from(read.content, 'base64').toString()).toBe('OTHER-LOCAL');
      void call;
    } finally { await dispose(); await fs.rm(other, { recursive: true, force: true }); }
  });

  it('publishes an upload into the source admitted at init, even when finalize arrives in another request', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const resolved = runWithWorkspaceSource(target.source, () => resolveWorkspaceFileUploadTarget({ workingDirectory: visibleRoot,
      path: join(visibleRoot, 'uploaded.txt'), sizeBytes: 8, overwrite: false,
      accessPolicy: { kind: 'restrictedRoots', roots: [visibleRoot] } }));
    if (!resolved.success) throw new Error(resolved.error);
    const staged = join(outside, 'staged-upload');
    await fs.writeFile(staged, 'UPLOADED');
    const result = await resolved.target.finalizeUpload({ uploadId: 'u1', tempPath: staged, sizeBytes: 8,
      sha256: createHash('sha256').update('UPLOADED').digest('hex') } as never);
    expect(result).toMatchObject({ success: true });
    await expect(fs.readFile(join(backingRoot, 'uploaded.txt'), 'utf8')).resolves.toBe('UPLOADED');
    await expect(fs.stat(join(visibleRoot, 'uploaded.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('downloads the target bytes for the same path', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const result = await runWithWorkspaceSource(target.source, () => resolveWorkspaceFileDownloadSource({ workingDirectory: visibleRoot,
      path: join(visibleRoot, 'same.txt'), asZip: false, accessPolicy: { kind: 'restrictedRoots', roots: [visibleRoot] } }));
    if (!result.success) throw new Error(result.error);
    const source = result.source as { filePath: string; deleteFileOnClose: boolean };
    try {
      await expect(fs.readFile(source.filePath, 'utf8')).resolves.toBe('TARGET');
      expect(source.deleteFileOnClose).toBe(true);
    } finally { await fs.rm(source.filePath, { force: true }); }
  });

  it('fails a consumer reached outside a captured source instead of reading this Machine', async () => {
    await expect(listDirectoryEntries({ directoryPath: visibleRoot, includeFiles: true, maxEntries: null, statConcurrency: 4 }))
      .rejects.toMatchObject({ code: 'workspace_source_unbound' });
  });

  it('copies inside the target with install semantics and leaves this Machine untouched', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    await fs.mkdir(join(backingRoot, 'dir', 'nested'), { recursive: true });
    await fs.writeFile(join(backingRoot, 'dir', 'nested', 'deep.txt'), 'DEEP');
    const { mutate, dispose } = registerSelected(target.source);
    try {
      const copy = (input: Record<string, unknown>) => mutate('daemon.filesystem.copy' as never, input);
      expect(await copy({ rootPath: visibleRoot, from: join(visibleRoot, 'dir'), to: join(visibleRoot, 'dir-copy'), overwrite: false, recursive: true }))
        .toMatchObject({ success: true });
      expect(await copy({ rootPath: visibleRoot, from: join(visibleRoot, 'target-only.txt'), to: join(visibleRoot, 'same.txt'), overwrite: true, recursive: false }))
        .toMatchObject({ success: true });
      await expect(fs.readFile(join(backingRoot, 'dir-copy', 'nested', 'deep.txt'), 'utf8')).resolves.toBe('DEEP');
      await expect(fs.readFile(join(backingRoot, 'same.txt'), 'utf8')).resolves.toBe('T');
      expect((await fs.readdir(backingRoot)).filter(name => name.includes('happier-'))).toEqual([]);
      expect((await fs.readdir(visibleRoot)).sort()).toEqual(['local-only.txt', 'same.txt']);
    } finally { await dispose(); }
  });

  it('downloads a target folder as a ZIP of the target entries', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const result = await runWithWorkspaceSource(target.source, () => resolveWorkspaceFileDownloadSource({ workingDirectory: visibleRoot,
      path: visibleRoot, asZip: true, accessPolicy: { kind: 'restrictedRoots', roots: [visibleRoot] } }));
    if (!result.success) throw new Error(result.error);
    const zip = result.source as { filePath: string };
    try {
      const bytes = (await fs.readFile(zip.filePath)).toString('latin1');
      expect(bytes).toContain('target-only.txt');
      expect(bytes).not.toContain('local-only.txt');
    } finally { await fs.rm(zip.filePath, { force: true }); }
  });

  it('runs difftastic in the target', async () => {
    const target = createFakeTargetSource(visibleRoot, backingRoot);
    const diff = await runWithWorkspaceSource(target.source, () => runDifftastic(['a', 'b'], { cwd: visibleRoot }));
    expect(diff).toMatchObject({ exitCode: 0, stdout: 'target-difft-output' });
    expect(target.calls).toContain(`spawn:difft:${visibleRoot}`);
  });

  describe('Machine members in a target Session', () => {
    const memberContext = (authorization?: unknown): RpcHandlerContext => ({ signal: new AbortController().signal, callerAuthority: 'present_user',
      machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true,
      ...(authorization ? { authorization: authorization as never } : {}) });
    function registerForMember(resolveWorkspaceTarget: Parameters<typeof createFilesystemEffectAdmission>[0] extends infer P
      ? P extends { resolveWorkspaceTarget?: infer R } ? R : never : never) {
      const handlers = new Map<string, RpcHandler>();
      const filesystem = registerFileSystemHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler as RpcHandler); } }, visibleRoot, {
        effectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home', resolveWorkspaceTarget }),
        accessPolicy: { kind: 'restrictedRoots', roots: [visibleRoot] } });
      return { handlers, dispose: () => filesystem.dispose() };
    }

    it('serves a member whose Session access was admitted, confined to the target workspace', async () => {
      const target = createFakeTargetSource(visibleRoot, backingRoot);
      const { handlers, dispose } = registerForMember(placement => placement.sessionId === 'target-session' ? target.source : null);
      try {
        const read = await handlers.get('daemon.filesystem.readFile')!({ rootPath: visibleRoot, path: join(visibleRoot, 'same.txt') },
          memberContext({ kind: 'session.write', sessionId: 'target-session' })) as { success: boolean; content?: string };
        expect(read.success).toBe(true);
        expect(Buffer.from(read.content!, 'base64').toString()).toBe('TARGET');
        await fs.symlink(outside, join(backingRoot, 'escape'));
        const escaped = await handlers.get('daemon.filesystem.readFile')!({ rootPath: visibleRoot, path: join(visibleRoot, 'escape', 'secret.txt') },
          memberContext({ kind: 'session.write', sessionId: 'target-session' })) as { success: boolean };
        expect(escaped.success).toBe(false);
      } finally { await dispose(); }
    });

    it('refuses a member without admitted Session access, and keeps this Machine\'s disk refused', async () => {
      const target = createFakeTargetSource(visibleRoot, backingRoot);
      const { handlers, dispose } = registerForMember(placement => placement.rootPath === visibleRoot ? target.source : null);
      try {
        expect(await handlers.get('daemon.filesystem.readFile')!({ rootPath: visibleRoot, path: join(visibleRoot, 'same.txt') }, memberContext()))
          .toMatchObject({ success: false, errorCode: 'filesystem_identity_custody_unavailable' });
      } finally { await dispose(); }
      const local = registerForMember(() => null);
      try {
        expect(await local.handlers.get('daemon.filesystem.readFile')!({ rootPath: visibleRoot, path: join(visibleRoot, 'same.txt') },
          memberContext({ kind: 'session.write', sessionId: 'target-session' })))
          .toMatchObject({ success: false, errorCode: 'filesystem_identity_custody_unavailable' });
      } finally { await local.dispose(); }
    });

    it('places and admits an Action whose Session origin rides only its execution authorization', async () => {
      const target = createFakeTargetSource(visibleRoot, backingRoot);
      const admission = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home',
        resolveWorkspaceTarget: placement => placement.sessionId === 'target-session' ? target.source : null });
      const machine = { kind: 'machine' as const, machineId: 'machine' };
      const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-root', binding: {
        accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', machineId: 'machine', installationId: 'installation', serverIdentityId: 'home',
        actionId: 'daemon.filesystem.readFile', requestId: 'member-request', target: machine,
        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'target-session', starterDepth: 0, turnDepth: 0 },
          sourceTurnId: 'turn', requestId: 'member-request', callerPermissionMode: 'default' },
        sessionActionSource: { machineId: 'machine', installationId: 'installation' },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'member-request', target: machine, input: {} }),
      } });
      const context = { externalActionExecutionAuthorization, signal: new AbortController().signal };
      const source = await admission.selectWorkspaceSource(context, { rootPath: join(tmpdir(), 'not-the-session-root') });
      expect(source).toBe(target.source);
      expect(await admission.action(context, { kind: 'unknown', reason: 'session_requester_unavailable' }, source)).toBeNull();
    });
  });
});
