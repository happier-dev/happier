import axios from 'axios';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerMachineWorkspaceSyncRpcHandlers, resolvePrivateWorkspaceSyncTargetExecution } from '@/api/machine/rpcHandlers.workspaceSync';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { configuration } from '@/configuration';
import type { HostAgentIsolationLaunchSnapshot } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createStartedProductionDaemonWorkspaceSyncRuntime, createWorkspaceSyncNativeProcessTestBoundary,
} from '@/daemon/startup/createProductionDaemonWorkspaceSyncRuntime.testkit';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveCurrentCliHomeTarget } from '@/server/homeTarget';
import { logger } from '@/ui/logger';
import type { ProjectOpenRuntime } from '@/workspaces/activation/openProject';
import { workspaceCheckoutNativeBoundary as boundary } from '@/workspaces/activation/workspaceCheckoutNative.testkit';
import { runWorkspaceEffectWorker } from '@/workspaces/activation/workspaceEffectWorker';
import { readProjectAccountRows, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import type { WorkspaceSyncMachineTunnelOpen, WorkspaceSyncMachineTunnelOpenInput } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { registerProjectOpenRpcHandlers } from './registerProjectOpenRpcHandlers';

const RESERVED = 'c'.repeat(64);
const membersRoot = vi.hoisted(() => `/tmp/happier-agent-copy-members-${process.pid}`);
const engine = vi.hoisted(() => ({ source: '', ran: [] as { root: string; as: string; ended: boolean }[] }));
/** The network between this Account's computers. */
const network = vi.hoisted(() => ({ call: undefined as undefined | ((input: { machineId: string; method: string; request: unknown; requestId?: string }) => Promise<unknown>) }));

// Operating-system and network boundaries only: other users, their folders, `sudo`, the copy engine's program and
// the connection between two computers are represented; both computers' owners and the member's worker are real.
vi.mock('node:fs/promises', async original => {
  const { workspaceCheckoutFilesystemBoundary, workspaceCheckoutNativeBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
  const { readRequesterWorkspaceSyncAccountFile } = await import('@/daemon/startup/requesterWorkspaceSyncFilesystem.testkit');
  const filesystem = workspaceCheckoutFilesystemBoundary(await original<typeof import('node:fs/promises')>());
  const { accountLookups } = workspaceCheckoutNativeBoundary;
  return { ...filesystem, readFile: (path: unknown, ...args: unknown[]) =>
    (path === '/etc/nsswitch.conf' && args[0] === 'utf8' && accountLookups.size > 0
      ? Promise.resolve('passwd: files\ngroup: files\n') : readRequesterWorkspaceSyncAccountFile(accountLookups, path, args[0]))
    ?? Reflect.apply(filesystem.readFile, filesystem, [path, ...args]) };
});
vi.mock('@happier-dev/protocol/machines/agentIsolationV1', async original => ({
  ...await original<typeof import('@happier-dev/protocol/machines/agentIsolationV1')>(),
  MACHINE_MEMBER_HOMES_ROOT_V1: `${membersRoot}/homes`, MACHINE_MEMBER_WORKSPACES_ROOT_V1: `${membersRoot}/workspaces`,
}));
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  const { workspaceCheckoutNativeBoundary, spawnWorkspaceCheckoutNativeBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
  const lookedUp = (...args: unknown[]) => {
    const lookup = args[0] === 'getent' && Array.isArray(args[1])
      ? workspaceCheckoutNativeBoundary.accountLookups.get(JSON.stringify(args[1])) : undefined;
    return Reflect.apply(actual.execFile, actual, lookup === undefined ? args : ['/usr/bin/printf', ['%s', lookup], ...args.slice(2)]);
  };
  Object.defineProperties(lookedUp, Object.getOwnPropertyDescriptors(actual.execFile));
  return { ...actual, execFile: lookedUp,
    spawn: (command: string, args: readonly string[], options: import('node:child_process').SpawnOptions) => {
      if (command === '/fixture-engine/agent' || args.includes('/fixture-engine/agent')) {
        const root = args.at(-1)!;
        const run = { root, as: workspaceCheckoutNativeBoundary.identity.getStore() ?? 'daemon', ended: false };
        engine.ran.push(run);
        const program = root === engine.source ? actual.spawn('/bin/cat', [], options)
          : actual.spawn('/bin/sh', ['-c', 'cp -a -- "$1"/. "$2"/ && exec /bin/cat', 'copy-engine', engine.source, root], options);
        program.once('exit', () => { run.ended = true; });
        return program;
      }
      if (command !== 'sudo' || !workspaceCheckoutNativeBoundary.launch) return actual.spawn(command, args, options);
      return spawnWorkspaceCheckoutNativeBoundary(actual.spawn, options);
    } };
});
vi.mock('@happier-dev/cli-common/process', async original => {
  const actual = await original<typeof import('@happier-dev/cli-common/process')>();
  return { ...actual, execFileWithDeadline: async (...input: Parameters<typeof actual.execFileWithDeadline>) => {
    if (!input[2]?.inputBytes || input[1]?.at(-1) !== 'agent-launch') return actual.execFileWithDeadline(...input);
    const { runWorkspaceCheckoutCwdBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
    return await runWorkspaceCheckoutCwdBoundary(input[2].inputBytes, input[2].signal) ?? { stdout: '', stderr: '' };
  } };
});
vi.mock('@/session/transport/rpc/machineRpc', async original => ({
  ...await original<typeof import('@/session/transport/rpc/machineRpc')>(),
  callExactMachineRpc: async (input: { machineId: string; method: string; request: unknown; requestId?: string }) => {
    if (!network.call) throw new Error('No other computer is reachable');
    return network.call(input);
  },
}));
await import('@/api/api');

const fields = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const contentPolicy = { ...fields, policyDigest: computeWorkspaceSyncPolicyDigest(fields) };

/** The person's own files, copied from their other computer when a Session starts on one with separate users. */
async function copy(input: Readonly<{ requester?: 'guest'; action: 'copy_once' | 'create_relationship'; isolation?: HostAgentIsolationLaunchSnapshot }>) {
  const root = await mkdtemp(join(tmpdir(), 'happier-open-agent-copy-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const sourceRoot = join(root, 'laptop', 'project');
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(join(sourceRoot, 'payload.txt'), 'from my laptop');
  engine.source = sourceRoot;
  const policy: HostAgentIsolationLaunchSnapshot = input.isolation ?? { enabled: true, memberProvisioning: 'linuxUsersV1',
    status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, workspaceRoots: [] };
  const installed = await createInstalledFilesystemMachineFixture({ accountId: 'owner', agentIsolation: {
    managedHappierBinaryPath: '/opt/happier/cli/current/happier', read: () => policy,
    readMember: async ({ requesterIdentity }) => ({
      identity: { ...deriveAgentIsolationMemberIdentity(requesterIdentity), agentUid: 2401, agentGid: 2401 },
      daemonObservation: { daemonIdentity: 'nonRoot', daemonUid: 1001, daemonUsername: 'happier', daemonPrimaryGroup: 'happier' },
    }) } });
  const homeId = installed.homeServerIdentityId;
  const installationId = installed.installation.installationId;
  const person = input.requester ?? 'owner';
  const credentials = { token: person === 'owner' ? installed.bootstrap.credentials.token
    : `header.${Buffer.from(JSON.stringify({ sub: person })).toString('base64url')}.signature`, encryption: null };
  const custodianOf = (machineId: string) => machineId === 'machine' ? 'owner' : person;
  boundary.accountLookups.set(JSON.stringify(['--service=files', 'group', 'happier']), 'happier:x:1001:\n');
  const member = deriveAgentIsolationMemberIdentity({ homeServerIdentityId: homeId,
    requester: { serverId: homeId, accountId: person, machineId: 'machine', installationId } });
  boundary.accountLookups.set(JSON.stringify(['--service=files', 'passwd', member.username]),
    `${member.username}:x:2401:2401:${member.ownershipMarker}:${member.home}:/usr/sbin/nologin\n`);
  boundary.accountLookups.set(JSON.stringify(['--service=files', 'group', member.primaryGroup]), `${member.primaryGroup}:x:2401:\n`);
  for (const folder of [member.workspaceRoot, member.home]) await mkdir(folder, { recursive: true });
  onTestFinished(() => rm(membersRoot, { recursive: true, force: true }));
  boundary.mounts.push({ path: member.workspaceRoot, backing: member.workspaceRoot, uid: 2401, gid: 1001, mode: 0o42770 },
    { path: member.home, backing: member.home, uid: 2401, gid: 2401, mode: 0o40700 });
  const target = policy.enabled ? join(member.workspaceRoot, RESERVED) : join(root, 'daemon', RESERVED);
  boundary.privateRoots = policy.enabled ? [target] : [];
  // A Session start names the folder this computer's program reserved. A guest's already names their user's.
  const reserved = person === 'owner' && policy.enabled ? join(configuration.activeServerDir, 'session-directories', RESERVED) : target;
  boundary.launch = async (stdin, output) => {
    expect((await readAgentLaunchFrame(stdin)).nativeIdentity?.agentUid).toBe(2401);
    await runWorkspaceEffectWorker([], { input: stdin, output, signal: new AbortController().signal,
      currentDirectory: () => member.workspaceRoot });
  };

  const key = { kind: 'workspace-ref' as const, serverId: homeId, id: 'laptop-project' };
  const rows: ProjectAccountRowV1[] = [{ key, revision: 0, content: { t: 'plain', v: { key, value: {
    id: key.id, serverId: homeId, machineId: 'laptop', rootPath: sourceRoot, createdAtMs: 1 } } } }];
  const rowsHttp = createProjectAccountRowsHttpBoundary(rows);
  const admissionHttp = vi.mocked(axios.post).getMockImplementation();
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) =>
    url.endsWith('/v1/machines/machine/admission/verify') && admissionHttp ? admissionHttp(url, body, config) : rowsHttp(url, body));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: person } };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (!url.includes('/v1/machines/')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    const id = url.slice(url.lastIndexOf('/') + 1);
    return { status: 200, data: { machine: { id, active: true, installationId: id === 'machine' ? installationId : `${id}-installation`,
      access: { accessState: 'ready', custodian: { accountId: custodianOf(id), displayName: 'Person' }, role: custodianOf(id) === person ? 'manage' : 'use', resourceMode: 'plain' },
      storageMode: 'plain', metadataVersion: 1, daemonStateVersion: 0, daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadata: encodePlainMachineStoredContent({ host: id, platform: 'linux', homeDir: '/home/user', happyCliVersion: 'test',
        happyHomeDir: '/home/user/.happier' }) } } };
  });
  const logged: string[] = [];
  vi.spyOn(logger, 'warnLocalFile').mockImplementation((...values: unknown[]) => { logged.push(JSON.stringify(values)); });

  // Home's admission of the Session start this copy belongs to.
  const admitted = await admitRequesterAccountActionContext({ authorization: { v: 1, token: 'session-start', binding: {
    accountId: person, custodianAccountId: 'owner', serverIdentityId: homeId, machineId: 'machine', installationId,
    actionId: 'session.spawn_new', accountEncryptionMode: 'plain', authentication: { kind: 'account', tokenEpoch: 0 }, requestId: 'session-start',
    requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine' } } } satisfies ExternalActionExecutionAuthorizationV1,
    credentials, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: installed.serverHttpBaseUrl,
    isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true, signal: new AbortController().signal });
  if (!admitted) throw new Error(`The Session start was not admitted: ${logged.join('\n')}`);
  onTestFinished(admitted.dispose);
  const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted.authorization,
    serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: installed.serverHttpBaseUrl, target: { kind: 'machine', machineId: 'machine' },
    installationId, privateKey: decodeBase64(installed.installation.privateKey, 'base64url'), isCurrent: admitted.isCurrent,
    signal: new AbortController().signal });
  if (!authorization) throw new Error('The Session start has no HTTP projection');

  const common = { activeServerId: installed.serverId, homeTarget: await resolveCurrentCliHomeTarget(), releaseChannel: 'publicdev' as const,
    isCurrent: async () => true };
  await readProjectAccountRows({ credentials, serverId: installed.serverId, publication: 'installed' });
  // The direct connection between the two computers, as the copy engine uses it.
  const openTunnel = (async (request: WorkspaceSyncMachineTunnelOpenInput) => {
    if (request.flow !== 'workspace_sync') throw new Error('Only the copy engine connects here');
    const opened = await boundary.identity.run('daemon', () => (request.targetMachineId === 'machine' ? targetSync : sourceSync)
      .acquireWorkspaceSyncMachineIngress({ operationId: request.operationId, sourceMachineId: request.sourceMachineId,
        targetMachineId: request.targetMachineId, ...(request.signal ? { signal: request.signal } : {}) }));
    return { localPort: opened.port, localCapability: opened.localCapability, observedPath: 'direct' as const, close: opened.close };
  }) as WorkspaceSyncMachineTunnelOpen;
  // Each start is another process: what an ended one held counts for nothing.
  let started = 0;
  const rootLocks = () => join(root, `locks-${started}`);
  const startTarget = () => createStartedProductionDaemonWorkspaceSyncRuntime({ ...common, credentials: installed.bootstrap.credentials, happyHomeDir: configuration.happyHomeDir,
    activeServerDir: configuration.activeServerDir, localMachineId: 'machine', openMachineCarrierTunnel: openTunnel,
    createRequesterMachineCarrierTunnel: () => openTunnel,
    privateCheckout: { prepareNativeOperation: native => installed.machine.prepareNativeOperation(native) },
    requesterMachineAdmissionBoundary: { machineId: 'machine', daemonToken: installed.bootstrap.credentials.token, isHomeCurrent: installed.isHomeCurrent,
      getObservedServerIdentityId: () => homeId, readInstallation: () => installed.installation } },
  { ...createWorkspaceSyncNativeProcessTestBoundary({ keepsEndpointsConnected: true }).factories, callMachineRpc: call => network.call!(call), resolveRootOwnershipDirectory: rootLocks });
  const startSource = () => createStartedProductionDaemonWorkspaceSyncRuntime({ ...common, credentials, happyHomeDir: join(root, 'laptop-home'),
    activeServerDir: join(root, 'laptop-home', 'server'), localMachineId: 'laptop', openMachineCarrierTunnel: openTunnel },
  { ...createWorkspaceSyncNativeProcessTestBoundary({ keepsEndpointsConnected: true }).factories, callMachineRpc: call => network.call!(call), resolveRootOwnershipDirectory: rootLocks });
  let targetSync = await startTarget();
  let sourceSync = await startSource();
  onTestFinished(async () => { await sourceSync.stop(); await targetSync.stop(); });

  const machineOf = (machineId: string) => machineId === 'machine' ? installationId : `${machineId}-installation`;
  const serve = (machineId: string, sync: typeof targetSync) => {
    const manager = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: machineId,
        resolveInstallationId: () => machineOf(machineId), resolveCustodianAccountId: async () => custodianOf(machineId),
        resolveHomeServerIdentityId: async () => homeId, verifyMachineAdmission: async () => true,
        resolvePrivateWorkspaceSyncTargetExecution: admission =>
          resolvePrivateWorkspaceSyncTargetExecution(sync.handoffAdapter, admission) }) });
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: manager, service: sync.workspaceSync });
    registerProjectOpenRpcHandlers(manager, { serverId: homeId, machineId: machineId, runtime: { serverId: homeId,
      serverHttpBaseUrl: installed.serverHttpBaseUrl, machineId: machineId, accountId: custodianOf(machineId),
      readCredentials: async () => credentials, workspaceSyncAdapter: sync.handoffAdapter } });
    return manager;
  };
  const ingress = new Map([['machine', serve('machine', targetSync)], ['laptop', serve('laptop', sourceSync)]]);
  const calls: string[] = [];
  network.call = async call => {
    calls.push(`${call.machineId}:${call.method}`);
    await readProjectAccountRows({ credentials, serverId: installed.serverId, publication: 'installed' });
    // The other computer calls with this Account's own sign-in, never as a present person.
    return boundary.identity.run('daemon', () => ingress.get(call.machineId)!.handleRequest({ method: `${call.machineId}:${call.method}`,
      params: call.request, ...(call.requestId ? { requestId: call.requestId } : {}), callerAuthority: 'account_automation', machineAdmission: { actorAccountId: person,
        custodianAccountId: custodianOf(call.machineId), machineId: call.machineId, installationId: machineOf(call.machineId),
        role: custodianOf(call.machineId) === person ? 'manage' : 'use', encryptionMode: 'plain' } }));
  };

  const plugins = await createAdmittedPluginRuntimeFixture({ happyHomeDir: root, controller: pluginReloadController,
    runtimeOptions: { pluginIds: [], contributes: createResolvedContributionRegistry({}) } });
  onTestFinished(plugins.dispose);
  const runtime: ProjectOpenRuntime = { serverId: homeId, serverHttpBaseUrl: installed.serverHttpBaseUrl, machineId: 'machine', accountId: 'owner',
    readCredentials: async () => installed.bootstrap.credentials, readAgentIsolation: () => policy, workspaceSyncAdapter: targetSync.handoffAdapter,
    privateCheckout: { prepareNativeOperation: native => installed.machine.prepareNativeOperation(native) } };
  const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'account_automation',
    callerInputAuthorization: authorization, machineAdmission: { actorAccountId: person, custodianAccountId: 'owner', machineId: 'machine',
      installationId, role: person === 'owner' ? 'manage' : 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true,
    sessionProjectOpenRows: { credentials, serverId: homeId, sessionCustody: { serverId: homeId, accountId: person,
      serverHttpBaseUrl: installed.serverHttpBaseUrl, isCurrent: async () => true } } };
  const handlers = new Map<string, RpcHandler<unknown, unknown>>();
  const registrar: RpcHandlerRegistrar = { registerHandler: (method, handler) => { handlers.set(method, handler as RpcHandler<unknown, unknown>); } };
  registerProjectOpenRpcHandlers(registrar, { serverId: homeId, machineId: 'machine', runtime });
  const result = await handlers.get(RPC_METHODS.PROJECTS_OPEN)!({ serverId: homeId, machineId: 'machine',
    source: { kind: 'workspace', workspaceId: key.id, checkout: { serverId: homeId, workspaceId: key.id, machineId: 'laptop', rootPath: sourceRoot } },
    materialization: { kind: 'sync', targetPath: reserved, workspaceAction: input.action === 'copy_once' ? { kind: 'copy_once', contentPolicy }
      : { kind: 'create_relationship', mode: 'keep_synced', contentPolicy, flushBeforeCommit: true } } }, context);
  /** The other computer's program starts again, and nobody opens anything. */
  const restartLaptop = async () => {
    await sourceSync.stop(); started++;
    sourceSync = await startSource();
    ingress.set('laptop', serve('laptop', sourceSync));
  };
  const restartServer = async () => {
    await targetSync.stop(); started++;
    targetSync = await startTarget();
    ingress.set('machine', serve('machine', targetSync));
  };
  const server = () => targetSync;
  const links = async () => (await sourceSync.workspaceSync.controller.listRelationships({})).relationships.map(link => link.status);
  return { result, target, sourceRoot, restartLaptop, restartServer, server, links, everything: () => JSON.stringify([result, calls, engine.ran, logged,
    String(boundary.childFailure)]) };
}

