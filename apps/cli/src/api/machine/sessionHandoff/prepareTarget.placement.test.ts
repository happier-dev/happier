import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { createSessionAgentIsolationMemberPreparation } from '@/daemon/agentIsolation/sessionPreparation';
import { prepareDaemonAgentIsolationIdentity } from '@/daemon/spawn/prepareDaemonAgentIsolationIdentity';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createSessionHandoffPrepareTargetActionHandler } from './prepareTarget';
import { seedManagedSessionDirectory } from '@/session/creation/seedManagedSessionDirectory';
import { createWorkspaceSyncSeedExport } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { ApiMachineClient } from '@/api/apiMachine';
import { configuration } from '@/configuration';
import * as installationStore from '@/daemon/identity/store';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionHandoffPrepareTargetResultGetSuccessResponseSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';

const acl = vi.hoisted(() => new Map<number, Map<string, string>>());
// Native passwd and ACL utilities are OS boundaries; admission and jobs stay real.
vi.mock('@happier-dev/cli-common/process', async original => {
  const actual = await original<typeof import('@happier-dev/cli-common/process')>();
  return { ...actual, execFileWithDeadline: async (...args: Parameters<typeof actual.execFileWithDeadline>) => args[0] === 'getent'
    ? { stdout: 'happier-agent:x:2403:2403::/var/lib/happier-agent:/usr/sbin/nologin\n', stderr: '' }
    : actual.execFileWithDeadline(...args) };
});
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(),
  execFile(command: string, args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) {
    const path = args.at(-1)!;
    const metadata = statSync(path);
    const mode = metadata.mode;
    const access = (bits: number) => `${bits & 4 ? 'r' : '-'}${bits & 2 ? 'w' : '-'}${bits & 1 ? 'x' : '-'}`;
    const entries = acl.get(metadata.ino) ?? new Map([['user:', access((mode >> 6) & 7)], ['group:', access((mode >> 3) & 7)], ['other:', access(mode & 7)]]);
    acl.set(metadata.ino, entries);
    if (command !== 'setfacl') return done(new Error('Unexpected native ACL command'), '');
    if (args.includes('-k')) for (const key of entries.keys()) if (key.startsWith('default:')) entries.delete(key);
    const replacement = args.indexOf('--set');
    if (replacement >= 0) for (const key of entries.keys()) if (!key.startsWith('default:')) entries.delete(key);
    if (replacement >= 0) for (const entry of args[replacement + 1]!.split(',')) {
      const parts = entry.split(':'); const value = parts.pop()!;
      const key = parts.join(':').replace(/^d:/, 'default:').replace(/^u:/, 'user:');
      entries.set(key, value);
    }
    done(null, '');
  },
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); acl.clear(); });

