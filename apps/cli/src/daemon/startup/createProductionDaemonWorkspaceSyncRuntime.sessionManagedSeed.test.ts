import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { Duplex, PassThrough } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import {
  createActionExecutor,
  materializeWorkflowAcceptedSnapshotV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { createPlainProjectAccountRefRow, createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { materializeWorkspaceRefForMachineRoot } from '@/workspaces/workspaceRefsV1';
import { prepareSessionTargetWorkspace } from '@/daemon/spawn/prepareSessionTargetPlacement';
import { readProjectAccountRows, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { runWorkspaceEffectWorker } from '@/workspaces/activation/workspaceEffectWorker';
import { startPrivateProjectSyncChannel } from '@/workspaces/activation/privateProjectCheckoutProcess';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createDefaultWorkspaceContentPolicyV1, computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { openProject } from '@/workspaces/activation/openProject';
import { BrokerProtocolError } from '@/workspaces/sync/transport/workspaceSyncBrokerProtocol';
import { openWorkflowRunSandbox } from '../workflows/openRunSandbox';
import { createProductionWorkflowRunCoordinator } from '../workflows/production';
import { createWorkflowRunStorageTestkit } from '../workflows/workflowRunStorage.testkit';
import {
  acquireWorkspaceSyncTestScmRuntime,
  createStartedProductionDaemonWorkspaceSyncRuntime as createProductionDaemonWorkspaceSyncRuntime,
  createWorkspaceSyncNativeProcessTestBoundary,
  warmWorkspaceSyncTestScmWorker,
} from './createProductionDaemonWorkspaceSyncRuntime.testkit';

await warmWorkspaceSyncTestScmWorker();

async function setupManagedSessionFixture(serverId: string, sourceKind: 'git' | 'empty' = 'git',
  nativeCommands?: Parameters<typeof createWorkspaceSyncNativeProcessTestBoundary>[0], sandbox = false) {
  const directory = await mkdtemp(join(tmpdir(), 'managed-session-seed-'));
  const sourceRootPath = join(directory, 'host-source');
  const home = join(directory, 'guest-home');
  const targetRootPath = sandbox
    ? join(home, '.happier', 'workspaces', createHash('sha256').update(JSON.stringify(['owner', sourceRootPath])).digest('hex'))
    : join(directory, 'guest', 'workspace');
  await Promise.all([mkdir(sourceRootPath, { recursive: true }), mkdir(dirname(targetRootPath), { recursive: true }), mkdir(home, { recursive: true })]);
  const binaryPayload = Buffer.from([0, 1, 2, 255, 128, 0, 42, 10]);
  if (sourceKind === 'git') {
    await writeFile(join(sourceRootPath, 'README.md'), 'pf10-source-sentinel\n');
    await writeFile(join(sourceRootPath, 'data.bin'), binaryPayload);
    await writeFile(join(sourceRootPath, '.gitignore'), 'ignored.secret\n');
    runScmExecutable(sourceRootPath, 'git', ['init', '-q']);
    runScmExecutable(sourceRootPath, 'git', ['add', 'README.md', 'data.bin', '.gitignore']);
    runScmExecutable(sourceRootPath, 'git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'base']);
    await writeFile(join(sourceRootPath, 'ignored.secret'), 'must-not-copy\n');
  }

  const scmRuntime = await acquireWorkspaceSyncTestScmRuntime();
  const holderPath = resolveSessionHolderExecutablePath();
  const helperPath = resolveProcessCustodySupportExecutable('linux');
  expect(holderPath).toBeTruthy();
  expect(helperPath).toBeTruthy();

  const serverUrl = `https://${serverId}.invalid`;
  await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl });
  const credentialsFor = (accountId: string) => ({
    token: [Buffer.from('{}').toString('base64url'), Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url'), 'signature'].join('.'),
    encryption: null,
  });
  const credentials = credentialsFor('owner');
  const accountRows = new Map<string, ReturnType<typeof createProjectAccountRowsHttpBoundary>>();
  const rows: unknown[] = [];
  accountRows.set(`Bearer ${credentials.token}`, createProjectAccountRowsHttpBoundary(rows));
  const giveBothAccountsTheSource = (otherAccount: string) => {
    const { workspaceRef } = materializeWorkspaceRefForMachineRoot([], { serverId, machineId: 'host',
      rootPath: sourceRootPath, nowMs: 1, createId: () => 'shared-project-source' });
    const row = createPlainProjectAccountRefRow(workspaceRef);
    rows.push(row);
    const otherCredentials = credentialsFor(otherAccount);
    accountRows.set(`Bearer ${otherCredentials.token}`, createProjectAccountRowsHttpBoundary([row]));
    return { otherCredentials, source: { serverId, machineId: 'host', workspaceId: workspaceRef.id, rootPath: sourceRootPath } };
  };
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (String(url).endsWith('/v1/account/profile')) return { status: 200, data: { id: 'owner' } };
    return { status: 200, data: String(url).endsWith('/currentness')
      ? { mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null }
      : { mode: 'plain', updatedAt: 0 } };
  });
  const post = vi.spyOn(axios, 'post').mockImplementation((url, body, config) => {
    const http = accountRows.get(String(config?.headers?.Authorization));
    if (!http) throw new Error('Unrecognized Account rows request');
    return http(url, body);
  });

  const boundary = createWorkspaceSyncNativeProcessTestBoundary(nativeCommands);
  const channels: Duplex[] = [];
  const workers: Promise<void>[] = [];
  const capturedNetworks: Parameters<typeof startPrivateProjectSyncChannel>[0]['network'][] = [];
  const guestAgents: Parameters<typeof startPrivateProjectSyncChannel>[0]['configuration']['agent'][] = [];
  const remoteSourceCalls = vi.fn(async () => {
    throw Object.assign(new Error('Original Project SOURCE envelope is unavailable'), { code: 'peer_unavailable' });
  });
  const seedExportCalls = vi.fn(async () => {
    throw Object.assign(new Error('Workspace seed authority is unavailable'), { code: 'peer_unavailable' });
  });

  const openTarget = vi.fn();
  const ensureRuntime = vi.fn(async () => ({ binaryPath: '/guest/happier' }));
  const runtime = await runWithServerHttpBaseUrl(serverUrl, async () => {
    await readProjectAccountRows({ credentials, serverId, publication: 'installed' });
    return createProductionDaemonWorkspaceSyncRuntime({
      happyHomeDir: configuration.happyHomeDir,
      activeServerDir: join(directory, 'server'),
      activeServerId: serverId,
      localMachineId: 'host',
      releaseChannel: 'stable',
      credentials,
      isCurrent: async () => true,
      callWorkspaceProjectSource: remoteSourceCalls,
      callWorkspaceSeedExport: seedExportCalls,
      openManagedWorkspaceTarget: async request => {
        openTarget(request);
        return {
          id: 'managed:sandbox',
          holderPath: holderPath!,
          helperPath: helperPath!,
          home,
          platform: { os: 'linux', arch: 'x64', home },
          exec: async () => { throw new Error('No guest shell effects are needed'); },
          putFile: async () => { throw new Error('Sync uses the native transfer sink'); },
          ensureWorkspaceRuntime: ensureRuntime,
          openChannel: (argv, signal) => {
            if (argv[0] === holderPath) {
              const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
              const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
              const stop = () => { child.kill(); };
              signal.addEventListener('abort', stop, { once: true });
              child.once('error', error => channel.destroy(error));
              workers.push(new Promise<void>(resolve => child.once('close', () => {
                signal.removeEventListener('abort', stop);
                channel.destroy();
                resolve();
              })));
              channel.once('close', stop);
              channels.push(channel);
              return channel;
            }
            if (argv[0] === 'sh') {
              const input = new PassThrough();
              const output = new PassThrough();
              const channel = Duplex.from({ readable: output, writable: input });
              channels.push(channel);
              const worker = runWorkspaceEffectWorker([], { input, output, signal, currentDirectory: () => dirname(targetRootPath) })
                .finally(() => { output.end(); });
              workers.push(worker);
              void worker.catch(error => channel.destroy(error));
              return channel;
            }
            const channel = new PassThrough({ autoDestroy: false });
            channels.push(channel);
            signal.addEventListener('abort', () => channel.destroy(), { once: true });
            return channel;
          },
        };
      },
    }, {
      ...boundary.factories,
      resolveRootOwnershipDirectory: () => join(directory, 'locks'),
      launchLocalAgent: async () => {
        const stream = new PassThrough({ autoDestroy: false });
        return { stream, stop: async () => { stream.destroy(); } };
      },
      startManagedSyncChannel: async input => {
        capturedNetworks.push(input.network);
        guestAgents.push(input.configuration.agent);
        return startPrivateProjectSyncChannel({
          ...input,
          configuration: { ...input.configuration, agent: { executablePath: '/fixture-agent' } },
        });
      },
    });
  });

  onTestFinished(async () => {
    await runtime.stop();
    await Promise.all(workers);
    post.mockRestore();
    get.mockRestore();
    withdrawActiveProjectAccountRowsSnapshot();
    await scmRuntime.release();
    await rm(directory, { recursive: true, force: true });
  });

  const buildSessionSpawnContext = (requestId: string, withSessionProjectOpenRows = true): RpcHandlerContext => {
    const spawnInput = SessionSpawnNewInputV2Schema.parse({
      executionTarget: { serverId, machineId: 'host' },
      directory: { kind: 'path', path: sourceRootPath },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sessionPlacement: {
        kind: 'machine',
        target: { serverId, machineId: 'host' },
        projectFilesSource: { target: { serverId, machineId: 'host' }, directory: sourceRootPath },
        projectFiles: { kind: 'copy_once' },
      },
    });
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({
      v: 1, requestId, target: { kind: 'machine', machineId: 'host' }, input: spawnInput,
    });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'admitted-session-spawn-root',
      binding: {
        accountId: 'owner',
        custodianAccountId: 'owner',
        authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain',
        serverIdentityId: serverId,
        machineId: 'host',
        installationId: 'installation',
        actionId: 'session.spawn_new',
        requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        target: envelope.target,
      },
    });
    return {
      signal: new AbortController().signal,
      callerAuthority: 'present_user',
      originalActionEnvelope: envelope,
      callerInputAuthorization: authorization,
      verifyMachineAdmissionCurrent: async () => true,
      machineAdmission: {
        actorAccountId: 'owner',
        custodianAccountId: 'owner',
        machineId: 'host',
        installationId: 'installation',
        role: 'manage',
        encryptionMode: 'plain',
      },
      ...(withSessionProjectOpenRows ? {
        sessionProjectOpenRows: {
          credentials,
          serverId,
          sessionCustody: { serverId, accountId: 'owner', serverHttpBaseUrl: serverUrl, isCurrent: async () => true },
        },
      } : {}),
    };
  };

  const openThroughProjectOpenRaw = (context: RpcHandlerContext) => async (projectRequest: Parameters<typeof openProject>[0]) =>
    openProject(projectRequest, {
      serverId,
      serverHttpBaseUrl: serverUrl,
      machineId: 'host',
      accountId: 'owner',
      readCredentials: async () => credentials,
      workspaceSyncAdapter: runtime.handoffAdapter,
      materializeManagedProjectTarget: runtime.materializeManagedProjectTarget,
    }, context);

  const openThroughProjectOpen = (context: RpcHandlerContext) => async (projectRequest: Parameters<typeof openProject>[0]) => {
    const result = await openThroughProjectOpenRaw(context)(projectRequest);
    if (result.kind !== 'opened') {
      throw Object.assign(new Error(`openProject returned ${result.kind}: ${JSON.stringify(result)}`), {
        code: result.kind === 'refused' ? result.code : 'indeterminate',
        ...(result.kind === 'refused' && result.failureCause ? { failureCause: result.failureCause } : {}),
        ...(result.kind === 'refused' && result.effectAttempted !== undefined ? { effectAttempted: result.effectAttempted } : {}),
      });
    }
    return result;
  };

  return {
    directory, sourceRootPath, targetRootPath, serverId, serverUrl, credentials, binaryPayload, home, holderPath, helperPath,
    runtime, remoteSourceCalls, seedExportCalls, capturedNetworks, guestAgents, openTarget, ensureRuntime,
    countProjectCensusReads: () => post.mock.calls.filter(([url, body]) => url.endsWith('/list')
      && ['workspace-ref', 'relationship-graph'].every(kind => {
        const kinds = readCapturedField(body, 'kinds');
        return Array.isArray(kinds) && kinds.includes(kind);
      })).length,
    buildSessionSpawnContext, openThroughProjectOpen, openThroughProjectOpenRaw, giveBothAccountsTheSource,
  };
}

