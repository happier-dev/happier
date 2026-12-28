import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { ensureManagedGuestSessionHolder } from '@happier-dev/cli-common/machines/managed';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol';
import { SESSION_WORKSPACE_RETURN_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionWorkspaceReturnActionIdsV1';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { OpenProjectResultV1Schema, type OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { createDefaultWorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { ManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { startPrivateProjectSyncChannel } from '@/workspaces/activation/privateProjectCheckoutProcess';
import { runWorkspaceEffectWorker } from '@/workspaces/activation/workspaceEffectWorker';
import { logger } from '@/ui/logger';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createPlainProjectAccountRefRow, createProjectAccountRowsHttpBoundary, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { readProjectAccountRows, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { registerManagedWorkspaceTarget } from '@/daemon/sessions/sessionTargetWorkspaces';
import { openProject } from '@/workspaces/activation/openProject';
import { createStartedProductionDaemonWorkspaceSyncRuntime as createProductionDaemonWorkspaceSyncRuntime } from './createProductionDaemonWorkspaceSyncRuntime.testkit';
import { acquireWorkspaceSyncTestScmRuntime, createWorkspaceSyncNativeProcessTestBoundary, warmWorkspaceSyncTestScmWorker } from './createProductionDaemonWorkspaceSyncRuntime.testkit';

await warmWorkspaceSyncTestScmWorker();

it('reports the guest command failure before accepting a managed folder', async () => {
  const serverId = 'srv_managed_holder_refusal';
  const serverUrl = 'https://managed-holder-refusal.invalid';
  await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl });
  const diagnose = vi.spyOn(logger, 'warnLocalFile');
  const writes = vi.spyOn(axios, 'post');
  onTestFinished(() => { diagnose.mockRestore(); writes.mockRestore(); });
  const token = `header.${Buffer.from('{"sub":"owner"}').toString('base64url')}.signature`;
  const controller = { machineId: 'host', installationId: 'installation' };
  const artifact = { bytes: new Uint8Array(), sha256: 'unused' };
  const result = await openProject({ serverId, machineId: controller.machineId,
    source: { kind: 'folder', path: '/home/happier/project' },
    materialization: { kind: 'attach', targetManaged: { managedId: 'lima-guest', controller } },
  }, { serverId, serverHttpBaseUrl: serverUrl, machineId: controller.machineId, accountId: 'owner',
    readCredentials: async () => ({ token, encryption: null }),
    openManagedProjectWorkspace: async ({ lifetime }) => {
      await ensureManagedGuestSessionHolder({ version: 'test', platform: { os: 'linux', arch: 'x64', home: '/home/happier-bootstrap' },
        signal: lifetime, io: {
          exec: async () => ({ status: 1, stdout: '', stderr: 'Authorization: Bearer fixture-private-token\nmkdir: Permission denied' }),
          putFile: async () => { throw new Error('A refused placement cannot upload'); },
        }, resolveArtifacts: async () => ({ holder: artifact, helper: artifact }) });
      throw new Error('The fixture must refuse placement');
    },
  }, { signal: new AbortController().signal, callerAuthority: 'present_user',
    machineAdmission: { ...controller, actorAccountId: 'owner', custodianAccountId: 'owner', role: 'manage', encryptionMode: 'plain' },
    verifyMachineAdmissionCurrent: async () => true,
  });
  const nativeCause = { localCause: 'native_command_failed', exitCode: 1, stderr: expect.stringContaining('mkdir: Permission denied') };
  expect(OpenProjectResultV1Schema.parse(result)).toMatchObject({
    kind: 'refused', code: 'remote_command_failed', effectAttempted: false, nativeCause,
  });
  expect(diagnose).toHaveBeenCalledWith('[Project Open] Refused', expect.objectContaining({
    nativeCause: expect.objectContaining(nativeCause),
  }));
  expect(JSON.stringify([result, diagnose.mock.calls])).not.toContain('fixture-private-token');
  expect(writes).not.toHaveBeenCalled();
});