afterEach(() => {
  boundary.reset(); engine.source = ''; engine.ran.length = 0; network.call = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals(); withdrawActiveProjectAccountRowsSnapshot();
});

describe.skipIf(process.platform !== 'linux')('the copied files an Agent works in, where Agents have their own user', { timeout: 120_000 }, () => {
  it.each([['owner', 'copy_once'], ['owner', 'create_relationship'], ['guest', 'copy_once'], ['guest', 'create_relationship'],
  ] as const)('are written by the %s’s Agent user into its own folder (%s)', async (requester, action) => {
    const opened = await copy({ action, ...(requester === 'guest' ? { requester } : {}) });
    expect(opened.result, opened.everything()).toMatchObject({ kind: 'opened', directory: opened.target });
    expect(await boundary.identity.run('member', () => readFile(join(opened.target, 'payload.txt'), 'utf8'))).toBe('from my laptop');
    expect(engine.ran.filter(run => run.root === opened.target).map(run => run.as)).toEqual(['member']);
    expect(engine.ran.filter(run => run.root === opened.sourceRoot).map(run => run.as)).toEqual(['daemon']);
  });

  it.each([['owner', 'laptop'], ['owner', 'server and the laptop'], ['guest', 'laptop'], ['guest', 'server and the laptop'],
  ] as const)('keep in sync for the %s after the %s started again', async (requester, restarted) => {
    const opened = await copy({ action: 'create_relationship', ...(requester === 'guest' ? { requester } : {}) });
    expect(opened.result, opened.everything()).toMatchObject({ kind: 'opened' });
    engine.ran.length = 0;
    if (restarted !== 'laptop') await opened.restartServer();
    await opened.restartLaptop();
    await vi.waitFor(async () => expect(await opened.links(), opened.everything()).toEqual([expect.objectContaining({ state: 'watching' })]), { timeout: 20_000, interval: 200 });
    expect(engine.ran.filter(run => run.root === opened.target).map(run => run.as)).not.toContain('daemon');
  });

  it('stop at once when the guest loses access to the computer', async () => {
    const opened = await copy({ action: 'create_relationship', requester: 'guest' });
    expect(opened.result, opened.everything()).toMatchObject({ kind: 'opened' });
    const running = () => engine.ran.filter(run => run.root === opened.target && !run.ended).length;
    await vi.waitFor(() => expect(running(), opened.everything()).toBe(1), { timeout: 20_000 });
    expect(opened.server().readRequesterAccountIds()).toEqual(['guest']);
    await opened.server().endRequesterLinks('somebody-else');
    expect(running()).toBe(1);
    await opened.server().endRequesterLinks('guest');
    await vi.waitFor(() => expect(running(), opened.everything()).toBe(0));
    expect(opened.server().readRequesterAccountIds()).toEqual([]);
  });

  it('stay with the program’s user on a computer without separate users', async () => {
    const opened = await copy({ action: 'copy_once', isolation: { enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] } });
    expect(opened.result, opened.everything()).toMatchObject({ kind: 'opened', directory: opened.target });
    expect(await readFile(join(opened.target, 'payload.txt'), 'utf8')).toBe('from my laptop');
    expect(engine.ran.map(run => run.as)).toEqual(['daemon', 'daemon']);
    await expect(access(membersRoot)).resolves.toBeUndefined();
  });
});