describe('same-Machine managed Session project files with a locally staged Sync target', () => {
  it('prepares one Sync relationship and reads the Project file from the first Sandbox step', async () => {
    const f = await setupManagedSessionFixture('srv_workflow_sandbox_sync', 'git', undefined, true);
    // The guest already holds the initial checkout. Sync must adopt it and keep the relationship.
    await cp(f.sourceRootPath, f.targetRootPath, { recursive: true });
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const { signal } = lifetime;
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const accountId = 'owner';
    const machineId = 'host';
    const execFile = promisify(execFileCallback);
    const host = {
      serverId: f.serverId, installationId: 'installation', machineId: 'host', custodianAccountId: 'owner',
      signal, activeServerDir: f.directory, readMachineMetadata: () => undefined,
      holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder install'); } },
      resolveManagedProjectFilesSync: () => f.runtime.prepareManagedProjectFilesSync,
      adapter: {
        acquireRunSandbox: async () => 'sandbox',
        openSessionTarget: async ({ lifetime: signal }) => ({
          id: 'sandbox', lifetime: signal, home: f.home, platform: { os: 'linux', arch: 'x64', home: f.home },
          holderPath: f.holderPath!, helperPath: f.helperPath!, socketDirectory: join(f.home, 'run'),
          exec: async (command: string, signal: AbortSignal) => ({
            status: 0, ...await execFile('sh', ['-c', command], { signal }),
          }),
          openChannel: (argv, signal) => {
            const child = spawn(argv[0]!, argv.slice(1), { signal, stdio: ['pipe', 'pipe', 'ignore'] });
            const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
            child.once('error', error => channel.destroy(error));
            return channel;
          },
          putFile: async () => { throw new Error('unexpected sandbox write'); },
          ensureWorkspaceRuntime: async () => { throw new Error('unexpected guest runtime install'); },
        }),
      },
    } satisfies Parameters<typeof openWorkflowRunSandbox>[1];
    const origin = { kind: 'direct' } as const;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'code', id: 'read-project-file', input: [], code: `
        const { readFile } = await import('node:fs/promises');
        if (await readFile('data.bin', 'base64') !== '${f.binaryPayload.toString('base64')}') throw new Error('Wrong Project file');
        return { outcome: 'continue' };
      ` }] }, context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: f.sourceRootPath, checkoutRootPath: f.sourceRootPath },
        sessionPlacement: { kind: 'machine', target: { serverId: f.serverId, machineId },
          configuredSandbox: { kind: 'sandbox', configuredSandboxId: 'sandbox', lifecycle: 'shared-kept',
            presetId: 'preset', provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' } },
          projectFiles: { kind: 'sync', mode: 'keep_synced' },
        } }, origin, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin, acceptedEnvelope });
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const actions = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] } });
    const result = await runWithServerHttpBaseUrl(f.serverUrl, async () => {
      const coordinate = createProductionWorkflowRunCoordinator({ token: f.credentials.token, accountId, machineId, storage,
        resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
        isAcceptedAuthorizationCurrent: async () => true,
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        openRunSandbox: request => openWorkflowRunSandbox({ ...request, requesterAccountId: accountId,
          requesterCredentials: f.credentials }, host),
        execution: { credentials: f.credentials, serverId: f.serverId,
          machineAdmissionTransport: async () => { throw new Error('unexpected Machine input RPC'); },
          resolveExistingSessionConversation: async () => { throw new Error('unexpected Session'); },
          detachedRun: { actionExecutor: createActionExecutor({}),
            buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
          action: { executor: createActionExecutor({ readActionsSettings: () => actions }),
            buildContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
            observeRun: async () => { throw new Error('unexpected child Run'); } },
        },
      });
      return await coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness, acceptedEnvelope, signal });
    });
    expect(result).toMatchObject({ state: 'succeeded' });
    const snapshot = await runWithServerHttpBaseUrl(f.serverUrl, () => readProjectAccountRows({
      credentials: f.credentials, serverId: f.serverId, selection: { kinds: ['workspace-ref', 'relationship-graph'] },
    }));
    expect(snapshot.relationships).toEqual([expect.objectContaining({ mode: 'keep_synced', enabled: true })]);
    const [relationship] = snapshot.relationships;
    const repeated = await runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSync({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: accountId,
      credentials: f.credentials,
      mode: 'keep_synced',
    }));
    expect(repeated).toMatchObject({ relationshipId: relationship!.relationshipId, targetWorkspace: { rootPath: f.targetRootPath } });
  });

  it.each(['empty', 'git'] as const)('enforces the default Git selection for a %s seed', async sourceKind => {
    const f = await setupManagedSessionFixture(`srv_p03_fresh_${sourceKind}`, sourceKind);
    // Model the guest-side tree after the Session transport promotes its local seed.
    await cp(f.sourceRootPath, f.targetRootPath, { recursive: true });
    const result = runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSync({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      mode: 'keep_synced',
    }));
    if (sourceKind === 'empty') {
      await expect(result).rejects.toMatchObject({ code: 'target_bootstrap_required' });
    } else {
      const ready = await result;
      const snapshot = await runWithServerHttpBaseUrl(f.serverUrl, () => readProjectAccountRows({
        credentials: f.credentials,
        serverId: f.serverId,
        selection: { kinds: ['workspace-ref', 'relationship-graph'] },
      }));
      expect(snapshot.relationships).toContainEqual(expect.objectContaining({
        relationshipId: ready.relationshipId,
        mode: 'keep_synced',
        enabled: true,
      }));
      expect(await readFile(join(f.targetRootPath, 'data.bin'))).toEqual(f.binaryPayload);
    }
  });
});

