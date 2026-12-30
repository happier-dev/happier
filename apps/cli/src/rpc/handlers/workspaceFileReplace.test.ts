import { execFileSync, spawn } from 'node:child_process';
import * as ripgrep from '@/integrations/ripgrep/index';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createHash } from 'node:crypto';
import * as filesystemSync from 'node:fs';
import * as filesystem from 'node:fs/promises';
import { access, chmod, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import fastify from 'fastify';
import axios from 'axios';
import { accountSettingsParse, createActionExecutor, decodePlainArtifactStoredContent, getActionSpec, StoredApprovalRequestSchema } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { callSocketRpc } from '@happier-dev/sync-client';
import { buildWorkspaceFileRestoreOperation } from '@happier-dev/protocol/machines/workspaceFilesReplace';
import { DaemonWorkspaceFileReplacePreviewResponseSchema, DaemonWorkspaceFileReplaceApplyResponseSchema, WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { createFilesystemEffectAdmission } from './fileSystem/accessPolicy/filesystemEffectAdmission';
import type { RpcActionExecutor } from './_actionDispatchAdapter';
import { applyWorkspaceFileReplace, previewWorkspaceFileReplace, registerWorkspaceFileReplaceHandlers } from './workspaceFileReplace';
import { registerSessionHandlers } from './registerSessionHandlers';
import { ApiMachineClient } from '@/api/apiMachine';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { configuration } from '@/configuration';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliFilesystemActionDeps } from '@/session/actions/cliActionDeps/filesystem';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { adoptServerProfileHomeConnectionDescriptor, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { registerSessionTargetWorkspace } from '@/daemon/sessions/sessionTargetWorkspaces';
import { spawnSessionHolderChild, type SessionHolderTarget } from '@/subprocess/supervision/sessionHolder';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

// Keep the filesystem real while exposing its write boundary as a configurable spy.
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The direct test transport supplies verified Home ingress, not a new IO owner. */
async function admittedPersonFacts(actionId: string, input: unknown, accountId = 'account', machineId = 'machine', home?: string) {
  const installationId = (await readOrCreateInstallationIdentity()).installationId;
  const existingHome = await resolveServerProfileHomeIdentityId(configuration.activeServerId);
  const serverIdentityId = home ?? existingHome ?? 'srv_replace_owner_fixture';
  if (!existingHome) await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: configuration.activeServerId,
    createIfMissing: true, observation: 'exact', descriptor: { v: 1, homeServerIdentityId: serverIdentityId,
      canonicalServerUrl: configuration.serverUrl, revision: 1, endpoints: [{ kind: 'https', url: configuration.serverUrl }] } });
  const target = { kind: 'machine' as const, machineId };
  return { machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
    installationId, role: 'use' as const, encryptionMode: 'plain' as const }, verifyMachineAdmissionCurrent: async () => true,
    callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-person', binding: {
      accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId, machineId,
      custodianAccountId: accountId, installationId, actionId, requestId: 'fixture-person-effect', target,
      accountEncryptionMode: 'plain', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(
        ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'fixture-person-effect', target, input })),
    } }),
  };
}
describe('registered workspace replace transport', () => {
  let root: string;
  let handlers: Map<string, RpcHandler>;
  let dispose: (() => Promise<void>) | undefined;
  const matcher = { query: 'old', replacement: 'new', matchCase: true, regex: false };
  const personContext = (): RpcHandlerContext => ({ signal: new AbortController().signal, callerAuthority: 'present_user',
    machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId: 'machine',
      installationId: 'installation', role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true });
  beforeEach(async () => {
    vi.mocked(filesystem.writeFile).mockImplementation((await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).writeFile);
    root = await mkdtemp(join(tmpdir(), 'happier-replace-'));
    handlers = new Map();
    dispose = undefined;
    registerWorkspaceFileReplaceHandlers({ registerHandler: (id, handler) => { handlers.set(id, handler); } }, root, {
      machineId: 'machine', actionExecutor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
        workspaceFilesReplacePreview: ({ machineId: _machineId, ...request }, context) =>
          previewWorkspaceFileReplace(request, root, { kind: 'osUser' }, context.signal ? { signal: context.signal } : undefined),
      }),
    });
  });
  afterEach(async () => {
    vi.mocked(filesystem.writeFile).mockImplementation((await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).writeFile);
    vi.restoreAllMocks(); await dispose?.(); await rm(root, { recursive: true, force: true });
  });
  const preview = async (extra = {}) => DaemonWorkspaceFileReplacePreviewResponseSchema.parse(await handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_PREVIEW)!({ rootPath: root, ...matcher, ...extra }, personContext()));
  const apply = async (operation: unknown, signal?: AbortSignal) => DaemonWorkspaceFileReplaceApplyResponseSchema.parse(await applyWorkspaceFileReplace({ rootPath: root, operation }, root, { kind: 'osUser' }, signal ? { signal } : undefined));

  it('previews a replacement for an Action another Machine addressed to this one', async () => {
    await writeFile(join(root, 'note.txt'), 'old words');
    expect(await handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_PREVIEW)!({ v: 1, kind: 'targeted_action_rpc',
      target: { kind: 'machine', machineId: 'machine' },
      input: { machineId: 'machine', rootPath: root, ...matcher } }, personContext()))
      .toMatchObject({ ok: true, files: [{ path: 'note.txt' }] });
  });

  it('retains a 300 KiB matching preview and its reversible receipt within the socket boundary', async () => {
    const text = `old ${'é😀'.repeat(55_000)}`;
    const replacement = `new ${'é😀'.repeat(55_000)}`;
    await writeFile(join(root, 'large.txt'), text);
    const page = await preview({ contextLines: 0, replacement });
    expect(page).toMatchObject({ ok: true, coverage: 'complete', hasMore: false,
      files: [{ path: 'large.txt', matches: [{ text, replacedText: text.replace('old', replacement) }] }] });
    const result = await apply({ kind: 'replace', matcher: { ...matcher, replacement }, files: [{ path: 'large.txt', expectedHash: hash(Buffer.from(text)) }] });
    expect(result).toMatchObject({ ok: true, results: [{ path: 'large.txt', status: 'replaced', edits: expect.any(Array) }] });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeGreaterThan(300 * 1024);
    expect(await readFile(join(root, 'large.txt'), 'utf8')).toBe(text.replace('old', replacement));
    if (!result.ok) throw new Error('Expected the reversible replacement');
    expect(await apply({ kind: 'restore', files: result.results.map(file => ({ path: file.path, expectedHash: file.hash, edits: file.edits })) }))
      .toMatchObject({ results: [{ status: 'restored' }] });
    expect(await readFile(join(root, 'large.txt'), 'utf8')).toBe(text);
  });

  it('finishes admitted preview and replacement after authority changes during a file read', async () => {
    await writeFile(join(root, 'a.txt'), 'old');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let current = true;
    const read = vi.spyOn(filesystem, 'readFile').mockImplementation(async (...args: Parameters<typeof filesystem.readFile>) => {
      const bytes = await actual.readFile(...args);
      current = false;
      return bytes;
    });
    const context = { signal: new AbortController().signal, assertCurrentAuthority: async () => {
      if (!current) throw Object.assign(new Error('Requester admission expired'), { code: 'filesystem_identity_custody_unavailable' });
    } };
    const previewed = await previewWorkspaceFileReplace({ rootPath: root, ...matcher }, root, { kind: 'osUser' }, context);
    expect(previewed).toMatchObject({ ok: true, files: [{ path: 'a.txt', matchCount: 1 }] });
    current = true;
    const replaced = await applyWorkspaceFileReplace({ rootPath: root, operation: { kind: 'replace', matcher,
      files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')) }] } }, root, { kind: 'osUser' }, context);
    expect(replaced).toMatchObject({ ok: true, results: [{ status: 'replaced' }] });
    read.mockRestore();
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('new');
  });

  const holderPath = resolveSessionHolderExecutablePath();
  const helperPath = resolveProcessCustodySupportExecutable('linux');
  it.skipIf(process.platform !== 'linux' || !holderPath || !helperPath)(
    'changes only the workspace a signed replacement addresses when this computer holds an identical copy', async () => {
      const f = await createInstalledFilesystemMachineFixture();
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        workspaceFilesReplacePreview: f.machine.createWorkspaceFileReplacePreviewActionExecutor(f.serverId),
        workspaceFilesReplace: f.machine.createWorkspaceFileReplaceActionExecutor(f.serverId) });
      f.machine.setRPCHandlers({ spawnSession: async () => { throw new Error('No Session spawn expected'); },
        stopSession: async () => true, requestShutdown() {} }, { externalActionIngressOwner: {
        receivingCustody: testAccountActionCustody,
        currentServerId: f.serverId, executor, resolveTarget: async () => ({ kind: 'machine', machineId: 'machine' }),
      } });
      const signed = async (actionId: 'workspace.files.replace.preview' | 'workspace.files.replace', request: Record<string, unknown>) => {
        const input = { machineId: 'machine', ...request };
        const outcome = await executor.execute(actionId, input, {
          ...await admittedPersonFacts(actionId, input, 'requester', 'machine', f.homeServerIdentityId),
          surface: 'ui', authority: 'present_user', serverId: f.serverId, runtimeAccountId: 'requester',
          externalActionTarget: { kind: 'machine', machineId: 'machine' } });
        return outcome.ok ? outcome.result : outcome;
      };
      const directory = await mkdtemp(join(tmpdir(), 'replace-target-'));
      const [hostRoot, targetRoot, localRoot] = ['host', 'guest', 'local'].map(name => join(directory, name));
      for (const path of [hostRoot, targetRoot, localRoot]) {
        await mkdir(path);
        await writeFile(join(path, 'a.txt'), 'old');
      }
      const contents = async () => await Promise.all([hostRoot, targetRoot, localRoot].map(path => readFile(join(path, 'a.txt'), 'utf8')));
      const operation = { kind: 'replace', matcher, files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')) }] };
      const lifetime = new AbortController();
      const target: SessionHolderTarget = {
        id: 'replace-target', holderPath: holderPath!, socketDirectory: directory,
        exec: command => new Promise((resolve, reject) => {
          const child = spawn('sh', ['-c', command]);
          let stdout = ''; let stderr = '';
          child.stdout.on('data', chunk => { stdout += String(chunk); });
          child.stderr.on('data', chunk => { stderr += String(chunk); });
          child.once('error', reject);
          child.once('close', status => resolve({ status: status ?? 1, stdout, stderr }));
        }),
        openChannel: ([command, ...args]) => {
          const child = spawn(command!, args, { stdio: ['pipe', 'pipe', 'ignore'] });
          const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
          child.once('close', () => channel.destroy());
          return channel;
        },
      };
      const primarySocketPath = join(directory, 'primary.sock');
      const agent = spawnSessionHolderChild({ executablePath: holderPath!, socketPath: primarySocketPath,
        command: 'sleep', args: ['600'], cwd: targetRoot!, target });
      try {
        await new Promise<void>((resolve, reject) => { agent.once('spawn', resolve); agent.once('error', reject); });
        registerSessionTargetWorkspace({ sessionId: 'replace-session', lifetime: lifetime.signal, primarySocketPath,
          target: { ...target, lifetime: lifetime.signal, helperPath: helperPath! }, workspace: { hostRoot: hostRoot!, targetRoot: targetRoot! } });

        const outcome = await signed('workspace.files.replace', { rootPath: hostRoot, operation });
        expect(outcome).toMatchObject({ ok: true, results: [{ path: 'a.txt', status: 'replaced' }] });
        expect(await contents()).toEqual(['old', 'new', 'old']);
        await writeFile(join(hostRoot!, 'a.txt'), 'new');
        const replaced = DaemonWorkspaceFileReplaceApplyResponseSchema.parse(outcome);
        if (!replaced.ok) throw new Error('Expected the replacement');
        const restore = buildWorkspaceFileRestoreOperation(replaced.results);
        expect(await signed('workspace.files.replace', { rootPath: hostRoot, operation: restore }))
          .toMatchObject({ ok: true, results: [{ path: 'a.txt', status: 'restored' }] });
        expect(await contents()).toEqual(['new', 'old', 'old']);
        expect(await signed('workspace.files.replace.preview', { rootPath: hostRoot, ...matcher }))
          .toMatchObject({ ok: true, files: [{ path: 'a.txt', hash: hash(Buffer.from('old')) }] });

        // An addressed workspace that can't be reached is refused; its copy here stays as it is.
        const workspace = { v: 2, kind: 'managed', serverId: f.homeServerIdentityId, workspaceId: 'checkout', managedId: 'gone',
          controller: { machineId: 'machine', installationId: f.installation.installationId }, rootPath: localRoot };
        expect(await signed('workspace.files.replace', { rootPath: localRoot, workspace, operation }))
          .toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
        expect(await contents()).toEqual(['new', 'old', 'old']);
        expect(await signed('workspace.files.replace', { rootPath: localRoot, operation }))
          .toMatchObject({ ok: true, results: [{ path: 'a.txt', status: 'replaced' }] });
        expect(await contents()).toEqual(['new', 'old', 'new']);
      } finally {
        lifetime.abort();
        agent.kill('SIGKILL');
        await rm(directory, { recursive: true, force: true });
      }
    }, 30_000);

  it('verifies Home once for an admitted multi-file Replace and refuses the next request after revocation', async () => {
    const f = await createInstalledFilesystemMachineFixture();
    const replace = f.machine.createWorkspaceFileReplaceActionExecutor(f.serverId);
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), workspaceFilesReplace: replace });
    const receiver: RpcActionExecutor = { execute: (id, input, context) => executor.execute(id, input, { ...context, serverId: f.serverId }) };
    f.machine.setRPCHandlers({ spawnSession: async () => { throw new Error('No Session spawn expected'); },
      stopSession: async () => true, requestShutdown() {} }, { externalActionIngressOwner: {
      receivingCustody: testAccountActionCustody,
      currentServerId: f.serverId, executor: receiver, resolveTarget: async () => ({ kind: 'machine', machineId: 'machine' }),
    } });
    for (const path of ['a.txt', 'b.txt']) await writeFile(join(f.directory, path), 'old');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let revoked = false;
    // The workspace source reads a regular file through an opened handle: retire at b.txt's open.
    const read = vi.spyOn(filesystem, 'open').mockImplementation(async (...args: Parameters<typeof filesystem.open>) => {
      if (args[0] === join(f.directory, 'b.txt') && !revoked) {
        expect(await actual.readFile(join(f.directory, 'a.txt'), 'utf8')).toBe('new');
        revoked = true;
        f.retire();
      }
      return actual.open(...args);
    });
    try {
      const before = f.admissionChecks();
      expect(await f.invoke(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY, { machineId: 'machine', rootPath: f.directory,
        operation: { kind: 'replace', matcher, files: ['a.txt', 'b.txt'].map(path => ({ path, expectedHash: hash(Buffer.from('old')) })) },
      })).toMatchObject({ ok: true, results: [{ path: 'a.txt', status: 'replaced' }, { path: 'b.txt', status: 'replaced' }] });
      expect(revoked).toBe(true);
      expect(f.admissionChecks() - before).toBe(1);
      for (const path of ['a.txt', 'b.txt']) expect(await actual.readFile(join(f.directory, path), 'utf8')).toBe('new');
      expect(await f.invoke(RPC_METHODS.DAEMON_WORKSPACE_FILES_LIST, { rootPath: f.directory })).toHaveProperty('errorCode');
      expect(f.admissionChecks() - before).toBe(2);
    } finally { read.mockRestore(); await f.machine.shutdown(); }
  });

  it('refuses preview and replacement at production registration without an Action admission owner', async () => {
    handlers.clear();
    dispose = registerSessionHandlers({ registerHandler: (id, handler) => { handlers.set(id, handler); } }, root).dispose;
    await writeFile(join(root, 'a.txt'), 'old');
    expect(await handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_PREVIEW)!({ rootPath: root, ...matcher }))
      .toMatchObject({ ok: false });
    expect(await handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY)!({ rootPath: root,
      operation: { kind: 'replace', matcher, files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')) }] },
    })).toMatchObject({ ok: false });
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('old');
  });

  it.each(['ui', 'rpc'] as const)('honors the configured %s Ask override before registered preview reads files', async surface => {
    await writeFile(join(root, 'a.txt'), 'old');
    const requests: unknown[] = [];
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'workspace.files.replace.preview': { approvalRequiredSurfaces: [surface] },
    } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      // The physical implementation is real; creating an Ask must prevent reaching it.
      workspaceFilesReplacePreview: ({ machineId: _machineId, ...request }, context) =>
        previewWorkspaceFileReplace(request, root, { kind: 'osUser' }, context.signal ? { signal: context.signal } : undefined),
      approvalsCreate: async ({ request }) => { requests.push(request); return { artifactId: 'preview-approval' }; },
      approvalsUpdate: async () => ({ ok: true }),
      approvalsWaitForDecision: async ({ request }) => ({ decision: 'reject', request }),
      readActionsSettings: () => settings,
    });
    // As in production, the receiving credential factory binds the Home; Action input does not.
    const receivingExecutor: RpcActionExecutor = {
      execute: (id, input, context) => executor.execute(id, input, { ...context, serverId: 'home' }),
    };
    handlers.clear();
    dispose = registerSessionHandlers({ registerHandler: (id, handler) => { handlers.set(id, handler); } }, root, {
      workspaceFileReplaceActionExecutor: receivingExecutor, workspaceFileReplaceMachineId: 'machine',
      filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }),
    }).dispose;
    const outcome = await handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_PREVIEW)!({ rootPath: root, ...matcher }, {
      ...personContext(),
      localActionContext: { surface, authority: 'present_user', actionRequestId: 'preview-request' },
    });
    if (surface === 'ui') {
      expect(outcome).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required',
        details: { reviewDigest: expect.any(String) } });
      expect(requests).toEqual([]);
    } else {
      expect(outcome).toMatchObject({ kind: 'approval_request_created',
        actionId: 'workspace.files.replace.preview', artifactId: 'preview-approval' });
      expect(requests).toEqual([expect.objectContaining({ actionId: 'workspace.files.replace.preview',
        actionArgs: { machineId: 'machine', rootPath: root, ...matcher } })]);
    }
  });

  it('previews raw BOM hashes then applies only selected matches and restores exact bytes through Actions', async () => {
    // Use the production composition for this seam test. Clearing the direct
    // owner registration makes removal/misbinding in registerSessionHandlers fail.
    handlers.clear();
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      workspaceFilesReplacePreview: ({ machineId: _machineId, ...request }, context) =>
        previewWorkspaceFileReplace(request, root, { kind: 'osUser' }, context.signal ? { signal: context.signal } : undefined),
      workspaceFilesReplace: async ({ machineId: _machineId, ...request }, context) =>
        applyWorkspaceFileReplace(request, root, { kind: 'osUser' }, context.signal ? { signal: context.signal } : undefined),
    });
    dispose = registerSessionHandlers({ registerHandler: (id, handler) => { handlers.set(id, handler); } }, root, {
      workspaceFileReplaceActionExecutor: executor, workspaceFileReplaceMachineId: 'machine',
      filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }),
    }).dispose;
    const bytes = Buffer.from('\uFEFFold old\r\n');
    await writeFile(join(root, 'a.txt'), bytes);
    const page = await preview();
    expect(page).toMatchObject({ ok: true, files: [{ path: 'a.txt', hash: hash(bytes), matchCount: 2 }] });
    if (!page.ok) return;
    const context = { ...personContext(), localActionContext: { surface: 'ui', authority: 'present_user' } } as const;
    const outcome = await handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY)!({ machineId: 'machine', rootPath: root,
      operation: { kind: 'replace', matcher,
        files: [{ path: 'a.txt', expectedHash: page.files[0].hash, excludedMatches: [{ line: page.files[0].matches[1].line, column16: page.files[0].matches[1].column16 }] }] },
    }, context);
    expect(outcome).toMatchObject({ ok: true, results: [{ status: 'replaced', matchCount: 1 }] });
    expect(await readFile(join(root, 'a.txt'))).toEqual(Buffer.from('\uFEFFnew old\r\n'));
    const result = DaemonWorkspaceFileReplaceApplyResponseSchema.parse(outcome);
    if (!result.ok) return;
    const restored = await handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY)!({ machineId: 'machine', rootPath: root,
      operation: { kind: 'restore', files: [{ path: 'a.txt', expectedHash: result.results[0].hash, edits: result.results[0].edits }] },
    }, context);
    expect(restored).toMatchObject({ results: [{ status: 'restored' }] });
    expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
  });

  it.each(['workspace.files.replace.preview', 'workspace.files.replace'] as const)(
    'preserves a registered Machine root refusal for the CLI Action %s', async actionId => {
      const accessPolicy = { kind: 'restrictedRoots', roots: [root] } as const;
      const receiver = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        workspaceFilesReplacePreview: ({ machineId: _machineId, ...request }) =>
          previewWorkspaceFileReplace(request, root, accessPolicy),
        workspaceFilesReplace: ({ machineId: _machineId, ...request }) => applyWorkspaceFileReplace(request, root, accessPolicy),
      });
      registerWorkspaceFileReplaceHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, root, {
        machineId: 'machine', actionExecutor: receiver,
      });
      const invoke = async ({ method, request }: { method: string; request: unknown }) =>
        handlers.get(method)!(request, { ...personContext(), localActionContext: { surface: 'ui', authority: 'present_user' } });
      const deps = createCliFilesystemActionDeps({ credentials: { token: 'cli-token', encryption: null } }, {
        callMachineAction: invoke, isMachineActionServerScopeCurrent: async () => true, readRecord: () => ({}),
      });
      const caller = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps,
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workspace.files.replace': ['cli'] } }),
      });
      const request = actionId === 'workspace.files.replace.preview'
        ? matcher : { operation: { kind: 'replace', matcher, files: [{ path: 'file.txt', expectedHash: hash(Buffer.from('old')) }] } };
      const target = { kind: 'machine', machineId: 'machine' } as const;
      const context = { surface: 'cli', authority: 'present_user', externalActionTarget: target } as const;
      const outcome = await caller.execute(actionId, { ...request, machineId: target.machineId, rootPath: join(root, '..') }, context);
      expect(outcome).toMatchObject({ ok: false, errorCode: 'root_not_allowed' });

      await writeFile(join(root, 'file.txt'), 'old');
      const success = await caller.execute(actionId, { ...request, machineId: target.machineId, rootPath: root }, context);
      if (actionId === 'workspace.files.replace.preview') {
        expect(success).toMatchObject({ ok: true, result: { ok: true, files: [{ path: 'file.txt', matchCount: 1 }] } });
        expect(await readFile(join(root, 'file.txt'), 'utf8')).toBe('old');
      } else {
        expect(success).toMatchObject({ ok: true, result: { ok: true, results: [{ path: 'file.txt', status: 'replaced' }] } });
        expect(await readFile(join(root, 'file.txt'), 'utf8')).toBe('new');
      }
    },
  );

  it('refuses a workspace command with its typed cause while the Machine has no Action owner', async () => {
    handlers.clear();
    dispose = registerSessionHandlers({ registerHandler: (id, handler) => { handlers.set(id, handler); } }, root, {
      resolveWorkspaceFileReplaceActionExecutor: () => null, workspaceFileReplaceMachineId: 'machine',
      filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }),
    }).dispose;
    await expect(handlers.get(RPC_METHODS.DAEMON_WORKSPACE_FILES_EXEC)!({ rootPath: root, command: 'true' }, {
      ...personContext(), localActionContext: { surface: 'ui', authority: 'present_user' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'workspace_file_replace_action_owner_unavailable' });
  });

  it.each(['replace', 'restore'] as const)('keeps %s behind agent approval at the Action boundary', async kind => {
    await writeFile(join(root, 'a.txt'), kind === 'replace' ? 'old' : 'new');
    const requests: unknown[] = [];
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      workspaceFilesReplace: async ({ machineId: _machineId, ...request }, context) =>
        applyWorkspaceFileReplace(request, root, { kind: 'osUser' }, context.signal ? { signal: context.signal } : undefined),
      // Approval Artifact persistence is the boundary; policy and dispatch stay real.
      approvalsCreate: async ({ request }) => { requests.push(request); return { artifactId: 'replace-approval' }; },
      approvalsUpdate: async () => ({ ok: true }),
      approvalsWaitForDecision: async ({ request }) => ({ decision: 'reject', request }),
      readActionsSettings: (context) => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1 }),
    });
    const operation = kind === 'replace'
      ? { kind, matcher, files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')) }] }
      : { kind, files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('new')),
        edits: [{ startUtf16: 0, deleteLength: 3, insertText: 'new', originalText: 'old' }] }] };
    const input = { machineId: 'machine', rootPath: root, operation };
    expect(await executor.execute('workspace.files.replace', input, {
      surface: 'agent', authority: 'account_automation', actionRequestId: 'replace-request',
      serverId: 'home', runtimeAccountId: 'account', externalActionTarget: { kind: 'machine', machineId: 'machine' },
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created',
      actionId: 'workspace.files.replace', artifactId: 'replace-approval' } });
    expect(requests).toEqual([expect.objectContaining({ actionId: 'workspace.files.replace', actionArgs: input })]);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe(kind === 'replace' ? 'old' : 'new');
  });

  it('refuses stale, deleted, root-escaping and symlink-escaping files without writing', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'happier-replace-outside-'));
    try {
      await writeFile(join(root, 'a.txt'), 'agent changed');
      await writeFile(join(outside, 'secret.txt'), 'old');
      await symlink(join(outside, 'secret.txt'), join(root, 'link.txt'));
      const results = await apply({ kind: 'replace', matcher, files: [
        { path: 'a.txt', expectedHash: hash(Buffer.from('old')) },
        { path: 'missing.txt', expectedHash: hash(Buffer.from('old')) },
        { path: join(outside, 'secret.txt'), expectedHash: hash(Buffer.from('old')) },
        { path: 'link.txt', expectedHash: hash(Buffer.from('old')) },
      ] });
      expect(results).toMatchObject({ results: [{ status: 'changed' }, { status: 'changed' }, { status: 'failed' }, { status: 'failed' }] });
      expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('old');
      expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('agent changed');
    } finally { await rm(outside, { recursive: true, force: true }); }
  });

  it('finishes a published rename with its Undo receipt before observing Stop between files', async () => {
    const original = Buffer.from('old');
    await writeFile(join(root, 'a.txt'), original);
    await writeFile(join(root, 'b.txt'), original);
    const controller = new AbortController();
    const { renameSync } = filesystemSync;
    const renameBoundary = vi.spyOn(filesystemSync, 'renameSync').mockImplementation((source, destination) => {
      renameSync(source, destination);
      if (destination === join(root, 'renamed.txt')) controller.abort();
    });
    const edits = [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, text: 'new' }];
    const outcome = await apply({ kind: 'editSet', files: [
      { path: 'a.txt', expectedHash: hash(original), edits, renameTo: 'renamed.txt' },
      { path: 'b.txt', expectedHash: hash(original), edits },
    ] }, controller.signal);
    expect(outcome).toMatchObject({ ok: true, results: [{ path: 'a.txt', status: 'replaced',
      renameTo: 'renamed.txt', hash: hash(Buffer.from('new')), edits: expect.any(Array) }], cancelled: ['b.txt'] });
    expect(await readFile(join(root, 'renamed.txt'), 'utf8')).toBe('new');
    expect(await readFile(join(root, 'b.txt'))).toEqual(original);
    renameBoundary.mockRestore();
    if (!outcome.ok) throw new Error('Expected a retained published rename');
    expect(await apply(buildWorkspaceFileRestoreOperation(outcome.results)))
      .toMatchObject({ ok: true, results: [{ path: 'renamed.txt', status: 'restored', renameTo: 'a.txt' }] });
    expect(await readFile(join(root, 'a.txt'))).toEqual(original);
    await expect(readFile(join(root, 'renamed.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('retains the native accepted operation and partial cancellation inverse until the terminal acknowledgement', async () => {
    const bytes = Buffer.from('\uFEFFold\r\n');
    for (const path of ['a.txt', 'b.txt']) await writeFile(join(root, path), bytes);
    const f = await createInstalledFilesystemMachineFixture();
    const client = f.machine;
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'replace-operation' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      workspaceFilesReplace: client.createWorkspaceFileReplaceActionExecutor(f.serverId),
      workspaceFilesReplacePreview: client.createWorkspaceFileReplacePreviewActionExecutor(f.serverId),
      runActionOperation: runtime.runActionOperation });
    client.setRPCHandlers({ spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      stopSession: async () => true, requestShutdown: () => {} }, { externalActionIngressOwner: {
      receivingCustody: testAccountActionCustody,
      currentServerId: f.serverId, executor, resolveTarget: async () => ({ kind: 'machine', machineId: 'machine' }),
    } });
    const { renameSync } = filesystemSync;
    let cancellation: ReturnType<typeof runtime.handlers.cancel> | undefined;
    // Stop after publication of the first file. Hold a later file read until Stop reaches the operation.
    const renameBoundary = vi.spyOn(filesystemSync, 'renameSync').mockImplementation((source, path) => {
      renameSync(source, path);
      if (!cancellation && path === join(root, 'a.txt'))
        cancellation = runtime.handlers.cancel({ operationId: 'replace-operation' });
    });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const readBoundary = vi.spyOn(filesystem, 'readFile').mockImplementation(async (...args: Parameters<typeof filesystem.readFile>) => {
      await cancellation;
      return actual.readFile(...args);
    });
    try {
      expect(await executor.execute('workspace.files.replace.preview', { machineId: 'machine', rootPath: root, ...matcher },
        { ...await admittedPersonFacts('workspace.files.replace.preview', { machineId: 'machine', rootPath: root, ...matcher },
            'requester', 'machine', f.homeServerIdentityId),
          surface: 'ui', authority: 'present_user', serverId: f.serverId, runtimeAccountId: 'requester',
          externalActionTarget: { kind: 'machine', machineId: 'machine' } })).toMatchObject({ ok: true, result: {
            ok: true, files: [{ path: 'a.txt', hash: hash(bytes) }, { path: 'b.txt', hash: hash(bytes) }],
          } });
      const accepted = await executor.execute('workspace.files.replace', { machineId: 'machine', rootPath: root,
        operation: { kind: 'replace', matcher, files: ['a.txt', 'b.txt'].map(path => ({ path, expectedHash: hash(bytes) })) },
      }, { ...await admittedPersonFacts('workspace.files.replace', { machineId: 'machine', rootPath: root,
          operation: { kind: 'replace', matcher, files: ['a.txt', 'b.txt'].map(path => ({ path, expectedHash: hash(bytes) })) } },
          'requester', 'machine', f.homeServerIdentityId),
        surface: 'ui', authority: 'present_user', serverId: f.serverId, runtimeAccountId: 'requester',
        actionRequestId: 'replace-request', externalActionTarget: { kind: 'machine', machineId: 'machine' } });
      expect(accepted).toEqual({ ok: true, result: { operation: { operationId: 'replace-operation' } } });
      const terminal = await runtime.handlers.getV2({ operationId: 'replace-operation', waitForTerminal: true });
      expect(await cancellation).toEqual({ kind: 'requested' });
      expect(terminal).toMatchObject({ kind: 'found', operation: { state: 'succeeded', result: {
        ok: true, results: [{ path: 'a.txt', status: 'replaced' }], cancelled: ['b.txt'],
      } } });
      if (terminal.kind !== 'found') return;
      const result = DaemonWorkspaceFileReplaceApplyResponseSchema.parse(terminal.operation.result);
      if (!result.ok) return;
      expect(await readFile(join(root, 'a.txt'))).toEqual(Buffer.from('\uFEFFnew\r\n'));
      expect(await readFile(join(root, 'b.txt'))).toEqual(bytes);
      renameBoundary.mockRestore();
      readBoundary.mockRestore();
      expect(await apply({ kind: 'restore', files: result.results.map(file => ({ path: file.path,
        expectedHash: file.hash, edits: file.edits })) })).toMatchObject({ results: [{ status: 'restored' }] });
      expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
    } finally {
      await client.shutdown();
    }
  });

  it.each([
    ['preview', 'current'], ['replace', 'current'], ['restore', 'current'], ['rename', 'current'], ['directory', 'current'],
    ['fileRename', 'current'], ['codeAction', 'current'], ['replace', 'implicit-target'], ['rename', 'implicit-target'],
    ['preview', 'foreign-home'], ['preview', 'foreign-input'], ['preview', 'missing-witness'], ['preview', 'retired'],
    ['preview', 'unreachable-witness'], ['preview', 'retired-during-witness'],
  ] as const)('replays approved %s through the native Machine dependency (%s)', async (kind, scenario) => {
    const origin = 'https://replace-approval.test';
    await withConfiguredDaemonTestHome({ prefix: 'happier-replace-approval-', env: {
      HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin, HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: root,
    } }, async () => {
      const app = fastify();
      const restore = installAxiosFastifyAdapter({ app, origin });
      const accountId = 'replace-owner';
      const serverIdentityId = 'srv_replace_approval';
      const serverId = configuration.activeServerId;
      const machineId = 'machine';
      const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
      const credentials = { token, encryption: null };
      const actionId = kind === 'preview' ? 'workspace.files.replace.preview'
        : kind === 'rename' ? 'code.rename.apply' : kind === 'fileRename' ? 'code.file.rename.apply'
          : kind === 'codeAction' ? 'code.codeAction.apply'
            : kind === 'directory' ? 'daemon.filesystem.createDirectory' : 'workspace.files.replace';
      const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['rpc'] },
      } });
      const accountSettings = accountSettingsParse({ actionsSettingsV1: actionsSettings });
      const features = registerAccountHomeHttp(app, { accountId, serverId: serverIdentityId, settings: accountSettings });
      // Native Machine reads attach the Account observer. Its receipt writer
      // needs the same live Home channel as the real authenticated runtime.
      const channel = await createRequesterCurrentnessSocketHarness();
      onTestFinished(() => channel.close());
      let readingNativeWitness = false;
      let nativeWitnessRequests = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        if (readingNativeWitness) nativeWitnessRequests += 1;
        if (readingNativeWitness && scenario === 'unreachable-witness') return Response.json({}, { status: 503 });
        if (readingNativeWitness && scenario === 'retired-during-witness') client.setRPCHandlers({
          spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
          stopSession: async () => true, requestShutdown: () => {},
        });
        return Response.json(features);
      });
      const artifacts = registerPlainArtifactRoutes(app, accountId);
      const readApproval = (artifactId: string) => {
        const storedBody = decodePlainArtifactStoredContent(artifacts.read(artifactId)!.body);
        if (typeof storedBody !== 'object' || storedBody === null || !('body' in storedBody) || typeof storedBody.body !== 'string')
          throw new Error('Missing approval Artifact body');
        return StoredApprovalRequestSchema.parse(JSON.parse(storedBody.body));
      };
      await readOrCreateInstallationIdentity();
      const client = new ApiMachineClient(token, { id: machineId, encryptionKey: new Uint8Array(32).fill(7),
        encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
      const resolveCurrentMachineExecutionOriginContext = createCurrentMachineExecutionOriginContextResolver({
        serverUrl: origin, resolveCurrentMachineId: () => machineId,
      });
      const previewEffect = client.createWorkspaceFileReplacePreviewActionExecutor(serverId);
      const replaceEffect = client.createWorkspaceFileReplaceActionExecutor(serverId);
      const languageEffect = client.createLanguageIntelligenceApplyActionExecutor(serverId);
      const filesystemEffect = client.createFilesystemActionExecutor(serverId);
      const { executor, deps } = createCliActionExecutorHarness({ token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
        serverId, serverIdentityId, serverHttpBaseUrl: origin,
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings, allowEnvironmentOverride: false }),
      }, {
        // The direct transport supplies this Home's current Machine proof;
        // native owners and the approved invocation's original authority stay real.
        workspaceFilesReplacePreview: async (request, context) => previewEffect(request, { ...context,
          ...await admittedPersonFacts('workspace.files.replace.preview', request, accountId, machineId, serverIdentityId) }),
        workspaceFilesReplace: async (request, context) => replaceEffect(request, { ...context,
          ...await admittedPersonFacts('workspace.files.replace', request, accountId, machineId, serverIdentityId) }),
        languageIntelligenceApply: async (request, context) => languageEffect(request, { ...context,
          ...await admittedPersonFacts(request.actionId, request.request, accountId, machineId, serverIdentityId) }),
        filesystemActionExecute: async request => filesystemEffect({ ...request, context: { ...request.context,
          ...await admittedPersonFacts(request.actionId, request.input, accountId, machineId, serverIdentityId) } }),
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials,
          serverId, machineId, serverApiUrl: origin, resolveCurrentMachineExecutionOriginContext,
        }),
      });
      client.setRPCHandlers({ spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
        stopSession: async () => true, requestShutdown: () => {} }, { externalActionIngressOwner: {
        receivingCustody: testAccountActionCustody,
        currentServerId: serverId, executor, resolveTarget: async () => ({ kind: 'machine', machineId }),
        ...(scenario === 'missing-witness' ? {} : { resolvePluginExecutionOriginContext: async () => {
          readingNativeWitness = true;
          try { return await resolveCurrentMachineExecutionOriginContext(); }
          finally { readingNativeWitness = false; }
        } }),
      } });
      await writeFile(join(root, 'a.txt'), Buffer.from('\uFEFFold\r\n'));
      let bytes = await readFile(join(root, 'a.txt'));
      const replaced = kind === 'restore' ? await apply({ kind: 'replace', matcher,
        files: [{ path: 'a.txt', expectedHash: hash(bytes) }] }) : null;
      if (replaced && !replaced.ok) throw new Error('Cannot prepare real inverse');
      const restoreOperation = replaced?.ok ? buildWorkspaceFileRestoreOperation(replaced.results) : null;
      if (restoreOperation) bytes = await readFile(join(root, 'a.txt'));
      const inputMachineId = scenario === 'foreign-input' ? 'another-machine' : machineId;
      const input = kind === 'preview' ? { machineId: inputMachineId, rootPath: root, ...matcher }
        : kind === 'directory' ? { rootPath: root, path: 'approved-directory' }
          : kind === 'rename' || kind === 'fileRename' ? getActionSpec(actionId).inputSchema.parse({ machineId, rootPath: root, path: 'a.txt', files: [{
            path: 'a.txt', expectedHash: hash(bytes), ...(kind === 'fileRename' ? { renameTo: 'approved-renamed.txt' } : {}),
            edits: kind === 'fileRename' ? [] : [{ range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } }, text: 'new' }],
          }] }) : kind === 'codeAction' ? getActionSpec(actionId).inputSchema.parse({ machineId, rootPath: root, path: 'a.txt',
            operation: { kind: 'codeAction', expectedHash: hash(Buffer.from('stale query')), action: {
              serverId: 'fixture/server', title: 'Reviewed stale fix', hasCommand: false, files: [],
              range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } },
            } },
          })
            : { machineId, rootPath: root, operation: restoreOperation
              ?? { kind: 'replace', matcher, files: [{ path: 'a.txt', expectedHash: hash(bytes) }] } };
      try {
        // A different device owns the proposing RPC profile. Do not run that
        // proposal through the deciding daemon's fixed-Home context wrapper.
        const proposal = await createActionExecutor(deps).execute(actionId, input, { surface: 'rpc', authority: 'present_user',
          actionCaller: { kind: 'host' }, serverId: 'ui-home-profile', serverIdentityId, runtimeAccountId: accountId,
          actionRequestId: 'replace-proposal', ...(scenario === 'implicit-target' ? {}
            : { externalActionTarget: { kind: 'machine', machineId } as const }) });
        if (scenario === 'foreign-input') {
          expect(proposal).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
          expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
          return;
        }
        expect(proposal, JSON.stringify(proposal)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        if (!proposal.ok || typeof proposal.result !== 'object' || proposal.result === null || !('artifactId' in proposal.result)
          || typeof proposal.result.artifactId !== 'string') throw new Error('Missing real approval request');
        const original = readApproval(proposal.result.artifactId);
        expect(original).toMatchObject({ v: 2, executionOriginV1: {
          serverId: 'ui-home-profile', serverIdentityId, machineId,
          ...(scenario === 'implicit-target' ? {} : { target: { kind: 'machine', machineId } }),
        } });
        if (scenario === 'implicit-target' && original.v === 2) expect(original.executionOriginV1).not.toHaveProperty('target');
        expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
        if (scenario === 'foreign-home') features.capabilities.serverIdentity.serverIdentityId = 'srv_another_home';
        if (scenario === 'retired') client.setRPCHandlers({
          spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
          stopSession: async () => true, requestShutdown: () => {},
        });
        const decision = await executor.execute('approval.request.decide', { artifactId: proposal.result.artifactId, decision: 'approve' },
          { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, serverIdentityId,
            runtimeAccountId: accountId, actionRequestId: 'replace-decision' });
        if (scenario === 'foreign-home') {
          expect(decision).toMatchObject({ ok: false, errorCode: 'approval_stale', effectAttempted: false,
            details: { reason: 'home_changed' } });
          expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
          return;
        }
        if (scenario !== 'current' && scenario !== 'implicit-target') {
          expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'failed', execution: {
            ok: false, errorCode: 'target_unavailable',
          } } });
          expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
          return;
        }
        if (kind === 'codeAction') {
          expect(decision).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'stale_query' } } });
          expect(readApproval(proposal.result.artifactId)).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'stale_query' } });
          expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
          return;
        }
        expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        const request = readApproval(proposal.result.artifactId);
        expect(request).toMatchObject({ status: 'executed', execution: { ok: true, result: kind === 'preview'
          ? { files: [{ path: 'a.txt', hash: hash(bytes) }] }
          : kind === 'directory' ? { success: true }
            : { results: [{ path: 'a.txt', status: kind === 'restore' ? 'restored' : 'replaced',
              ...(kind === 'fileRename' ? { renameTo: 'approved-renamed.txt', edits: [] }
                : kind === 'restore' ? {} : { edits: [{ originalText: 'old', insertText: 'new' }] }),
            }] } } });
        if (kind === 'directory') {
          await expect(access(join(root, 'approved-directory'))).resolves.toBeUndefined();
          // The physical phase rechecks its owner, not the Home over HTTP again.
          expect(nativeWitnessRequests).toBe(1);
        }
        if (kind === 'fileRename') {
          await expect(access(join(root, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
          expect(await readFile(join(root, 'approved-renamed.txt'))).toEqual(bytes);
          return;
        }
        expect(await readFile(join(root, 'a.txt'))).toEqual(kind === 'preview' || kind === 'directory' ? bytes
          : Buffer.from(kind === 'restore' ? '\uFEFFold\r\n' : '\uFEFFnew\r\n'));
      } finally { await client.shutdown(); restore(); await app.close(); }
    });
  });

  it('restores only when the post-hash and inserted-text assertions both hold', async () => {
    await writeFile(join(root, 'a.txt'), 'new');
    const edit = { startUtf16: 0, deleteLength: 3, insertText: 'wrong', originalText: 'old' };
    expect(await apply({ kind: 'restore', files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('new')), edits: [edit] }] }))
      .toMatchObject({ results: [{ status: 'changed' }] });
    expect(await apply({ kind: 'restore', files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')), edits: [{ ...edit, insertText: 'new' }] }] }))
      .toMatchObject({ results: [{ status: 'changed' }] });
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('new');
  });

  it('applies one semantic edit set through the guarded writer and restores exact multiline bytes', async () => {
    const apply = (operation: unknown) => applyWorkspaceFileReplace({ rootPath: root, operation }, root, { kind: 'osUser' });
    const bytes = Buffer.from('\uFEFFconst old = 1;\r\nold();\r\n');
    await writeFile(join(root, 'a.ts'), bytes);
    await writeFile(join(root, 'b.ts'), 'old\n');
    const result = await apply({ kind: 'editSet', files: [
      { path: 'a.ts', expectedHash: hash(bytes), edits: [
        { range: { start: { line: 0, character: 7 }, end: { line: 0, character: 10 } }, text: 'renamed' },
        { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } }, text: 'renamed' },
      ] },
      { path: 'b.ts', expectedHash: hash(Buffer.from('old\n')), edits: [
        { range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } }, text: 'renamed\n// done\n' },
      ] },
    ] });
    expect(result).toMatchObject({ ok: true, results: [{ status: 'replaced' }, { status: 'replaced' }] });
    expect(await readFile(join(root, 'a.ts'), 'utf8')).toBe('\uFEFFconst renamed = 1;\r\nrenamed();\r\n');
    if (!result.ok) return;
    expect(await apply({ kind: 'restore', files: result.results.map(file => ({ path: file.path, expectedHash: file.hash, edits: file.edits })) }))
      .toMatchObject({ results: [{ status: 'restored' }, { status: 'restored' }] });
    expect(await readFile(join(root, 'a.ts'))).toEqual(bytes);
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe('old\n');
  });

  it('rejects overlapping semantic edits and stale edit sets without writing', async () => {
    const apply = (operation: unknown) => applyWorkspaceFileReplace({ rootPath: root, operation }, root, { kind: 'osUser' });
    await writeFile(join(root, 'a.ts'), 'old();\n');
    const edit = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, text: 'new' };
    expect(await apply({ kind: 'editSet', files: [{ path: 'a.ts', expectedHash: hash(Buffer.from('old();\n')), edits: [edit, edit] }] }))
      .toMatchObject({ results: [{ status: 'failed', reason: 'overlapping_edits' }] });
    expect(await apply({ kind: 'editSet', files: [{ path: 'a.ts', expectedHash: hash(Buffer.from('older')), edits: [edit] }] }))
      .toMatchObject({ results: [{ status: 'changed' }] });
    expect(await readFile(join(root, 'a.ts'), 'utf8')).toBe('old();\n');
  });

  it.each(['replace', 'restore'] as const)('applies valid targets in ordinary %s when another preview target changed on disk', async kind => {
    const original = Buffer.from(kind === 'replace' ? '\uFEFFold\r\n' : '\uFEFFnew\r\n');
    await writeFile(join(root, 'a.ts'), original);
    await writeFile(join(root, 'b.ts'), original);
    await writeFile(join(root, 'c.ts'), original);
    const files = ['a.ts', 'b.ts', 'c.ts'].map(path => ({ path, expectedHash: hash(original) }));
    await writeFile(join(root, 'b.ts'), 'agent edit\r\n');
    const outcome = await apply(kind === 'replace'
      ? { kind, matcher, files }
      : { kind, files: files.map(file => ({ ...file, edits: [
        { startUtf16: 1, deleteLength: 3, insertText: 'new', originalText: 'old' },
      ] })) });
    expect(outcome).toMatchObject({ ok: true, results: [
      { path: 'a.ts', status: kind === 'replace' ? 'replaced' : 'restored' },
      { path: 'b.ts', status: 'changed' },
      { path: 'c.ts', status: kind === 'replace' ? 'replaced' : 'restored' },
    ] });
    expect(await readFile(join(root, 'a.ts'))).toEqual(Buffer.from(kind === 'replace' ? '\uFEFFnew\r\n' : '\uFEFFold\r\n'));
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe('agent edit\r\n');
    expect(await readFile(join(root, 'c.ts'))).toEqual(Buffer.from(kind === 'replace' ? '\uFEFFnew\r\n' : '\uFEFFold\r\n'));
  });

  it('refuses the entire semantic edit set when the last preview target changed on disk', async () => {
    const original = Buffer.from('\uFEFFold\r\n');
    await writeFile(join(root, 'a.ts'), original);
    await writeFile(join(root, 'b.ts'), original);
    const files = ['a.ts', 'b.ts'].map(path => ({ path, expectedHash: hash(original) }));
    // The preview has already captured both hashes. An external writer changes
    // the later target before Apply, so even the first target must stay intact.
    await writeFile(join(root, 'b.ts'), 'agent edit\r\n');
    vi.mocked(filesystem.writeFile).mockClear();
    const outcome = await apply({ kind: 'editSet', files: files.map(file => ({ ...file, edits: [
        { range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } }, text: 'new' },
      ] })) });
    expect(outcome).toMatchObject({ ok: true, results: [
      { path: 'a.ts', status: 'skipped', reason: 'edit_set_aborted' },
      { path: 'b.ts', status: 'changed' },
    ] });
    expect(await readFile(join(root, 'a.ts'))).toEqual(original);
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe('agent edit\r\n');
    expect((await filesystem.readdir(root)).sort()).toEqual(['a.ts', 'b.ts']);
  });

  it('validates every semantic target before a source move or buffer write can begin', async () => {
    await writeFile(join(root, 'a.ts'), 'old');
    await writeFile(join(root, 'b.ts'), 'old');
    const edit = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, text: 'next' };
    expect(await apply({ kind: 'editSet', files: [
      { path: 'a.ts', expectedHash: hash(Buffer.from('old')), edits: [edit], renameTo: 'moved.ts' },
      { path: 'b.ts', expectedHash: hash(Buffer.from('old')), edits: [edit, edit] },
    ] })).toMatchObject({ results: [
      { status: 'skipped', reason: 'edit_set_aborted' },
      { status: 'failed', reason: 'overlapping_edits' },
    ] });
    expect(await readFile(join(root, 'a.ts'), 'utf8')).toBe('old');
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe('old');
    await expect(readFile(join(root, 'moved.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('renames a semantic source with importer edits and guarded inverse rename without overwriting a destination', async () => {
    const apply = (operation: unknown) => applyWorkspaceFileReplace({ rootPath: root, operation }, root, { kind: 'osUser' });
    await writeFile(join(root, 'a.ts'), 'export const value = 1;\n');
    await writeFile(join(root, 'b.ts'), "import './a';\n");
    const originalHash = hash(Buffer.from('export const value = 1;\n'));
    const source = { path: 'a.ts', expectedHash: originalHash, edits: [], renameTo: 'renamed.ts' };
    const result = await apply({ kind: 'editSet', files: [source, { path: 'b.ts', expectedHash: hash(Buffer.from("import './a';\n")), edits: [
      { range: { start: { line: 0, character: 10 }, end: { line: 0, character: 11 } }, text: 'renamed' },
    ] }] });
    expect(result).toMatchObject({ results: [{ status: 'replaced', renameTo: 'renamed.ts' }, { status: 'replaced' }] });
    await expect(readFile(join(root, 'a.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe("import './renamed';\n");
    if (!result.ok) return;
    expect(await apply({ kind: 'restore', files: result.results.map(file => ({
      path: file.renameTo ?? file.path, expectedHash: file.hash, edits: file.edits,
      ...(file.renameTo ? { renameTo: file.path } : {}),
    })) })).toMatchObject({ results: [{ status: 'restored' }, { status: 'restored' }] });
    expect(await readFile(join(root, 'a.ts'), 'utf8')).toBe('export const value = 1;\n');
    await writeFile(join(root, 'renamed.ts'), 'user destination');
    expect(await apply({ kind: 'editSet', files: [source, { path: 'b.ts', expectedHash: hash(Buffer.from("import './a';\n")), edits: [
      { range: { start: { line: 0, character: 10 }, end: { line: 0, character: 11 } }, text: 'renamed' },
    ] }] })).toMatchObject({ results: [{ status: 'changed', reason: 'expected_file_absent' }, { status: 'skipped', reason: 'edit_set_aborted' }] });
    expect(await readFile(join(root, 'renamed.ts'), 'utf8')).toBe('user destination');
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe("import './a';\n");
  });

  it('refuses a semantic rename onto a link whose target is missing before any importer changes', async () => {
    await writeFile(join(root, 'a.ts'), 'export const value = 1;\n');
    await writeFile(join(root, 'b.ts'), "import './a';\n");
    await symlink('generated-later.ts', join(root, 'renamed.ts'));
    expect(await apply({ kind: 'editSet', files: [
      { path: 'b.ts', expectedHash: hash(Buffer.from("import './a';\n")), edits: [
        { range: { start: { line: 0, character: 10 }, end: { line: 0, character: 11 } }, text: 'renamed' }] },
      { path: 'a.ts', expectedHash: hash(Buffer.from('export const value = 1;\n')), edits: [], renameTo: 'renamed.ts' },
    ] })).toMatchObject({ results: [{ status: 'skipped', reason: 'edit_set_aborted' }, { status: 'changed', reason: 'expected_file_absent' }] });
    expect(await readlink(join(root, 'renamed.ts'))).toBe('generated-later.ts');
    expect(await readFile(join(root, 'a.ts'), 'utf8')).toBe('export const value = 1;\n');
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe("import './a';\n");
  });

  it.skipIf(process.platform === 'win32')('previews and replaces in the folder whose name ends in a space, not in its sibling', async () => {
    const chosen = join(root, 'project ');
    const sibling = join(root, 'project');
    for (const [folder, text] of [[chosen, 'old chosen'], [sibling, 'old sibling']] as const) {
      await mkdir(folder);
      await writeFile(join(folder, 'a.txt'), text);
    }
    expect(await preview({ rootPath: chosen })).toMatchObject({ ok: true, files: [{ path: 'a.txt', hash: hash(Buffer.from('old chosen')) }] });
    const replace = (text: string) => applyWorkspaceFileReplace({ rootPath: chosen, operation: { kind: 'replace', matcher,
      files: [{ path: 'a.txt', expectedHash: hash(Buffer.from(text)), excludedMatches: [] }] } }, root, { kind: 'osUser' });
    expect(await replace('old sibling')).toMatchObject({ results: [{ status: 'changed' }] });
    expect(await readFile(join(sibling, 'a.txt'), 'utf8')).toBe('old sibling');
    expect(await replace('old chosen')).toMatchObject({ results: [{ status: 'replaced' }] });
    expect(await readFile(join(chosen, 'a.txt'), 'utf8')).toBe('new chosen');
    expect(await readFile(join(sibling, 'a.txt'), 'utf8')).toBe('old sibling');
  });

  it('renames a file nobody may write and still updates its importer', async () => {
    const source = 'export const value = 1;\n';
    const importer = "import './a';\n";
    await writeFile(join(root, 'a.ts'), source, { mode: 0o444 });
    await writeFile(join(root, 'b.ts'), importer);
    const result = await applyWorkspaceFileReplace({ rootPath: root, operation: { kind: 'editSet', files: [
      { path: 'a.ts', expectedHash: hash(Buffer.from(source)), edits: [], renameTo: 'renamed.ts' },
      { path: 'b.ts', expectedHash: hash(Buffer.from(importer)), edits: [
        { range: { start: { line: 0, character: 10 }, end: { line: 0, character: 11 } }, text: 'renamed' },
      ] },
    ] } }, root, { kind: 'osUser' });
    expect(result).toEqual({ ok: true, results: [
      { path: 'a.ts', status: 'replaced', hash: hash(Buffer.from(source)), edits: [], renameTo: 'renamed.ts' },
      expect.objectContaining({ path: 'b.ts', status: 'replaced' }),
    ] });
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe("import './renamed';\n");
  });

  it('maps an agent write during staging to changed through the real guarded writer', async () => {
    const dest = join(root, 'a.txt');
    await writeFile(dest, 'old');
    const { writeFile: write } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    // The filesystem is the boundary. The actual guarded writer and final
    // before-rename hash check both remain real.
    vi.mocked(filesystem.writeFile).mockImplementation(async (path, data, options) => {
      await write(path, data, options);
      if (path !== dest) await write(dest, 'agent changed');
    });
    const result = await apply({ kind: 'replace', matcher, files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')) }] });
    expect(result).toMatchObject({ results: [{ status: 'changed', reason: 'hash_mismatch' }] });
    expect(await readFile(dest, 'utf8')).toBe('agent changed');
  });

  it('keeps importer Undo unattempted when the inverse file move conflicts', async () => {
    const current = "import './renamed';\n";
    await writeFile(join(root, 'a.ts'), 'new user file');
    await writeFile(join(root, 'renamed.ts'), 'export const value = 1;\n');
    await writeFile(join(root, 'b.ts'), current);
    const operation = buildWorkspaceFileRestoreOperation([
      { path: 'a.ts', status: 'replaced', hash: hash(Buffer.from('export const value = 1;\n')), edits: [], renameTo: 'renamed.ts' },
      { path: 'b.ts', status: 'replaced', hash: hash(Buffer.from(current)), edits: [{ startUtf16: 10, deleteLength: 1, insertText: 'renamed', originalText: 'a' }] },
    ]);
    const result = await applyWorkspaceFileReplace({ rootPath: root, operation }, root, { kind: 'osUser' });
    expect(result).toMatchObject({ results: [{ status: 'skipped', reason: 'edit_set_aborted' }, { status: 'changed' }] });
    expect(await readFile(join(root, 'b.ts'), 'utf8')).toBe(current);
    expect(await readFile(join(root, 'a.ts'), 'utf8')).toBe('new user file');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports the canonical writer refusal for read-only files', async () => {
    const dest = join(root, 'a.txt');
    await writeFile(dest, 'old');
    await chmod(dest, 0o444);
    const result = await apply({ kind: 'replace', matcher, files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')) }] });
    expect(result).toMatchObject({ results: [{ status: 'failed', reason: 'file_replace_failed' }] });
    expect(await readFile(dest, 'utf8')).toBe('old');
  });

  it('reports every unattempted file on cancellation', async () => {
    const controller = new AbortController(); controller.abort();
    expect(await apply({ kind: 'replace', matcher, files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old')) }] }, controller.signal))
      .toEqual({ ok: true, results: [], cancelled: ['a.txt'] });
  });

  it('retains the cancelled apply acknowledgement and restores successful files byte-for-byte', async () => {
    const bytes = Buffer.from('\uFEFFold\r\n');
    for (const path of ['a.txt', 'b.txt']) await writeFile(join(root, path), bytes);
    const controller = new AbortController();
    const remote = new AbortController();
    const { writeFile: write } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(filesystem.writeFile).mockImplementation(async (path, data, options) => {
      await write(path, data, options);
      controller.abort();
    });
    // Only the network is adapted: cancellation reaches the daemon signal,
    // while the shared caller, handler, decoder, inverse edits and writer are real.
    const socket = {
      connected: true,
      emit: (event: string, payload: unknown) => {
        expect(event).toBe('rpc-cancel');
        expect(payload).toEqual({ requestId: 'replace-cancel-test' });
        remote.abort();
      },
      emitWithAck: async (_event: string, payload: unknown) => {
        expect(payload).toMatchObject({ waitForResultOnCancel: true });
        const request = (payload as { params: unknown }).params;
        const result = await applyWorkspaceFileReplace(request, root, { kind: 'osUser' }, { signal: remote.signal });
        return { ok: true, result };
      },
    };
    const result = DaemonWorkspaceFileReplaceApplyResponseSchema.parse(await callSocketRpc({ socket,
      target: { kind: 'machine', id: 'machine' }, method: RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY,
      params: { rootPath: root, operation: { kind: 'replace', matcher, files: ['a.txt', 'b.txt'].map(path => ({ path, expectedHash: hash(bytes) })) } },
      content: { mode: 'plain' }, requestId: 'replace-cancel-test', signal: controller.signal, waitForResultOnCancel: true,
    }));
    expect(result).toMatchObject({ results: [{ path: 'a.txt', status: 'replaced' }], cancelled: ['b.txt'] });
    expect(await readFile(join(root, 'a.txt'))).toEqual(Buffer.from('\uFEFFnew\r\n'));
    expect(await readFile(join(root, 'b.txt'))).toEqual(bytes);
    if (!result.ok) return;
    expect(await apply({ kind: 'restore', files: result.results.map(file => ({ path: file.path, expectedHash: file.hash, edits: file.edits })) }))
      .toMatchObject({ results: [{ status: 'restored' }] });
    expect(await readFile(join(root, 'a.txt'))).toEqual(bytes);
  });

  it.each([false, true])('continues bounded previews and reports final coverage (early omission: %s)', async (omitEarlyFile) => {
    const omittedPath = '00-oversized.txt';
    const omittedText = 'old '.repeat(3000);
    if (omitEarlyFile) await writeFile(join(root, omittedPath), omittedText);
    const text = `old ${'é'.repeat(Math.floor(WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES / 6))}\n`;
    for (const path of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) await writeFile(join(root, path), text);
    const files: { path: string; expectedHash: string }[] = [];
    let pages = 0;
    let cursor: { path: string } | undefined;
    do {
      const page = await preview({ contextLines: 0, ...(cursor ? { cursor } : {}) });
      expect(page.ok).toBe(true);
      if (!page.ok) return;
      pages++;
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES);
      files.push(...page.files.map(({ path, hash }) => ({ path, expectedHash: hash })));
      cursor = page.cursor;
      expect(page.hasMore).toBe(Boolean(cursor));
      if (!cursor) expect(page.coverage).toBe(omitEarlyFile ? 'partial' : 'complete');
    } while (cursor);
    expect(pages).toBeGreaterThan(1);
    expect(files.map(file => file.path)).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    const result = await apply({ kind: 'replace', matcher, files });
    expect(result).toMatchObject({ ok: true, results: files.map(({ path }) => ({ path, status: 'replaced' })) });
    if (omitEarlyFile) expect(await readFile(join(root, omittedPath), 'utf8')).toBe(omittedText);
  });

  it('skips invalid UTF8 and binary bytes while preserving text preview/apply parity', async () => {
    await writeFile(join(root, 'invalid.txt'), Buffer.from([255, ...Buffer.from('old')]));
    await writeFile(join(root, 'binary.txt'), Buffer.from('old\0bytes'));
    await writeFile(join(root, 'plain.txt'), 'old old\r\n');
    const page = await preview();
    expect(page).toMatchObject({ ok: true, skipped: { notText: 1 }, binaryFilesSkipped: true, files: [{ path: 'plain.txt', matchCount: 2 }] });
    if (!page.ok) return;
    const result = await apply({ kind: 'replace', matcher, files: page.files.map(file => ({ path: file.path, expectedHash: file.hash })) });
    expect(result).toMatchObject({ ok: true, results: [{ matchCount: page.files[0].matchCount }] });
  });

  it('uses JavaScript lookaround for preview and guarded apply after native discovery fallback', async () => {
    await writeFile(join(root, 'a.txt'), 'old token old other\n');
    const matcher = { query: 'old(?= token)', replacement: 'new', regex: true, matchCase: true };
    const page = await preview(matcher);
    expect(page).toMatchObject({ ok: true, files: [{ path: 'a.txt', matchCount: 1 }] });
    if (!page.ok) return;
    expect(await apply({ kind: 'replace', matcher, files: page.files.map(file => ({ path: file.path, expectedHash: file.hash })) }))
      .toMatchObject({ ok: true, results: [{ status: 'replaced', matchCount: 1 }] });
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('new token old other\n');
  });

  it('refuses whole disk and non-Git home folder with root_too_broad on replace preview while allowing dotfiles Git home', async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), 'happier-ws-rep-home-'));
    const previousHome = process.env.HOME;
    try {
      process.env.HOME = fakeHome;
      await writeFile(join(fakeHome, 'a.txt'), 'old\n');
      const diskRes = await previewWorkspaceFileReplace({ rootPath: '/', query: 'old', replacement: 'new' }, fakeHome, { kind: 'osUser' });
      expect(diskRes).toMatchObject({ ok: false, code: 'root_too_broad' });
      const homeRes = await previewWorkspaceFileReplace({ rootPath: fakeHome, query: 'old', replacement: 'new' }, fakeHome, { kind: 'osUser' });
      expect(homeRes).toMatchObject({ ok: false, code: 'root_too_broad' });
      await mkdir(join(fakeHome, '.git'));
      const dotRes = await previewWorkspaceFileReplace({ rootPath: fakeHome, query: 'old', replacement: 'new' }, fakeHome, { kind: 'osUser' });
      expect(dotRes).toMatchObject({ ok: true, binaryFilesSkipped: true, files: [{ path: 'a.txt', matchCount: 1 }] });
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      await rm(fakeHome, { recursive: true, force: true });
    }
  });

  it('discovers zero-width matches in empty files and keeps JavaScript word-boundary semantics', async () => {
    await writeFile(join(root, 'empty.txt'), '');
    await writeFile(join(root, 'unicode.txt'), 'éfoo');
    const empty = await preview({ query: '^$', replacement: 'new', regex: true });
    expect(empty).toMatchObject({ ok: true, files: [{ path: 'empty.txt', matchCount: 1 }] });
    expect(await preview({ query: '\\bfoo', regex: true })).toMatchObject({ ok: true, files: [{ path: 'unicode.txt', matchCount: 1 }] });
  });

  it.each(['replace', 'editSet'] as const)('sizes %s receipts with work proportional to the files', async kind => {
    const original = 'old';
    const expectedHash = hash(Buffer.from(original));
    const edits = [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, text: 'new' }];
    const stringify = JSON.stringify;
    for (const count of [16, 64]) {
      const files = Array.from({ length: count }, (_, index) => ({
        path: `note-${String(index).padStart(2, '0')}.txt`, expectedHash,
      }));
      await Promise.all(files.map(file => writeFile(join(root, file.path), original)));
      let serializedBytes = 0;
      const measure = vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
        const json = stringify(value, replacer, space);
        if (value && typeof value === 'object'
          && ('results' in value || ('path' in value && 'status' in value) || 'startUtf16' in value)) {
          serializedBytes += Buffer.byteLength(json);
        }
        return json;
      });
      const operation = kind === 'replace' ? { kind, matcher, files }
        : { kind, files: files.map(file => ({ ...file, edits })) };
      const result = await applyWorkspaceFileReplace({ rootPath: root, operation }, root, { kind: 'osUser' })
        .finally(() => measure.mockRestore());

      expect(result.ok && result.results.length === count
        && result.results.every(file => file.status === 'replaced' && file.edits?.length === 1)).toBe(true);
      expect(serializedBytes).toBeLessThanOrEqual(6 * Buffer.byteLength(stringify(result)));
    }
  });

  it.each([
    ['replace', 0], ['replace', 1], ['editSet', 0], ['editSet', 1],
  ] as const)('applies %s at the UTF-8 reply limit plus %i byte', async (kind, extraByte) => {
    const paths = ['café.txt', '😀.txt'];
    const query = 'é😀a*';
    const replacement = '雪';
    const receipt = (path: string, originalText: string) => ({
      path, status: 'replaced', hash: hash(Buffer.from(replacement)),
      ...(kind === 'replace' ? { matchCount: 1 } : {}),
      edits: [{ startUtf16: 0, deleteLength: originalText.length, insertText: replacement, originalText }],
    });
    const first = 'é😀';
    const reply = (last: string) => ({ ok: true, results: [receipt(paths[0], first), receipt(paths[1], last)] });
    // The UTF-16 delete length in the second receipt also takes space in JSON.
    const emptyPaddingSize = Buffer.byteLength(JSON.stringify(reply(first)));
    const guess = first + 'a'.repeat(WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES - emptyPaddingSize + extraByte);
    const excess = Buffer.byteLength(JSON.stringify(reply(guess))) - WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES - extraByte;
    const last = guess.slice(0, guess.length - excess);
    const expected = reply(last);
    expect(Buffer.byteLength(JSON.stringify(expected))).toBe(WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES + extraByte);

    const files = await Promise.all([first, last].map(async (text, index) => {
      const path = paths[index];
      await writeFile(join(root, path), text);
      return { path, expectedHash: hash(Buffer.from(text)), edits: [{
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: text.length } }, text: replacement,
      }] };
    }));
    const result = await apply(kind === 'replace'
      ? { kind, matcher: { query, replacement, matchCase: true, regex: true },
        files: files.map(({ path, expectedHash }) => ({ path, expectedHash })) }
      : { kind, files });

    if (extraByte) {
      expect(result).toEqual({ ok: true, results: [
        kind === 'replace' ? expected.results[0] : { path: paths[0], status: 'skipped', reason: 'edit_set_aborted' },
        { path: paths[1], status: 'failed', reason: 'transport_ceiling' },
      ] });
    } else {
      expect(JSON.stringify(result) === JSON.stringify(expected)).toBe(true);
    }
    const contents = () => Promise.all(paths.map(path => readFile(join(root, path), 'utf8')));
    expect(await contents()).toEqual([extraByte && kind === 'editSet' ? first : replacement, extraByte ? last : replacement]);

    if (!result.ok) throw new Error('Expected file receipts');
    const undo = buildWorkspaceFileRestoreOperation(result.results);
    expect(await apply(undo)).toEqual({ ok: true, results: undo.files.map(file => ({
      path: file.path, status: 'restored', hash: files.find(original => original.path === file.path)!.expectedHash,
    })) });
    expect(await contents()).toEqual([first, last]);
  });

  it('does not write when the inverse edits cannot fit the transport result', async () => {
    await writeFile(join(root, 'a.txt'), 'old old');
    const result = await apply({ kind: 'replace', matcher: { ...matcher, replacement: 'n'.repeat(WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES / 2) },
      files: [{ path: 'a.txt', expectedHash: hash(Buffer.from('old old')) }] });
    expect(result).toMatchObject({ results: [{ status: 'failed', reason: 'transport_ceiling' }] });
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('old old');
  });

  it('bounds rejected-file replies with explicit truncation before any file can be changed', async () => {
    const outside = `../${'x'.repeat(Math.ceil(WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES / 2))}`;
    const result = await applyWorkspaceFileReplace({ rootPath: root, operation: { kind: 'replace', matcher,
      files: [0, 1, 2].map(index => ({ path: `${outside}${index}`, expectedHash: hash(Buffer.from('old')) })),
    } }, root, { kind: 'osUser' });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES);
    expect(result).toMatchObject({ ok: true, truncated: true, results: [{ status: 'failed', reason: 'transport_ceiling' }] });
    expect(DaemonWorkspaceFileReplaceApplyResponseSchema.safeParse(result).success).toBe(true);
    expect(filesystem.writeFile).not.toHaveBeenCalled();
  });

  it('reports incomplete coverage for an indivisible oversized file while keeping readable results', async () => {
    await writeFile(join(root, 'huge.txt'), `${'old '.repeat(3000)}\n`);
    await writeFile(join(root, 'small.txt'), 'old\n');
    const page = await preview();
    expect(page).toMatchObject({ ok: true, coverage: 'partial', hasMore: false, files: [{ path: 'small.txt' }] });
    if (page.ok) expect(page.files).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('answers an empty preview as incomplete when one file cannot be read', async () => {
    await writeFile(join(root, 'readable.txt'), 'hay\n');
    const unreadable = join(root, 'private.txt');
    await writeFile(unreadable, 'hay\n');
    await chmod(unreadable, 0o000);
    try {
      expect(await preview()).toMatchObject({ ok: true, files: [], hasMore: false, coverage: 'partial' });
    } finally { await chmod(unreadable, 0o600); }
  });

  it('runs replace preview ripgrep discovery with bounded threads and background scheduling', async () => {
    await writeFile(join(root, 'sample.txt'), 'needle\n');
    const spy = vi.spyOn(ripgrep, 'run');
    try {
      const response = await preview({ rootPath: root, query: 'needle', replacement: 'pin' });
      expect(response).toMatchObject({ ok: true, files: [{ path: 'sample.txt' }] });
      expect(spy).toHaveBeenCalledTimes(1);
      const [args, options] = spy.mock.calls[0]!;
      const threadsIdx = args.indexOf('--threads');
      expect(threadsIdx).toBeGreaterThanOrEqual(0);
      expect(Number(args[threadsIdx + 1])).toBeGreaterThanOrEqual(1);
      expect(Number(args[threadsIdx + 1])).toBeLessThanOrEqual(2);
      expect(options).toMatchObject({ scheduling: 'background' });
    } finally {
      spy.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('terminates a real rg child process in replace preview when context.deadlineAtMs expires', async () => {
    const stalled = join(root, 'stalled-replace-deadline');
    await filesystem.mkdir(stalled, { recursive: true });
    const fifo = join(stalled, 'stall.fifo');
    execFileSync('mkfifo', [fifo]);
    let childPid: number | undefined;
    const observedSource = {
      ...localWorkspaceSource,
      toolLaunch: (request: Parameters<typeof localWorkspaceSource.toolLaunch>[0]) => {
        if (request.tool === 'ripgrep') {
          return localWorkspaceSource.toolLaunch({ ...request, args: request.args.slice(0, -1).concat(fifo) });
        }
        return localWorkspaceSource.toolLaunch(request);
      },
      spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
        const child = localWorkspaceSource.spawn(request);
        childPid = child.pid;
        return child;
      },
    };
    const isPidAlive = (pid: number): boolean => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    const startedAt = Date.now();
    try {
      await expect(runWithWorkspaceSource(observedSource, () => previewWorkspaceFileReplace(
        { rootPath: stalled, query: 'never-matches', replacement: 'x' },
        stalled,
        { kind: 'osUser' },
        { signal: new AbortController().signal, deadlineAtMs: Date.now() + 250 },
      ))).rejects.toMatchObject({ name: 'AbortError' });
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(childPid).toBeTypeOf('number');
      await vi.waitFor(() => { expect(isPidAlive(childPid!)).toBe(false); }, { timeout: 2_000 });
    } finally {
      if (childPid !== undefined) {
        try { process.kill(childPid, 'SIGKILL'); } catch { /* already exited */ }
      }
    }
  }, 15_000);
});