it('routes admitted native Project Open through retained requester custody before host checkout preparation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'managed-project-open-'));
  const serverId = 'srv_native_project_entry';
  await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: 'https://native-open.invalid' });
  const native = createWorkspaceSyncNativeProcessTestBoundary();
  const rows: unknown[] = [];
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 0 } });
  const post = vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
  const token = [Buffer.from('{}').toString('base64url'), Buffer.from('{"sub":"owner"}').toString('base64url'), 'signature'].join('.');
  const credentials = { token, encryption: null };
  const runtime = await createProductionDaemonWorkspaceSyncRuntime({ happyHomeDir: directory,
    activeServerDir: join(directory, 'server'), activeServerId: serverId, localMachineId: 'host',
    releaseChannel: 'publicdev', credentials,
    callWorkspaceProjectSource: async () => { throw new Error('An unretained root must not reach the SOURCE transport'); },
  }, { ...native.factories, getProjectSnapshot: () => null, subscribeProjectSnapshot: () => () => {},
    resolveRootOwnershipDirectory: () => join(directory, 'locks') });
  onTestFinished(async () => { await runtime.stop(); get.mockRestore(); post.mockRestore();
    withdrawActiveProjectAccountRowsSnapshot(); await rm(directory, { recursive: true, force: true }); });
  const request: OpenProjectInputV1 = { serverId, machineId: 'host', source: { kind: 'workspace', workspaceId: 'source',
    checkout: { serverId, workspaceId: 'source', machineId: 'host', rootPath: '/selected/source' } },
    materialization: { kind: 'sync', targetPath: '/guest/retained',
      targetManaged: { managedId: 'sandbox', controller: { machineId: 'host', installationId: 'installation' } },
      workspaceAction: { kind: 'relationship', relationshipId: 'relationship', flushBeforeCommit: true } } };
  const context = { signal: new AbortController().signal, callerAuthority: 'present_user',
    machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'host',
      installationId: 'installation', role: 'use', encryptionMode: 'plain' },
    verifyMachineAdmissionCurrent: async () => true } satisfies import('@/api/rpc/types').RpcHandlerContext;
  const projectRuntime = { serverId, serverHttpBaseUrl: 'https://native-open.invalid', machineId: 'host', accountId: 'owner',
    readCredentials: async () => credentials, workspaceSyncAdapter: runtime.handoffAdapter,
    materializeManagedProjectTarget: runtime.materializeManagedProjectTarget };
  await expect(openProject(request, projectRuntime, context)).resolves.toMatchObject({ kind: 'refused', code: 'project_requester_authority_unavailable' });
  await expect(openProject(request, { ...projectRuntime, materializeManagedProjectTarget: undefined }, context))
    .resolves.toMatchObject({ kind: 'refused', code: 'workspace_sync_unavailable' });
  await expect(openProject(request, projectRuntime, { ...context, verifyMachineAdmissionCurrent: async () => false }))
    .resolves.toMatchObject({ kind: 'refused', code: 'machine_access_denied' });
  expect(rows).toEqual([]);
});