describe('same-Machine managed Session project files through reviewed session.spawn_new projects.open child (PF10)', () => {
  it('copies an empty local source to a fresh managed target when all files are selected', async () => {
    const timing = vi.spyOn(logger, 'infoFile');
    onTestFinished(() => { timing.mockRestore(); });
    const f = await setupManagedSessionFixture('srv_p03_copy_once_empty', 'empty');
    f.ensureRuntime.mockResolvedValue({ binaryPath: '/opt/happier/cli-dev/current/happier' });
    const requestId = 'spawn-copy-once-empty';
    const policy = { ...createDefaultWorkspaceContentPolicyV1(), selection: 'all_files' as const };
    const seeded = await runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      actionContext: { actionRequestId: requestId },
      openProject: f.openThroughProjectOpen(f.buildSessionSpawnContext(requestId)),
    }));

    expect(seeded.targetWorkspace).toMatchObject({ kind: 'managed', rootPath: f.targetRootPath });
    expect(seeded.baseline).toBeNull();
    expect(f.openTarget).toHaveBeenCalledTimes(1);
    expect(f.ensureRuntime).toHaveBeenCalledTimes(1);
    expect(f.guestAgents).toEqual([{ releaseChannel: 'publicdev' }]);
    expect(await readdir(f.targetRootPath)).toEqual([]);
    const names = ['worker_channel_ready', 'guest_scm_registry', 'root_prepare_reply'];
    const phases = timing.mock.calls.flatMap(([label, fields]) => {
      const row = fields as { phase?: string } | undefined;
      return label === '[Session launch] Phase timing' && row?.phase && names.includes(row.phase) ? [row] : [];
    });
    expect(phases).toEqual(['worker_channel_ready', 'root_prepare_reply'].map(phase => ({
      phase, operationId: expect.any(String), managedId: 'sandbox', status: 'completed',
      startedAtMs: expect.any(Number), durationMs: expect.any(Number),
    })));
  });

  it('preserves the native Git-selection refusal for a managed copy-once from a non-Git folder', async () => {
    const f = await setupManagedSessionFixture('srv_p03_copy_once_empty_git', 'empty', {
      onCommand: async command => {
        if (command.t === 'resume') {
          throw new BrokerProtocolError('git_selection_unavailable', 'Native Git worktree selection is unavailable');
        }
      },
    });
    const requestId = 'spawn-copy-once-empty-git';
    const context = f.buildSessionSpawnContext(requestId);
    await expect(runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      actionContext: { actionRequestId: requestId },
      openProject: f.openThroughProjectOpen(context),
    }))).rejects.toMatchObject({
      code: 'git_selection_unavailable',
      // Refused before anything is written at the destination.
      effectAttempted: false,
      failureCause: { phase: 'projects.open', errorCode: 'git_selection_unavailable' },
    });
    await expect(readdir(f.targetRootPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    { label: 'contentOnly policy', contentOnly: true as const },
    { label: 'default Fresh Devcontainer policy', contentOnly: false as const },
  ])('seeds a managed target via copy_once ($label) without routing back through remote callWorkspaceSyncProjectSource', async ({ contentOnly }) => {
    const f = await setupManagedSessionFixture(contentOnly ? 'srv_pf10_copy_once_co' : 'srv_pf10_copy_once_def');
    const basePolicy = createDefaultWorkspaceContentPolicyV1();
    const contentPolicy = contentOnly
      ? { ...basePolicy, contentOnly: true as const, policyDigest: computeWorkspaceSyncPolicyDigest({ ...basePolicy, contentOnly: true as const }) }
      : basePolicy;
    const requestId = `spawn-copy-once-${contentOnly ? 'co' : 'def'}-1`;
    const ctx = f.buildSessionSpawnContext(requestId);
    const before = f.countProjectCensusReads();
    let preChildCensusReads: number | undefined;
    const child = f.openThroughProjectOpen(ctx);
    let childSettled = false;
    const copyLabels: string[] = [];

    const seeded = await runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      contentPolicy,
      actionContext: { actionRequestId: requestId, operationProgress: { update: progress => {
        if (progress.phase === 'project_files_copy' && progress.label) {
          expect(childSettled).toBe(false);
          copyLabels.push(progress.label);
          if (contentOnly) throw new Error('progress observer disconnected');
        }
      } } },
      openProject: request => {
        preChildCensusReads = f.countProjectCensusReads() - before;
        return child(request).finally(() => { childSettled = true; });
      },
    }));

    expect(copyLabels).toContainEqual(expect.stringMatching(/^Copying project files · [\d,]+ bytes$/));
    expect(preChildCensusReads).toBe(1);
    expect(f.remoteSourceCalls).not.toHaveBeenCalled();
    expect(f.seedExportCalls).not.toHaveBeenCalled();
    expect(seeded.targetWorkspace).toMatchObject({ v: 2, kind: 'managed', managedId: 'sandbox', rootPath: f.targetRootPath });
    expect(seeded.baseline?.entries.map(entry => entry.relativePath)).toEqual(expect.arrayContaining(['README.md', 'data.bin']));
    expect(await readFile(join(f.targetRootPath, 'README.md'), 'utf8')).toBe('pf10-source-sentinel\n');
    expect(await readFile(join(f.targetRootPath, 'data.bin'))).toEqual(f.binaryPayload);
    await expect(readFile(join(f.targetRootPath, 'ignored.secret'), 'utf8')).rejects.toThrow();
    expect(f.runtime.handoffAdapter.listPrivateExecutions?.() ?? []).toEqual([]);
    if (seeded.targetWorkspace.kind !== 'managed') throw new Error('Expected the settled Sandbox address');
    const recovered = await f.runtime.readManagedProjectFilesBaseline({
      sessionId: 'retained-copy', targetWorkspace: seeded.targetWorkspace,
      credentials: f.credentials, contentPolicyDigest: seeded.contentPolicyDigest,
    });
    expect(recovered).toEqual(seeded.baseline);
  });

  it('chooses separate Sync destinations through private Account rows for one shared managed guest', async () => {
    const f = await setupManagedSessionFixture('srv_pf10_shared_guest_sync');
    const { otherCredentials, source } = f.giveBothAccountsTheSource('guest');
    const signal = new AbortController().signal;
    const stopBeforeOpening = new Error('Stopped at the Project Action transport');
    const guestUntouched = () => { throw new Error('The placement test must leave the guest untouched'); };
    const target = { id: 'managed:sandbox', home: f.home, holderPath: f.holderPath!, helperPath: f.helperPath!,
      platform: { os: 'linux' as const, arch: 'x64' as const, home: f.home },
      exec: guestUntouched, putFile: guestUntouched, openChannel: guestUntouched };
    const select = async (requesterAccountId: string, credentials: typeof f.credentials, sessionKey: string) => {
      const openProjectTarget = vi.fn<NonNullable<Parameters<typeof f.runtime.prepareManagedProjectFilesSync>[0]['openProject']>>(
        async () => { throw stopBeforeOpening; });
      const projectFiles = { requesterAccountId, activeServerDir: f.directory, projectFilesSourceWorkspace: source,
        selection: { kind: 'sync' as const, mode: 'keep_synced' as const },
        prepareSync: (request: Pick<Parameters<typeof f.runtime.prepareManagedProjectFilesSync>[0],
          'sourceRootPath' | 'targetRootPath' | 'mode'>) => f.runtime.prepareManagedProjectFilesSync({
          ...request, requesterAccountId, credentials, sourceWorkspace: source,
          targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
          accountRowsCustody: { accountId: requesterAccountId, serverId: f.serverId, serverHttpBaseUrl: f.serverUrl,
            isCurrent: async () => true },
          openProject: openProjectTarget,
        }) };
      await expect(runWithServerHttpBaseUrl(f.serverUrl, () => prepareSessionTargetWorkspace({ target, sessionKey,
        workspace: { hostRoot: source.rootPath, targetRoot: '/requested' }, projectFiles }, signal))).rejects.toBe(stopBeforeOpening);
      const request = openProjectTarget.mock.calls[0]?.[0].materialization;
      expect(request).toMatchObject({ kind: 'sync', targetManaged: { managedId: 'sandbox' } });
      if (request?.kind !== 'sync') throw new Error('Expected the managed Sync Project Action');
      return request.targetPath;
    };
    const first = await select('owner', f.credentials, 'first');
    expect(await select('owner', f.credentials, 'repeat')).toBe(first);
    expect(await select('guest', otherCredentials, 'other')).not.toBe(first);
    expect(f.openTarget).not.toHaveBeenCalled();
  });

  it('seeds an empty managed target via create_relationship through the reviewed session.spawn_new projects.open child', async () => {
    const f = await setupManagedSessionFixture('srv_pf10_create_rel');
    const requestId = 'spawn-create-rel-req-1';
    const ctx = f.buildSessionSpawnContext(requestId);
    const contentPolicy = createDefaultWorkspaceContentPolicyV1();

    // Pre-seed the source workspace ref (matching a session_project_files_source attach)
    const initial = await runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: join(f.directory, 'guest', 'probe-seed'),
      targetManaged: { managedId: 'probe', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      contentPolicy: { ...contentPolicy, contentOnly: true, policyDigest: computeWorkspaceSyncPolicyDigest({ ...contentPolicy, contentOnly: true }) },
      actionContext: { actionRequestId: 'probe-seed-req' },
      openProject: f.openThroughProjectOpen(f.buildSessionSpawnContext('probe-seed-req')),
    }));
    expect(initial.targetWorkspace.kind).toBe('managed');

    const snapshot = await runWithServerHttpBaseUrl(f.serverUrl, () => readProjectAccountRows({
      credentials: f.credentials,
      serverId: f.serverId,
      selection: { kinds: ['workspace-ref', 'relationship-graph'] },
    }));
    const sourceRef = snapshot.workspaceRefs.find(ref => !isManagedWorkspaceRefV2(ref) && ref.rootPath === f.sourceRootPath)!;
    expect(sourceRef).toBeDefined();

    const synced = await runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSync({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      sourceWorkspace: { serverId: f.serverId, workspaceId: sourceRef.id, machineId: 'host', rootPath: f.sourceRootPath },
      mode: 'keep_both_in_sync',
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      contentPolicy,
      actionContext: { actionRequestId: requestId },
      openProject: f.openThroughProjectOpen(ctx),
    }));

    expect(f.remoteSourceCalls).not.toHaveBeenCalled();
    expect(f.seedExportCalls).not.toHaveBeenCalled();
    expect(synced.targetWorkspace).toMatchObject({ v: 2, kind: 'managed', managedId: 'sandbox', rootPath: f.targetRootPath });
    expect(await readFile(join(f.targetRootPath, 'README.md'), 'utf8')).toBe('pf10-source-sentinel\n');
    expect(await readFile(join(f.targetRootPath, 'data.bin'))).toEqual(f.binaryPayload);
    const after = await runWithServerHttpBaseUrl(f.serverUrl, () => readProjectAccountRows({
      credentials: f.credentials,
      serverId: f.serverId,
      selection: { kinds: ['workspace-ref', 'relationship-graph'] },
    }));
    expect(after.relationships).toContainEqual(expect.objectContaining({ relationshipId: synced.relationshipId, mode: 'keep_both_in_sync', enabled: true }));
  });

  it('does not publish another requester’s Copy once progress', async () => {
    const f = await setupManagedSessionFixture('srv_pf10_copy_progress_scope');
    const progress: string[] = [];
    await expect(runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'another-person',
      credentials: f.credentials,
      actionContext: { actionRequestId: 'foreign-copy', operationProgress: { update: event => {
        if (event.label) progress.push(event.label);
      } } },
      openProject: f.openThroughProjectOpen(f.buildSessionSpawnContext('foreign-copy')),
    }))).rejects.toMatchObject({ code: 'project_requester_authority_unavailable' });
    expect(progress).toEqual([]);
  });

  it('fails closed to callWorkspaceProjectSource when sessionProjectOpenRows is absent (unverified context)', async () => {
    const f = await setupManagedSessionFixture('srv_pf10_fail_closed');
    const requestId = 'spawn-unverified-req-1';
    const ctxWithoutSessionRows = f.buildSessionSpawnContext(requestId, false);

    await expect(runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      actionContext: { actionRequestId: requestId },
      openProject: f.openThroughProjectOpen(ctxWithoutSessionRows),
    }))).rejects.toMatchObject({ code: 'peer_unavailable' });
    expect(f.remoteSourceCalls).toHaveBeenCalledTimes(1);
  });

  it('settles a lost native copy receipt with its phase and preserves the published target', async () => {
    const f = await setupManagedSessionFixture('srv_pf10_post_effect', 'git', {
      onCommand: async command => {
        if (command.t === 'flush') throw new BrokerProtocolError('indeterminate', 'Native flush receipt was lost');
      },
    });
    const requestId = 'spawn-post-effect-req-1';
    const ctx = f.buildSessionSpawnContext(requestId);
    await expect(runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      actionContext: { actionRequestId: requestId },
      openProject: async req => {
        try {
          return await f.openThroughProjectOpen(ctx)(req);
        } finally {
          // Retire the injected native operation while its test transport is open.
          await f.runtime.handoffAdapter.abort({ operationId: requestId });
        }
      },
    }))).rejects.toMatchObject({
      code: 'workspace_copy_finalize_unconfirmed',
      effectAttempted: true,
      failureCause: { phase: 'workspace_sync.copy_once.finalize', errorCode: 'workspace_copy_finalize_unconfirmed' },
    });
    const after = await runWithServerHttpBaseUrl(f.serverUrl, () => readProjectAccountRows({
      credentials: f.credentials,
      serverId: f.serverId,
      selection: { kinds: ['workspace-ref'] },
    }));
    expect(after.workspaceRefs.some(ref => isManagedWorkspaceRefV2(ref) && ref.rootPath === f.targetRootPath)).toBe(true);
  });

  it('enforces per-execution binding and cancellation on local managed prepareSourceSeed', async () => {
    const f = await setupManagedSessionFixture('srv_pf10_seed_binding');
    const requestId = 'spawn-seed-binding-req-1';
    const ctx = f.buildSessionSpawnContext(requestId);
    const contentPolicy = createDefaultWorkspaceContentPolicyV1();

    await runWithServerHttpBaseUrl(f.serverUrl, () => f.runtime.prepareManagedProjectFilesSeed({
      sourceRootPath: f.sourceRootPath,
      targetRootPath: f.targetRootPath,
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      requesterAccountId: 'owner',
      credentials: f.credentials,
      contentPolicy,
      actionContext: { actionRequestId: requestId },
      openProject: f.openThroughProjectOpen(ctx),
    }));

    expect(f.capturedNetworks.length).toBeGreaterThanOrEqual(1);
    const network = f.capturedNetworks[0]!;
    const snapshot = await runWithServerHttpBaseUrl(f.serverUrl, () => readProjectAccountRows({
      credentials: f.credentials,
      serverId: f.serverId,
      selection: { kinds: ['workspace-ref'] },
    }));
    const sourceRef = snapshot.workspaceRefs.find(ref => !isManagedWorkspaceRefV2(ref) && ref.rootPath === f.sourceRootPath)!;

    await expect(network.prepareSourceSeed({
      operationId: requestId,
      seedRequestKey: 'a'.repeat(64),
      sourceMachineId: 'host',
      sourceWorkspaceRefId: 'mismatched-source-ref',
      contentPolicy,
    })).rejects.toMatchObject({ code: 'target_unavailable' });

    await expect(network.prepareSourceSeed({
      operationId: 'mismatched-operation-id',
      seedRequestKey: 'a'.repeat(64),
      sourceMachineId: 'host',
      sourceWorkspaceRefId: sourceRef.id,
      contentPolicy,
    })).rejects.toMatchObject({ code: 'target_unavailable' });

    const aborted = new AbortController();
    aborted.abort(new DOMException('cancelled', 'AbortError'));
    await expect(network.prepareSourceSeed({
      operationId: requestId,
      seedRequestKey: 'a'.repeat(64),
      sourceMachineId: 'host',
      sourceWorkspaceRefId: sourceRef.id,
      contentPolicy,
      signal: aborted.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