it('creates the chosen conversation-only destination before native import', async () => {
  const activeServerDir = await mkdtemp(join(tmpdir(), 'handoff-new-destination-'));
  const activePrepareJobs = new Map<string, Promise<void>>();
  try {
    const handoffId = 'conversation-only';
    const targetPath = join(activeServerDir, 'new-folder');
    const identity = { sessionId: 'moved-session', sourceMachineId: 'own-machine', targetMachineId: 'own-machine' };
    const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir });
    const bundle = await sourceExportStore.writeAgentBundleFile({ handoffId,
      agentBundle: { agentId: 'claude', remoteSessionId: 'native', transcriptBase64: 'e30K' } });
    await sourceExportStore.save({ handoffId, ...identity, exportedAtMs: 1, agentBundle: bundle });
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    let destinationAtImport: boolean | undefined;
    const handler = createSessionHandoffPrepareTargetActionHandler({
      prepareJobStore, sourceExportStore, activePrepareJobs, prepareTargetJobLeaseOwnerId: 'placement-test',
      runtimeConfig: { activeServerDir },
      // The provider requires its cwd before importing the native conversation.
      importSessionBundle: async (_bundle, directory) => {
        destinationAtImport = statSync(directory, { throwIfNoEntry: false })?.isDirectory() ?? false;
        if (!destinationAtImport) throw new Error('The native import cwd is missing');
        return {
          remoteSessionId: 'native',
          directSource: { kind: 'claudeConfig', configDir: null, projectId: null },
          resume: { directory, agent: 'claude', resume: 'native', transcriptStorage: 'persisted',
            approvedNewDirectoryCreation: true },
        };
      },
    });
    const prepare = await handler.handle({
      handoffId, ...identity,
      sourceSessionStorageMode: 'persisted', negotiatedTransportStrategy: 'direct_peer',
      targetPath, workspaceAction: { kind: 'none' },
    });
    expect(prepare).toMatchObject({ handoffId, status: { status: 'pending' } });
    await Promise.all(activePrepareJobs.values());
    expect(destinationAtImport).toBe(true);
    expect(await prepareJobStore.findByHandoffId(handoffId)).toMatchObject({
      status: { status: 'ready_for_cutover' },
      prepareTargetResult: { resume: { directory: targetPath, approvedNewDirectoryCreation: true } },
    });
  } finally {
    await Promise.all(activePrepareJobs.values());
    await rm(activeServerDir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== 'linux').each(['owner', 'guest', 'isolation-off'] as const)(
  'prepares a managed move through the installed Machine route (%s)', async mode => {
    const root = await mkdtemp(join(tmpdir(), 'handoff-machine-placement-'));
    const activeServerDir = join(root, 'server');
    const workspace = join(root, 'accepted');
    const sourcePath = join(root, 'source');
    await Promise.all([mkdir(activeServerDir), mkdir(workspace), mkdir(sourcePath)]);
    const previousServerDir = configuration.activeServerDir;
    Object.assign(configuration, { activeServerDir });
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'));
    const installationId = 'installed-target';
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
      installationId, version: 1, createdAt: 1, publicKey: 'fixture', privateKey: 'fixture',
    });
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    await runtime.registry.activateContributionsOnDemand([
      { pluginId: 'happier.agent.claude', family: 'agents', localId: 'claude' },
    ]);
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.fixture`;
    const machine = new ApiMachineClient(token, { id: 'target', encryptionMode: 'plain', metadata: null,
      metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined, {
      resolveCurrentServerIdentityId: () => 'srv_handoff_placement',
      agentIsolation: { read: () => ({ enabled: mode !== 'isolation-off', status: { kind: 'effective', platform: 'linux' },
        workspaceRoots: [workspace] }) },
    });
    try {
      const handoffId = 'managed-move';
      const transferId = `session-handoff:${handoffId}:workspace-seed`;
      const nativeId = '8b21f1a9-79ea-48a2-bfac-4a0496857bcc';
      await writeFile(join(sourcePath, 'notes.txt'), 'source workspace');
      const seed = await createWorkspaceSyncSeedExport({ operationId: transferId, activeServerDir, sourcePath,
        workspaceTransfer: { includeIgnoredMode: 'include_selected', ignoredIncludeGlobs: [], includeAllIgnored: true } });
      const transcript = `${JSON.stringify({ type: 'user', sessionId: nativeId })}\n`;
      const agentBundle = await createSessionHandoffSourceExportStore({ activeServerDir }).writeAgentBundleFile({ handoffId,
        agentBundle: { agentId: 'claude', remoteSessionId: nativeId, transcriptBase64: Buffer.from(transcript).toString('base64') } });
      const acquireTransport = vi.fn(async () => ({ strategy: 'direct_peer' as const, release: async () => {},
        requestPayload: async ({ transferId: requested, destinationPath }: { transferId: string; destinationPath: string }) => {
          if (requested === `session-handoff:${handoffId}:provider-bundle-file`) return copyFile(agentBundle.filePath, destinationPath);
          const payload = requested === transferId ? seed.payloadSource
            : await seed.onDemandScope.resolvePayloadSourceOnOpen({ transferId: requested, requestBody: undefined });
          if (payload.kind === 'buffer') await writeFile(destinationPath, payload.payload);
          else if (payload.kind === 'file') await copyFile(payload.filePath, destinationPath);
          else throw new Error('Unexpected peer payload');
        } }));
      machine.setRPCHandlers({ spawnSession: async () => { throw new Error('Prepare must not spawn'); },
        stopSession: async () => false, requestShutdown: () => {} }, { acquireSessionHandoffPayloadTransport: acquireTransport });

      const machineAdmission = { actorAccountId: mode === 'guest' ? 'guest' : 'owner', custodianAccountId: 'owner',
        machineId: 'target', installationId, role: 'manage' as const, encryptionMode: 'plain' as const };
      const admitted = { rpcContext: { machineAdmission }, admissionResult: { ok: true as const, machineAdmission } };
      const prepare = await machine.invokeLocalMachineAction(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3, {
        handoffId, operationId: 'move-operation', sessionId: 'moved-session', targetDirectory: { kind: 'managed' },
        sourceMachineId: 'source', targetMachineId: 'target', sourceSessionStorageMode: 'persisted',
        negotiatedTransportStrategy: 'direct_peer', targetPath: '/private/source-placeholder', handoffMetadataV2: {
          workspaceSeedTransferPublication: { transferId, sizeBytes: seed.payloadSource.sizeBytes!,
            manifestHash: seed.payloadSource.manifestHash!, endpointCandidates: [] },
        },
      }, admitted);
      if (mode === 'guest') {
        expect(prepare).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(acquireTransport).not.toHaveBeenCalled();
        return;
      }
      expect(prepare).toMatchObject({ handoffId, status: { status: 'pending' } });
      const method = RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V3;
      const read = () => machine.invokeLocalMachineAction(method, { handoffId }, admitted);
      const store = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
      await vi.waitFor(async () => {
        const job = await store.findByHandoffId(handoffId);
        expect(await read(), JSON.stringify(job)).not.toMatchObject({ errorCode: 'not_found' });
      }, { timeout: 30_000 });
      const result = SessionHandoffPrepareTargetResultGetSuccessResponseSchema.parse(await read());
      expect(result).toMatchObject({ handoffId, remoteSessionId: nativeId, status: { status: 'ready_for_cutover' },
        resume: { resume: nativeId } });
      const { resume, directSource } = result;
      if (directSource.kind !== 'claudeConfig' || typeof directSource.configDir !== 'string'
        || typeof directSource.projectId !== 'string') throw new Error('Expected the imported Claude transcript');
      expect(resume.directory.startsWith(`${workspace}/`)).toBe(mode === 'owner');
      const notes = join(resume.directory, 'notes.txt');
      expect(await readFile(notes, 'utf8')).toBe('source workspace');
      expect(acl.get(statSync(notes).ino)?.get('user:2403')).toBe(mode === 'owner' ? 'rw-' : undefined);
      expect(await readFile(join(directSource.configDir, 'projects', directSource.projectId, `${nativeId}.jsonl`), 'utf8')).toBe(transcript);
    } finally {
      await machine.shutdown();
      await runtime.dispose();
      Object.assign(configuration, { activeServerDir: previousServerDir });
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it.skipIf(process.platform !== 'linux')('holds admitted placement before ingress bootstrap disposal while the target job continues', async () => {
  const session = await createProjectSessionRuntimeFixture({ homeServerIdentityId: 'srv_handoff_placement',
    machineAccess: { custodianAccountId: 'requester', role: 'manage', admitted: true } });
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
  const workspace = await mkdtemp(join(tmpdir(), 'handoff-accepted-root-'));
  let releaseNative!: () => void;
  const nativePending = new Promise<void>(resolve => { releaseNative = resolve; });
  const activePrepareJobs = new Map<string, Promise<void>>();
  try {
    await writeFile(join(workspace, 'notes.txt'), 'source workspace');
    const transferId = 'session-handoff:held:workspace-seed';
    const seed = await createWorkspaceSyncSeedExport({ operationId: transferId, activeServerDir: session.directory, sourcePath: workspace,
      workspaceTransfer: { includeIgnoredMode: 'include_selected', ignoredIncludeGlobs: [], includeAllIgnored: true } });
    const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir: session.directory });
    const agentBundle = await sourceExportStore.writeAgentBundleFile({ handoffId: 'held',
      agentBundle: { agentId: 'claude', remoteSessionId: 'native', transcriptBase64: 'e30K' } });
    await sourceExportStore.save({ handoffId: 'held', exportedAtMs: 1, agentBundle });
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir: session.directory });
    let admitted = false;
    let importedPath = '';
    const handler = createSessionHandoffPrepareTargetActionHandler({ prepareJobStore, sourceExportStore, activePrepareJobs,
      prepareTargetJobLeaseOwnerId: 'placement-test', runtimeConfig: { activeServerDir: session.directory },
      acquirePayloadTransport: async () => ({ strategy: 'direct_peer', release: async () => {},
        requestPayload: async request => {
          if (request.transferId === 'session-handoff:held:provider-bundle-file') {
            await copyFile(agentBundle.filePath, request.destinationPath);
            return;
          }
          const payload = request.transferId === transferId ? seed.payloadSource
            : await seed.onDemandScope.resolvePayloadSourceOnOpen({ transferId: request.transferId, requestBody: undefined });
          if (payload.kind === 'buffer') await writeFile(request.destinationPath, payload.payload);
          else if (payload.kind === 'file') await copyFile(payload.filePath, request.destinationPath);
          else throw new Error('Unexpected native transfer');
        } }),
      prepareManagedDirectoryPlacement: async (request, context) => {
        const prepared = await prepareDaemonAgentIsolationIdentity({ hasAgentRuntime: true,
          prepareAgentIsolationMember: createSessionAgentIsolationMemberPreparation({ machineId: session.bootstrap.attribution.machineId,
            custodianAccountId: session.bootstrap.attribution.accountId,
            agentIsolation: { read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] }) },
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_handoff_placement', machineId: session.bootstrap.attribution.machineId }),
          })(context?.requesterSessionBootstrap ? { bootstrap: context.requesterSessionBootstrap } : null, context!.signal),

          managedDirectory: { directory: request.targetPath, workspaceRoots: [workspace] }, signal: context?.signal,
        });
        if (!prepared.ok) throw new Error('Canonical placement refused');
        admitted = true;
        return prepared.payloadPlacement;
      },
      // The native provider import is the external boundary; keep it pending
      // across ingress disposal, then exercise ordinary typed failure cleanup.
      importSessionBundle: async (_bundle, targetPath) => {
        importedPath = targetPath;
        expect(await readFile(join(targetPath, 'notes.txt'), 'utf8')).toBe('source workspace');
        expect(acl.get(statSync(join(targetPath, 'notes.txt')).ino)?.get('user:2403')).toBe('rw-');
        await nativePending;
        throw Object.assign(new Error('Native import version unsupported'), { code: 'agent_version_unsupported' });
      },
    });
    await handler.handle({ handoffId: 'held', operationId: 'held-operation', sessionId: 'target-session', targetDirectory: { kind: 'managed' },
      sourceMachineId: 'source', targetMachineId: 'target', sourceSessionStorageMode: 'persisted',
      negotiatedTransportStrategy: 'direct_peer', targetPath: '/daemon/private/placeholder', handoffMetadataV2: {
        workspaceSeedTransferPublication: { transferId, sizeBytes: seed.payloadSource.sizeBytes!, manifestHash: seed.payloadSource.manifestHash!, endpointCandidates: [] },
      } },
    { requesterSessionBootstrap: session.bootstrap, signal: new AbortController().signal });
    expect(admitted).toBe(true);
    await session.bootstrap.dispose();
    const jobs = [...activePrepareJobs.values()];
    releaseNative();
    await Promise.all(jobs);
    expect(importedPath.startsWith(`${workspace}/`), (await prepareJobStore.read('prepare_held'))?.lastErrorMessage).toBe(true);
    expect((await prepareJobStore.read('prepare_held'))?.lastErrorCode).toBe('agent_version_unsupported');
    expect(await createManagedSessionDirectories({ activeServerDir: session.directory }).listRecords()).toEqual([]);
  } finally {
    releaseNative(); await Promise.all(activePrepareJobs.values());
    await runtime.dispose(); await rm(workspace, { recursive: true, force: true });
  }
});

// Fork and handoff use the same real seed materializer; only OS ACL utilities are modeled.
it.skipIf(process.platform !== 'linux')('gives the retained fork member access to copied files and executable entries before launch', async () => {
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
  const directory = await mkdtemp(join(tmpdir(), 'fork-member-seed-access-'));
  try {
    const workspace = join(directory, 'accepted'); await mkdir(workspace);
    const owner = createManagedSessionDirectories({ activeServerDir: directory, payloadPlacement: { root: workspace, agentUid: 2403 } });
    const source = await owner.materializeForFreshSpawn({ sessionCreationTag: 'source' });
    await owner.bind({ allocationId: source.allocationId, sessionId: 'source' });
    await mkdir(join(source.directory, 'scripts'));
    await writeFile(join(source.directory, 'notes.txt'), 'retained seed', { mode: 0o600 });
    await writeFile(join(source.directory, 'scripts', 'run'), '#!/bin/sh\n', { mode: 0o700 });
    const target = await owner.materializeForFreshSpawn({ sessionCreationTag: 'fork' });
    await owner.bind({ allocationId: target.allocationId, sessionId: 'fork' });
    expect(await seedManagedSessionDirectory({ activeServerDir: directory, allocationId: target.allocationId,
      seed: { sourceSessionId: 'source', sourceSessionCreationTag: 'source', sourcePath: source.directory } })).toEqual({ ok: true });
    expect(await readFile(join(target.directory, 'notes.txt'), 'utf8')).toBe('retained seed');
    expect(acl.get(statSync(join(target.directory, 'notes.txt')).ino)?.get('user:2403')).toBe('rw-');
    expect(acl.get(statSync(join(target.directory, 'scripts', 'run')).ino)?.get('user:2403')).toBe('rwx');
    expect(acl.get(statSync(join(target.directory, 'scripts')).ino)?.get('default:user:2403')).toBe('rwx');
    expect(acl.has(statSync(join(directory, 'session-directories', '.owners')).ino)).toBe(false);
  } finally { await runtime.dispose(); await rm(directory, { recursive: true, force: true }); }
});