it.each(['workspace', 'admitted Source', 'plain folder with external hosting'] as const)('copies a managed %s into a controller workspace through the native source', async entry => {
  const plainFolder = entry === 'plain folder with external hosting';
  if (plainFolder) {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, coldStart: true,
      plugins: [{ manifest: createPluginManifestV2Fixture({ id: 'acme.controller-forge', contributes: {
        scmHostingProviders: [{ id: 'forge', kind: 'github', title: 'Controller forge', capabilities: ['detect'] }],
      } }), files: { 'daemon.mjs': 'export function activate(api) { api.scm.registerHostingProvider("forge", { adapter: { routing: { detect: async () => null } } }); }' } }],
      resolveContributes: happyHomeDir => resolveMergedContributionRegistry({ happyHomeDir }),
    });
    onTestFinished(() => fixture.dispose());
  } else {
    const scmRuntime = await acquireWorkspaceSyncTestScmRuntime();
    onTestFinished(async () => { await scmRuntime.release(); });
  }
  const diagnose = vi.spyOn(logger, 'warnLocalFile');
  onTestFinished(() => { diagnose.mockRestore(); });
  const directory = await mkdtemp(join(tmpdir(), 'managed-project-copy-'));
  const serverId = 'srv_native_project_copy';
  const serverHttpBaseUrl = 'https://native-copy.invalid';
  const sourcePath = join(directory, 'guest', 'source');
  const targetPath = join(directory, 'controller', 'copy');
  const home = join(directory, 'guest', 'home');
  await Promise.all([mkdir(sourcePath, { recursive: true }), mkdir(home, { recursive: true }), mkdir(dirname(targetPath))]);
  const bytes = Buffer.from([0, 255, 17, 0, 10]);
  await writeFile(join(sourcePath, 'guest-only.bin'), bytes);
  let sourceHead: string | undefined;
  if (!plainFolder) {
    await writeFile(join(sourcePath, '.gitignore'), 'ignored.env\n');
    runScmExecutable(sourcePath, 'git', ['init', '-q']);
    runScmExecutable(sourcePath, 'git', ['add', '.']);
    runScmExecutable(sourcePath, 'git', ['-c', 'user.name=Happier Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Guest source']);
    sourceHead = runScmExecutable(sourcePath, 'git', ['rev-parse', 'HEAD']).trim();
    await writeFile(join(sourcePath, 'ignored.env'), 'guest secret excluded from Copy');
  }
  await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: serverHttpBaseUrl });
  const controller = { machineId: 'host', installationId: 'installation' };
  const source: ManagedWorkspaceRefV2 = { v: 2, kind: 'managed', id: 'source', managedId: 'sandbox',
    serverId, rootPath: sourcePath, controller, createdAtMs: 1 };
  const key = { kind: 'workspace-ref', serverId, id: source.id };
  const rows = [{ key, revision: 0, content: { t: 'plain', v: { key, value: source } } }];
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'owner' } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (url.endsWith('/v1/machines/host')) return { status: 200, data: { machine: {
      id: 'host', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', homeDir: dirname(targetPath),
        username: 'owner', happyCliVersion: 'test', happyHomeDir: directory }),
      metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
      installationId: controller.installationId, revokedAt: null, replacedByMachineId: null,
      access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    } } };
    return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
  const token = [Buffer.from('{}').toString('base64url'), Buffer.from('{"sub":"owner"}').toString('base64url'), 'signature'].join('.');
  const credentials = { token, encryption: null };
  const native = createWorkspaceSyncNativeProcessTestBoundary();
  let guestInstallRefused = entry === 'workspace';
  const guestLifetimes: AbortSignal[] = [];
  const workers: Promise<void>[] = [];
  if (entry === 'admitted Source') {
    // Startup subscribes to this Home before requester admission shares its connection.
    const socket = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => socket.close());
  }
  const runtime = await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    await readProjectAccountRows({ credentials, serverId, publication: 'installed' });
    return await createProductionDaemonWorkspaceSyncRuntime({ happyHomeDir: directory,
      activeServerDir: join(directory, 'server'), activeServerId: serverId, localMachineId: 'host',
      releaseChannel: 'publicdev', credentials,
      openManagedWorkspaceTarget: async request => {
        expect(request.workspace).toEqual(source);
        expect(request.requesterAccountId).toBe('owner');
        guestLifetimes.push(request.lifetime);
        return { id: 'managed:sandbox', home, platform: { os: 'linux', arch: 'x64', home },
          exec: async () => { throw new Error('The guest workspace worker owns source reads'); },
          putFile: async () => { throw new Error('Preparing the source does not replace its files'); },
          ensureWorkspaceRuntime: async () => {
            if (guestInstallRefused) throw Object.assign(new Error('No Happier for this computer'), { code: 'guest_payload_missing' });
            return { binaryPath: '/guest/happier' };
          },
          openChannel: (argv, signal) => {
            if (argv[0] === 'sh') {
              let retireControllerEntry: Promise<void> | undefined;
              if (plainFolder) {
                // The controller's admitted install is absent from the guest filesystem.
                // Remove only this fixture's entry after controller activation/projection.
                const lease = pluginReloadController.tryAcquireRuntimeRegistry();
                if (!lease) throw new Error('Controller runtime is unavailable');
                const external = lease.registry.readAdmittedBackgroundServicePlugins?.(['acme.controller-forge'])[0];
                if (!external) throw new Error('External hosting selection was not admitted');
                retireControllerEntry = rm(external.processEntry.entryPath).finally(() => lease.release());
              }
              expect(argv.slice(-2)).toEqual([dirname(sourcePath), '/guest/happier']);
              const input = new PassThrough();
              const output = new PassThrough();
              const channel = Duplex.from({ readable: output, writable: input });
              channel.once('close', () => { input.destroy(); output.destroy(); });
              const worker = Promise.resolve(retireControllerEntry).then(() => runWorkspaceEffectWorker([], { input, output, signal, currentDirectory: () => dirname(sourcePath) }))
                .finally(() => { output.end(); });
              workers.push(worker);
              void worker.catch(error => channel.destroy(error));
              return channel;
            }
            expect(argv).toEqual(['/fixture-agent', 'synchronizer', '--external', '--root', sourcePath]);
            const channel = new PassThrough({ autoDestroy: false });
            signal.addEventListener('abort', () => channel.destroy(), { once: true });
            return channel;
          },
        };
      },
    }, { ...native.factories, resolveRootOwnershipDirectory: () => join(directory, 'locks'),
      launchLocalAgent: async () => {
        const stream = new PassThrough({ autoDestroy: false });
        return { stream, stop: async () => { stream.destroy(); } };
      },
      startManagedSyncChannel: async input => await startPrivateProjectSyncChannel({ ...input,
        configuration: { ...input.configuration, agent: { executablePath: '/fixture-agent' } } }),
    });
  });
  onTestFinished(async () => { await runtime.stop(); await Promise.all(workers); get.mockRestore(); post.mockRestore();
    withdrawActiveProjectAccountRowsSnapshot(); await rm(directory, { recursive: true, force: true }); });
  const contentPolicy = createDefaultWorkspaceContentPolicyV1();
  const checkout = { v: 2, kind: 'managed', serverId, workspaceId: source.id, managedId: source.managedId,
    rootPath: sourcePath, controller } as const;
  const projectSource = { id: 'forge-project', revision: 1, name: 'Repository', owner: { kind: 'account', accountId: 'owner' }, createdByAccountId: 'owner', audience: [],
    repository: { provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://forge.invalid' },
      repository: { nameWithOwner: 'group/repo' }, protocol: 'https' } } satisfies ProjectSourceV1;
  const request: OpenProjectInputV1 = { serverId, machineId: controller.machineId,
    source: entry !== 'admitted Source' ? { kind: 'workspace', workspaceId: source.id, checkout }
      : { kind: 'source', id: projectSource.id, revision: projectSource.revision, selector: projectSource.repository, checkout },
    materialization: { kind: 'sync', targetPath, workspaceAction: { kind: 'copy_once',
      contentPolicy } } };
  const context = { signal: new AbortController().signal, callerAuthority: 'present_user',
    machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', ...controller, role: 'manage', encryptionMode: 'plain' },
    verifyMachineAdmissionCurrent: async () => true } satisfies import('@/api/rpc/types').RpcHandlerContext;
  const projectRuntime = { serverId, serverHttpBaseUrl, machineId: controller.machineId, accountId: 'owner',
    readCredentials: async () => credentials, workspaceSyncAdapter: runtime.handoffAdapter };
  let ingress: import('@/api/rpc/types').RpcHandlerContext = context;
  if (entry === 'admitted Source') {
    const sourceRead = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, source: projectSource, canManage: true } });
    onTestFinished(() => sourceRead.mockRestore());
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'managed-project-copy',
      target: { kind: 'machine', machineId: controller.machineId }, input: request });
    if (envelope.v !== 1 || !envelope.requestId) throw new Error('Expected the exact Project request identity');
    const authority = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-project-open',
      binding: { accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: serverId,
        accountEncryptionMode: 'plain', actionId: 'projects.open', ...controller, custodianAccountId: 'owner',
        requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        target: envelope.target, workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(envelope.requestId),
          sourceWorkspaceRefId: source.id, source: context.machineAdmission } } });
    const admitted = await admitRequesterAccountActionContext({ authorization: authority, credentials,
      serverId, serverIdentityId: serverId, serverHttpBaseUrl, isCurrent: async () => true });
    if (!admitted) throw new Error('Open must have an admitted Account port');
    onTestFinished(() => admitted.dispose());
    const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted.authorization,
      serverId, serverIdentityId: serverId, serverHttpBaseUrl, target: authority.binding.target,
      installationId: controller.installationId, privateKey: tweetnacl.sign.keyPair().secretKey, rootAdmitted: true });
    if (!authorization) throw new Error('Open must have an admitted HTTP port');
    ingress = { ...context, callerInputAuthorization: authorization, originalActionEnvelope: envelope };
  }
  if (guestInstallRefused) {
    // Nothing was copied yet: the person reads the reason and can try again.
    await expect(openProject(request, projectRuntime, ingress)).resolves.toMatchObject({ kind: 'refused', code: 'guest_payload_missing' });
    guestInstallRefused = false;
    guestLifetimes.length = 0;
  }
  const opened = await openProject(request, projectRuntime, ingress);
  expect(opened, JSON.stringify({ opened, diagnostics: diagnose.mock.calls })).toMatchObject({ kind: 'opened', directory: targetPath });
  expect(await readFile(join(targetPath, 'guest-only.bin'))).toEqual(bytes);
  if (sourceHead) expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD']).trim()).toBe(sourceHead);
  await expect(readFile(join(targetPath, 'ignored.env'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(sourcePath, 'guest-only.bin'))).toEqual(bytes);
  expect(guestLifetimes).toHaveLength(1);
  expect(guestLifetimes[0]?.aborted).toBe(true);
  expect(native.commands.some(command => command.t === 'terminate')).toBe(true);
});

