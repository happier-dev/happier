import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createLocalServiceInventoryRegistry } from '@/daemon/local/services/inventory/registry';
import { createLocalServicePreviewRegistry } from '@/daemon/local/services/preview/registry';
import { createLocalServiceLauncherFeed } from '@/daemon/local/services/launch/feed';
import { createLocalServiceLauncherRoutes } from '@/daemon/local/services/launch/routes';
import { discoverLocalServiceRunTargets } from '@/daemon/local/services/launch/runTargets';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readSessionWorkspacePaths } from '@/daemon/local/services/inventory/workspaces';
import { forgetStoppedScopedSession, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { registerDaemonLocalServicesMachineRpcHandlers } from './daemonLocalServices';

const attribution = (accountId: string) => ({
  serverId: 'home-a',
  accountId,
  machineId: 'machine_1',
  installationId: 'installation_1',
});

/**
 * The Services ingress admission for a guest on another person's Machine (owner ruling 2026-11-23,
 * "A guest with Use on a shared Machine can start Services there"). Real: the RPC manager, the
 * Machine RPC authorizer, the Services registrations and Machine core's Session custody owner.
 * Replaced: Home's admission-currentness answer and the retained Session-birth resolver (the cold
 * custody store), which returns the context the daemon already holds for a tracked Session.
 */
describe("Services ingress admission of a guest's own Session", () => {
  const setup = () => {
    const guestSession: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(4101),
      pid: 4101,
      startedBy: 'daemon',
      happySessionId: 'guest-session',
      requesterWorkAttributionV1: attribution('guest'),
    };
    const releases: string[] = [];
    const sessionAccounts = createRequesterSessionAccountContextCustody({
      trackedSessions: new Map([[guestSession.trackingKey, guestSession]]),
      // The held context carries only the bootstrap facts this admission reads.
      resolveRequesterSessionRuntimeContext: async (sessionId, retained) =>
        sessionId === 'guest-session' && retained
          ? ({
              bootstrap: {
                attribution: retained,
                getBoundSessionId: () => sessionId,
                credentials: {
                  token: 'guest-session-bearer',
                  encryption: null,
                },
              },
            } as unknown as RequesterSessionRuntimeContext)
          : null,
      releaseRequesterSessionRuntimeContext: async (context) => {
        releases.push(context.bootstrap.attribution.accountId);
      },
      externalActionAccountId: 'custodian',
      serverId: 'home-a',
      machineId: 'machine_1',
      isRetired: () => false,
    });
    const rpc = new RpcHandlerManager({
      scopePrefix: 'machine_1',
      localMachineId: 'machine_1',
      encryptionMode: 'plain',
      logger: () => {},
      authorizeRequest: (request) =>
        authorizeMachineRpcRequest(request, {
          machineId: 'machine_1',
          resolveCustodianAccountId: async () => 'custodian',
          resolveInstallationId: () => 'installation_1',
          verifyMachineAdmission: async () => true,
        }),
    });
    const seen: (RpcHandlerContext['requesterSessionBootstrap'] | null)[] = [];
    const feed = createLocalServiceLauncherFeed({
      machineId: 'machine_1',
      inventoryRegistry: createLocalServiceInventoryRegistry(),
      previewRegistry: createLocalServicePreviewRegistry(),
    });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, {
      machineId: 'machine_1',
      serverId: 'home-a',
      accountId: 'custodian',
      sessionAccounts,
      localServicesLauncher: createLocalServiceLauncherRoutes({
        feed,
        resolveStartTarget: async () =>
          ({ ok: false, reasonCode: 'launcher_target_unknown' }) as const,
      }),
      resolveLauncherActionExecutor: ({ ingress }) => ({
        execute: async () => {
          seen.push(ingress?.requesterSessionBootstrap ?? null);
          return {
            ok: false,
            errorCode: 'fixture_stop',
            error: 'fixture_stop',
          };
        },
      }),
    });
    const start = (
      actorAccountId: string,
      role: 'use' | 'manage',
      sessionId?: string,
    ) =>
      rpc.handleRequest({
        method: `machine_1:${RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START}`,
        params: createTargetedActionRpcRequestV1(
          {
            machineId: 'machine_1',
            targetId: 'declared-worker',
            ...(sessionId ? { sessionId } : {}),
          },
          { kind: 'machine', machineId: 'machine_1' },
        ),
        machineAdmission: {
          actorAccountId,
          custodianAccountId: 'custodian',
          machineId: 'machine_1',
          installationId: 'installation_1',
          role,
          encryptionMode: 'plain',
        },
      });
    return { start, seen, releases };
  };

  it.each(['use', 'manage'] as const)(
    "lends a %s guest their own Session's custody once and releases it",
    async (role) => {
      const { start, seen, releases } = setup();
      await start('guest', role, 'guest-session');
      expect(seen).toHaveLength(1);
      expect(seen[0]?.attribution.accountId).toBe('guest');
      expect(releases).toEqual(['guest']);
    },
  );

  it("lends nothing for another person's Session, no Session, or the Machine owner", async () => {
    const { start, seen } = setup();
    await start('someone-else', 'manage', 'guest-session');
    await start('guest', 'use');
    await start('custodian', 'manage', 'guest-session');
    expect(seen).toEqual([null, null, null]);
  });
});

/**
 * An own-Session read (owner decision 2026-11-23; security review SEC-RU2-1123 F1). The lent
 * Session lets a guest ACT; what they READ stays their own Session's workspace and their own
 * Services, whatever scope or folder they name. Real: the RPC manager, the Machine RPC authorizer,
 * the Services ingress, the read custody, the snapshot reader, the launcher feed and its package
 * discovery over real folders. Replaced: Home's admission-currentness answer, the retained
 * Session-birth resolver, the folder of a Session that holds its person's sign-in, and the managed-services
 * owner (no Service is running in this case).
 * A Session that runs here without its person's sign-in is read by this computer's own start record.
 */
describe("Services ingress read of a guest's own Session", () => {
  const dirs: string[] = [];
  afterEach(async () => { await removeSessionMarker(legacyPidSessionTrackingKey(4102)); await forgetStoppedScopedSession('guest-session'); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

  const setup = async (withoutSignIn?: Readonly<{ managedTargetPlacement?: Readonly<{ managedId: string; workspaceRoot: string }> }>, settingsWithheld?: true, separateUsers = false) => {
    const definitionAccounts: unknown[] = [];
    const base = await mkdtemp(join(tmpdir(), 'guest-services-read-'));
    dirs.push(base);
    const guestRoot = join(base, 'guest-project');
    const ownerRoot = join(base, 'owner-private');
    for (const [root, name] of [[guestRoot, 'guest-app'], [ownerRoot, 'owner-app']] as const) {
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'package.json'), JSON.stringify({ name, scripts: { dev: `${name}-dev-command` } }));
    }
    const guestSession: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(4102), pid: 4102, startedBy: 'daemon',
      happySessionId: 'guest-session',
      ...(withoutSignIn ? { scopedSessionRequester: { attribution: attribution('guest'), homeServerIdentityId: 'home-a' } }
        : { requesterWorkAttributionV1: attribution('guest') }),
    };
    if (withoutSignIn) await writeSessionMarker({ trackingKey: guestSession.trackingKey, pid: guestSession.pid, happySessionId: 'guest-session',
      scopedSessionRequester: { attribution: attribution('guest'), homeServerIdentityId: 'home-a', sessionKeyDigest: 'c'.repeat(64),
        start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
          accountEncryptionMode: 'plain', accountId: 'guest', custodianAccountId: 'custodian', serverIdentityId: 'home-a', machineId: 'machine_1',
          installationId: 'installation_1', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true,
          target: { kind: 'machine', machineId: 'machine_1' } } } },
      respawn: { version: 1, directory: guestRoot, ...withoutSignIn } });
    const sessionAccounts = createRequesterSessionAccountContextCustody({
      trackedSessions: new Map([[guestSession.trackingKey, guestSession]]),
      resolveRequesterSessionRuntimeContext: async (sessionId, retained) => sessionId === 'guest-session' && retained && !withoutSignIn
        ? ({ bootstrap: { attribution: retained, getBoundSessionId: () => sessionId, ...(settingsWithheld ? { settingsWithheld } : {}),
          credentials: { token: 'guest-session-bearer', encryption: null } } } as unknown as RequesterSessionRuntimeContext)
        : null,
      releaseRequesterSessionRuntimeContext: async () => {},
      externalActionAccountId: 'custodian', serverId: 'home-a', machineId: 'machine_1', isRetired: () => false,
    });
    const rpc = new RpcHandlerManager({
      scopePrefix: 'machine_1', localMachineId: 'machine_1', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (request) => authorizeMachineRpcRequest(request, {
        machineId: 'machine_1', resolveCustodianAccountId: async () => 'custodian',
        resolveInstallationId: () => 'installation_1', verifyMachineAdmission: async () => true,
      }),
    });
    const inventoryRegistry = createLocalServiceInventoryRegistry();
    const listener = (id: string, port: number, folderLabel: string, cwd: string, sessionId?: string) => ({
      id, machineId: 'machine_1', address: { kind: 'loopback' as const, host: '127.0.0.1', family: 'ipv4' as const },
      endpoint: { scheme: 'http' as const, host: '127.0.0.1', port, probeState: 'ready' as const, probedAt: 2_000 }, port,
      protocol: 'tcp' as const, detectedAt: 1_000, lastSeenAt: 2_000, state: 'listening' as const, source: 'detected' as const,
      presentation: { displayName: id, folderLabel, addressLabel: `localhost:${port}` }, labels: [],
      confidence: 'high' as const, processOwnershipConfidence: 'high' as const, workspaceAssociationConfidence: 'high' as const, diagnostics: [],
      provenance: { process: { pid: port, ppid: 300, lineagePids: [port, 300], command: `${id}-command`, cwd, redacted: true as const },
        ...(sessionId ? { session: { id: sessionId } } : {}) },
      classification: { kind: 'vite' as const, displayName: 'Vite', confidence: 'high' as const, lowSignal: false, signals: ['vite'] } });
    inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine_1', generatedAt: 2_000, refreshState: 'idle', diagnostics: [],
      entries: [listener('owner-listener', 5173, 'owner-private', ownerRoot),
        // The owner's own program in the folder the guest's Session works in stays the owner's.
        listener('owner-listener-here', 5174, 'guest-project', guestRoot, 'owner-session'),
        listener('guest-listener', 4321, 'guest-project', guestRoot, 'guest-session')] });
    const starting = (name: string, sessionId?: string) => ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: `start-${name}`,
      revision: 1, actionId: 'localServices.launcher.start', state: 'running', title: name, createdAt: 1_000, startedAt: 1_000,
      scope: { accountId: 'custodian', machineId: 'machine_1', ...(sessionId ? { sessionId } : {}) }, cancellation: 'supported',
      domainRef: { kind: 'projectService', purpose: 'start',
        workspace: { serverId: 'home-a', machineId: 'machine_1', workspaceId: 'workspace_1', rootPath: guestRoot },
        declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest', name } } } });
    const feed = createLocalServiceLauncherFeed({
      machineId: 'machine_1', inventoryRegistry, previewRegistry: createLocalServicePreviewRegistry(), terminateDetectedEnabled: () => true,
      // Both are starting in the folder the guest's Session works in; one was started in that Session.
      startOperations: () => [starting('owner-starting'), starting('starting-here', 'guest-session')],
      // The Machine's known roots stand in for the daemon's accepted Projects.
      runTargets: (roots, options) => {
        definitionAccounts.push(options?.projectDefinitionAccount);
        return discoverLocalServiceRunTargets({ roots: roots ?? [guestRoot, ownerRoot], ...options });
      },
      resolveSessionWorkspacePaths: sessionId => withoutSignIn ? readSessionWorkspacePaths(sessionId, 'machine_1') : sessionId === 'guest-session' ? [guestRoot] : [],
      projectManagedServices: { readProcessRoots: () => [],
        // No Service runs here: the complete read resolves, the incumbent read answers at once.
        listProjectServices: ((options?: unknown) => options ? Promise.resolve([]) : []) as never },
    });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, {
      machineId: 'machine_1', serverId: 'home-a', accountId: 'custodian', sessionAccounts,
      readHomeServerIdentityId: () => 'home-identity', readAgentIsolation: () => ({ enabled: separateUsers }),
      localServicesLauncher: createLocalServiceLauncherRoutes({ feed,
        resolveStartTarget: async () => ({ ok: false, reasonCode: 'launcher_target_unknown' }) as const }),
    });
    const snapshot = async (params: Record<string, unknown>, actorAccountId = 'guest', role: 'use' | 'manage' = 'use',
      encryptionMode: 'plain' | 'e2ee' = 'plain'): Promise<string> => JSON.stringify(
      await rpc.handleRequest({
        method: `machine_1:${RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT}`,
        params: { machineId: 'machine_1', ...params },
        machineAdmission: { actorAccountId, custodianAccountId: 'custodian', machineId: 'machine_1',
          installationId: 'installation_1', role, encryptionMode },
      }));
    return { snapshot, guestRoot, ownerRoot, definitionAccounts };
  };
  const otherPersonsFacts = ['owner-app', 'owner-private', 'owner-listener', 'owner-starting', '5173', '5174'];

  it.each([
    ['the whole Machine', { scope: 'machine' }],
    ["another person's folder", { workspaceRoot: 'OWNER_ROOT' }],
    ['no scope', {}],
  ])('shows a guest asking for %s nothing of another person, and their own launch targets', async (_label, scope) => {
    const { snapshot, ownerRoot } = await setup();
    const read = await snapshot({ sessionId: 'guest-session',
      ...Object.fromEntries(Object.entries(scope).map(([key, value]) => [key, value === 'OWNER_ROOT' ? ownerRoot : value])) });
    for (const fact of otherPersonsFacts) expect(read).not.toContain(fact);
    expect(read).toContain('guest-app:dev');
    expect(read).toContain('localhost:4321');
    expect(read).toContain('starting-here');
  });

  it.each([
    ['the whole Machine', { scope: 'machine' }],
    ["another person's folder", { workspaceRoot: 'OWNER_ROOT' }],
    ['no scope', {}],
  ])('shows the same to a guest whose Session runs here without their sign-in and who asks for %s', async (_label, scope) => {
    const { snapshot, ownerRoot, definitionAccounts } = await setup({});
    const read = await snapshot({ sessionId: 'guest-session',
      ...Object.fromEntries(Object.entries(scope).map(([key, value]) => [key, value === 'OWNER_ROOT' ? ownerRoot : value])) });
    for (const fact of otherPersonsFacts) expect(read).not.toContain(fact);
    expect(read).toContain('guest-app:dev');
    expect(read).toContain('localhost:4321');
    expect(read).toContain('starting-here');
    // Told explicitly that no Account opens the Project's definition: the Machine owner's never does.
    expect(definitionAccounts).toEqual([null]);
  });

  it.each<[string, Parameters<typeof setup>]>([
    ['without their sign-in', [{}]],
    ['with their sign-in, but not the keys to their Projects', [undefined, true]],
  ])("lists what the files in their folder declare, under the id their own Projects have for it, without its command, in a Session that runs here %s", async (_label, session) => {
    const { snapshot, guestRoot, ownerRoot } = await setup(...session);
    for (const [root, name] of [[guestRoot, 'guest-api'], [ownerRoot, 'owner-api']] as const) {
      await mkdir(join(root, '.happier'), { recursive: true });
      await writeFile(join(root, '.happier', 'project.json'), JSON.stringify({ version: 1, services: {
        [name]: { source: { kind: 'command', command: `${name}-command --token hidden` }, port: 4400 } } }));
    }
    type Listed = { snapshot: { targets: { title: string; declaration?: { workspaceRefId: string }; workspace?: unknown; actions: string[]; serviceState?: string }[] } };
    const workspaceRef = { id: 'guest-folder', serverId: 'home-identity' };
    const read = await snapshot({ sessionId: 'guest-session', workspaceRoot: ownerRoot, workspaceRef });
    const declared = (JSON.parse(read) as Listed).snapshot.targets.find(target => target.title === 'guest-api');
    expect(declared).toMatchObject({ declaration: { workspaceRefId: 'guest-folder' }, serviceState: 'stopped', actions: ['start'],
      workspace: { workspaceId: 'guest-folder', serverId: 'home-identity', machineId: 'machine_1', rootPath: guestRoot } });
    expect(read).toContain('guest-app:dev');
    for (const fact of ['guest-api-command', 'hidden', ...otherPersonsFacts, 'owner-api']) expect(read).not.toContain(fact);
    // Without that id there is no Project of theirs to start it in.
    expect(await snapshot({ sessionId: 'guest-session' })).not.toContain('guest-api');
  });

  it.each([
    ['who can manage the Machine', 'manage', 'plain', false],
    ['who can use a Machine without separate users', 'use', 'plain', false],
    ['with an encrypted Account who can use a Machine without separate users', 'use', 'e2ee', false],
    ['who can manage a Machine with separate users', 'manage', 'plain', true],
  ] as const)("lists what their own Project's folder declares to a guest %s, and nothing that runs there for somebody else", async (_label, role, mode, separateUsers) => {
    const { snapshot, guestRoot, definitionAccounts } = await setup(undefined, undefined, separateUsers);
    await mkdir(join(guestRoot, '.happier'), { recursive: true });
    await writeFile(join(guestRoot, '.happier', 'project.json'), JSON.stringify({ version: 1, services: {
      'guest-api': { source: { kind: 'command', command: 'guest-api-command --token hidden' }, port: 4400 } } }));
    const page = { scope: 'workspace', workspaceRoot: guestRoot, workspaceRef: { id: 'guest-folder', serverId: 'home-identity' } };
    const read = await snapshot(page, 'guest', role, mode);
    type Listed = { snapshot: { targets: { title: string; actions: string[] }[] } };
    expect((JSON.parse(read) as Listed).snapshot.targets.find(target => target.title === 'guest-api')).toMatchObject({
      declaration: { workspaceRefId: 'guest-folder' }, serviceState: 'stopped', actions: ['start'] });
    expect(read).toContain('guest-app:dev');
    for (const fact of ['guest-api-command', 'hidden', 'starting-here', '4321', ...otherPersonsFacts]) expect(read).not.toContain(fact);
    expect(definitionAccounts).toEqual([null]);
    // Without the id of a Project of theirs, as before.
    expect(await snapshot({ ...page, workspaceRef: undefined }, 'guest', role, mode)).not.toMatch(/guest-api|guest-app/u);
  });

  it("shows a guest who can only use a Machine with separate users nothing of a folder they name", async () => {
    const { snapshot, guestRoot } = await setup(undefined, undefined, true);
    const page = { scope: 'workspace', workspaceRoot: guestRoot, workspaceRef: { id: 'guest-folder', serverId: 'home-identity' } };
    expect(await snapshot(page)).not.toMatch(/guest-api|guest-app/u);
  });

  it("lets a guest open their own program from the list, and only the Machine owner stop a found one", async () => {
    const { snapshot } = await setup();
    const actionsOf = async (read: Promise<string>, id: string) => (JSON.parse(await read) as { snapshot: { targets: { sourceClass?: { inventoryEntryId?: string }; actions: string[] }[] } })
      .snapshot.targets.find(target => target.sourceClass?.inventoryEntryId === id)?.actions;
    expect(await actionsOf(snapshot({ sessionId: 'guest-session' }), 'guest-listener')).toEqual(['register_preview']);
    expect(await actionsOf(snapshot({ scope: 'machine' }, 'custodian'), 'guest-listener')).toEqual(['register_preview', 'terminate_detected']);
  });

  it("shows nothing of that Session to another person, nor of one that ran in a managed computer", async () => {
    const own = await setup({});
    expect(await own.snapshot({ sessionId: 'guest-session' }, 'someone-else')).not.toMatch(/guest-app|4321|owner/u);
    const inside = await setup({ managedTargetPlacement: { managedId: 'managed-1', workspaceRoot: '/workspace' } });
    expect(await inside.snapshot({ sessionId: 'guest-session' })).not.toMatch(/guest-app|4321|owner/u);
  });

  it("still shows a guest what is in their folder after their Session's process ended, and nobody else", async () => {
    const { snapshot } = await setup({});
    await removeSessionMarker(legacyPidSessionTrackingKey(4102));
    const read = await snapshot({ sessionId: 'guest-session' });
    expect(read).toContain('guest-app:dev');
    expect(read).toContain('localhost:4321');
    for (const fact of otherPersonsFacts) expect(read).not.toContain(fact);
    expect(await snapshot({ sessionId: 'guest-session' }, 'someone-else')).not.toMatch(/guest-app|4321|owner/u);
  });

  it("keeps the Machine owner's full view", async () => {
    const { snapshot } = await setup();
    const read = await snapshot({ scope: 'machine' }, 'custodian');
    expect(read).toContain('owner-listener');
    expect(read).toContain('owner-starting');
  });
});