it('requires the current Apply requester’s exact workspace row and retained holder', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'managed-return-custody-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const serverId = 'srv_return_custody';
  const serverHttpBaseUrl = 'https://return-custody.invalid';
  await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: serverHttpBaseUrl });
  const socket = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => socket.close());
  const credentialsFor = (sub: string) => ({
    token: [Buffer.from('{}').toString('base64url'), Buffer.from(JSON.stringify({ sub })).toString('base64url'), 'signature'].join('.'),
    encryption: null,
  });
  const installed = credentialsFor('owner');
  const member = credentialsFor('member');
  const controller = { machineId: 'host', installationId: 'installation' };
  const ref: ManagedWorkspaceRefV2 = { v: 2, kind: 'managed', id: 'original', managedId: 'attachment',
    serverId, rootPath: '/guest/original', controller, createdAtMs: 1 };
  const workspace = workspaceAddressFromRefV2(ref);
  const row = createPlainProjectAccountRefRow(ref);
  let memberRows: readonly unknown[] = [];
  const rowReaders: unknown[] = [];
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'member' } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const bearer = config?.headers?.Authorization;
    rowReaders.push(bearer);
    return projectAccountRowsReadHttpResponse(bearer === `Bearer ${installed.token}` ? [row] : memberRows, url, body);
  });
  onTestFinished(() => { get.mockRestore(); post.mockRestore(); });
  const native = createWorkspaceSyncNativeProcessTestBoundary();
  const runtime = await createProductionDaemonWorkspaceSyncRuntime({ happyHomeDir: directory,
    activeServerDir: join(directory, 'server'), activeServerId: serverId, localMachineId: controller.machineId,
    releaseChannel: 'publicdev', credentials: installed,
  }, { ...native.factories, getProjectSnapshot: () => null, subscribeProjectSnapshot: () => () => {},
    resolveRootOwnershipDirectory: () => join(directory, 'locks') });
  onTestFinished(() => runtime.stop());
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'review-apply',
    target: { kind: 'machine', machineId: controller.machineId },
    input: { sessionId: 'copied', machineId: controller.machineId, returnId: 'review', paths: ['tracked.txt'] } });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-return-apply',
    binding: { accountId: 'member', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: serverId, accountEncryptionMode: 'plain', actionId: SESSION_WORKSPACE_RETURN_APPLY_ACTION_ID_V1,
      ...controller, custodianAccountId: 'owner', requestId: envelope.requestId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target } });
  const admitted = await admitRequesterAccountActionContext({ authorization, credentials: member,
    serverId, serverIdentityId: serverId, serverHttpBaseUrl, isCurrent: async () => true });
  if (!admitted) throw new Error('Apply must have an admitted Account port');
  onTestFinished(() => admitted.dispose());
  const context = { signal: new AbortController().signal, callerAuthority: 'present_user',
    callerInputAuthorization: admitted.authorization, originalActionEnvelope: envelope,
    machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', ...controller, role: 'use', encryptionMode: 'plain' },
  } satisfies import('@/api/rpc/types').RpcHandlerContext;
  const apply = runtime.workspaceSync.withManagedReturnTarget;
  if (!apply || workspace.kind !== 'managed') throw new Error('Managed Return Apply must be installed');
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  const register = (requesterAccountId: string, signal = lifetime.signal) => registerManagedWorkspaceTarget({
    workspace, requesterAccountId, target: { lifetime: signal, holderPath: 'holder', helperPath: 'helper',
      openChannel: () => { throw new Error('No guest channel is needed when the reviewed selection is empty'); } },
  });
  register('owner');
  const use = vi.fn(async () => {});
  await expect(apply(context, workspace, use)).rejects.toMatchObject({ code: 'workspace_target_unavailable' });
  memberRows = [createPlainProjectAccountRefRow({ ...ref, controller: { ...controller, installationId: 'replaced-installation' } })];
  register('member');
  await expect(apply(context, workspace, use)).rejects.toMatchObject({ code: 'workspace_target_unavailable' });
  expect(use).not.toHaveBeenCalled();
  memberRows = [row];
  lifetime.abort();
  await expect(apply(context, workspace, use)).rejects.toMatchObject({ code: 'workspace_target_unavailable' });
  expect(use).not.toHaveBeenCalled();
  const replacement = new AbortController();
  onTestFinished(() => replacement.abort());
  register('member', replacement.signal);
  await expect(apply(context, workspace, use)).resolves.toBeUndefined();
  expect(use).toHaveBeenCalledOnce();
  expect(rowReaders).toEqual(Array(4).fill(`Bearer ${member.token}`));
});
