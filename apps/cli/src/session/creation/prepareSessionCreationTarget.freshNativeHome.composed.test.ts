import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { projectSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { readSessionCreationTargetPreparationResultV1, SessionCreationTargetPreparationResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { createTestGitScmBackendRegistry } from '@/testkit/scm/gitScmBackendRegistry';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { prepareSessionCreationTarget } from './prepareSessionCreationTarget';
import fs from 'fs/promises';
import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerSessionCreationTargetPreparationRpc } from './registerSessionCreationTargetPreparationRpc';
import { resolveDefaultDirectoryForMachine } from '../../../../ui/sources/utils/sessions/machineDefaultDirectory';
import { createCliActionDeps, type MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { accountSettingsParse, createActionExecutor, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createMachineSessionDirectTargetTransport, createMachineSessionTargetPreparation } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { deriveManagedDevcontainerChildProjectionV1 } from '@happier-dev/protocol/machines/managed/devcontainerV1';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { logger } from '@/ui/logger';
import type { StoredCredentials } from '@/persistence';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { pickDefinedSpawnSessionOptions, SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildBackendTargetKeyV2, readPersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { executeInternalTaskAction, type AccountJsonKvRow, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createManifestTargetedContributionsService } from '@happier-dev/cli-common/plugins/registration/targetedContributions';
import { createPluginTestkit, type PluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { PluginError, type JsonValue, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ActionApprovalRequestCreatedResult, ActionContract, PluginActionInputById, PluginActionResultById, PluginInvocableActionId } from '@happier-dev/plugin-sdk/actions';
import type { AdmittedTargetedOperationExecutionHandle } from '@happier-dev/cli-common/plugins/registration/contracts';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST, TRIAGE_PLUGIN } from '../../../../../packages/plugins/triage/src/manifest';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../../../packages/plugins/scm-github/src/manifest';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-sources/runtime';
import { TriageGetInputV1Schema, TriageGetResultV1Schema, TriageSessionHandoffInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { createConfiguredTaskSourceStorage } from '../../../../../packages/plugins/triage/src/corpus/testkit/taskWrites.test-support';
import { createTestkitAccountKv } from '../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support';

function readEnrolledDevcontainerMetadata(workspaceFolder: string, reportWorkspace = true) {
  return () => ({
    status: 'ready' as const,
    metadataVersion: 1,
    metadata: {
      devcontainerChild: deriveManagedDevcontainerChildProjectionV1({
        managedMachineId: 'managed-child', controllerMachineId: 'controller', enrolledMachineId: 'fresh-guest',
        ...(reportWorkspace ? { resource: { devcontainerObservation: {
          nativeResourceId: 'native-child', user: 'coder', workspaceFolder,
          storage: { kind: 'child', childPath: workspaceFolder },
        } } } : {}),
      }),
    },
  });
}

describe('Dev Container receiving Session directory preparation', () => {
  it.skipIf(process.platform === 'win32')('uses the enrolled observation for the project folder and preserves private and requester-owned folders', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-devcontainer-directory-'));
    const workspaceFolder = join(home, 'workspaces', 'acme');
    const requesterWorkspace = join(home, 'team-member');
    const readMachineMetadataSnapshot = readEnrolledDevcontainerMetadata(workspaceFolder);
    const requesterContext = { signal: new AbortController().signal, actingAccountId: 'team-member' };
    const prepare = createMachineSessionTargetPreparation({ readMachineMetadataSnapshot });
    const prepareForTeamMember = createMachineSessionTargetPreparation({
      readMachineMetadataSnapshot,
      requesterContext,
      readRequesterWorkspaceScope: async context => context === requesterContext
        ? { kind: 'available', homeDir: home, workspaceRoot: requesterWorkspace }
        : { kind: 'unavailable', reason: 'requester_authority_unavailable' },
    });
    try {
      await fs.mkdir(workspaceFolder, { recursive: true });
      const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'present-user', creationKey: 'container-target' });
      const privateTarget = await prepare({ directory: { kind: 'managed' }, sessionCreationTag });
      expect(privateTarget).toMatchObject({ ok: true, directoryKind: 'managed' });
      expect(await prepare({ directory: { kind: 'devcontainerWorkspace' }, sessionCreationTag }))
        .toMatchObject({ ok: true, directoryKind: 'path', directory: workspaceFolder, directoryCreationRequired: false });
      const fallback = await createMachineSessionTargetPreparation({})({
        directory: { kind: 'devcontainerWorkspace' }, sessionCreationTag,
      });
      expect(fallback).toMatchObject({ ...privateTarget, devcontainerWorkspaceUnavailable: true });
      const member = await prepareForTeamMember({ directory: { kind: 'devcontainerWorkspace' }, sessionCreationTag });
      expect(member).toMatchObject({ ok: true, directoryKind: 'managed' });
      expect(member.ok && dirname(member.directory) === requesterWorkspace).toBe(true);
      expect(member).not.toHaveProperty('devcontainerWorkspaceUnavailable');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('fresh native Session directory preflight', () => {
  it('resolves the UI default in the selected native home while refusing an explicit inaccessible daemon home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-fresh-native-preflight-'));
    const daemonHome = join(root, 'daemon-home');
    await fs.mkdir(daemonHome);
    const access = fs.access.bind(fs);
    // Native OS permissions and HOME are the simulated process boundary. The
    // UI default, public RPC, preparation, path resolution and stat stay real.
    const nativeAccess = vi.spyOn(fs, 'access').mockImplementation(async (path, mode) => {
      if (path === daemonHome) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      return access(path, mode);
    });
    vi.stubEnv('HOME', root);
    const machine = { id: 'fresh-guest', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
      metadata: { host: 'fresh-guest', platform: 'linux', happyCliVersion: 'test',
        happyHomeDir: join(daemonHome, '.happier'), homeDir: daemonHome,
        agentIsolation: { enabled: true } },
      metadataVersion: 1, daemonState: null, daemonStateVersion: 1 };
    const rpc = new RpcHandlerManager({ scopePrefix: machine.id, encryptionMode: 'plain', logger() {} });
    const diagnostics = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc });
    const invoke = (path: string) => rpc.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path } }, { signal: new AbortController().signal });
    const ready = { ok: true, directory: root, directoryKind: 'path', directoryCreationRequired: false, checkout: null };
    try {
      expect(await invoke('~')).toEqual(ready);
      expect(await invoke(daemonHome)).toMatchObject({ ok: false, code: 'invalid_directory',
        launchError: { failureCause: { phase: 'workspace', code: 'workspace_access_denied' } } });
      expect(diagnostics).toHaveBeenCalledWith('[sessionCreation] Directory preflight refused', expect.objectContaining({
        branch: 'directory_readiness', requestedDirectory: daemonHome, directory: daemonHome,
        ...(process.geteuid ? { effectiveUid: process.geteuid() } : {}),
      }));
      const path = resolveDefaultDirectoryForMachine({ machineId: machine.id, machines: [machine], recentPaths: [] });
      expect(await invoke(path)).toEqual(ready);
    } finally {
      nativeAccess.mockRestore();
      diagnostics.mockRestore();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('uses the selected native home again when the actual local Session Action prepares its target', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-native-spawn-target-'));
    const daemonHome = join(root, 'daemon-home');
    await fs.mkdir(daemonHome);
    const workspaceFolder = join(root, 'workspaces', 'acme');
    await fs.mkdir(workspaceFolder, { recursive: true });
    const access = fs.access.bind(fs);
    const checkedPaths: string[] = [];
    const nativeAccess = vi.spyOn(fs, 'access').mockImplementation(async (path, mode) => {
      checkedPaths.push(String(path));
      if (path === daemonHome) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      return access(path, mode);
    });
    vi.stubEnv('HOME', daemonHome);
    const native = new RpcHandlerManager({ scopePrefix: 'fresh-guest', encryptionMode: 'plain', logger() {} });
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: native });
    const launched: string[] = [];
    let nativeSessionId: string | undefined;
    let lastDirectoryKind: unknown;
    let committedMetadata = '';
    const notices: unknown[] = [];
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const homeGet = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (nativeSessionId && path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      if (nativeSessionId && path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
      if (nativeSessionId && path === `/v2/sessions/${nativeSessionId}`) {
        const session = createSessionRecordFixture({ id: nativeSessionId, active: true,
          encryptionMode: 'plain', machineId: 'fresh-guest', dataEncryptionKey: null,
          metadata: committedMetadata });
        return { status: 200, data: { session } };
      }
      throw new Error(`Unexpected Home read: ${new URL(String(url)).pathname}`);
    });
    const homePost = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
      if (nativeSessionId && path === `/v2/sessions/${nativeSessionId}/messages`) {
        notices.push(body);
        return { status: 200, data: {
          didWrite: true, message: { id: 'notice', localId: 'notice', seq: 1, createdAt: 1 },
        } };
      }
      throw new Error(`Unexpected Home write: ${new URL(String(url)).pathname}`);
    });
    let directoryPreflights = 0;
    const invokeNative: MachineActionDirectTargetTransport['invoke'] = async (method, request, options) => {
      // The native RPC process is the transport/OS boundary: its HOME differs
      // from this daemon. All registered preparation and Action logic is real.
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
        return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
          codex: { id: 'codex', title: 'Codex', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } } };
      if (method === RPC_METHODS.CAPABILITIES_DETECT)
        return { protocolVersion: 1, results: { 'cli.codex': { ok: true, checkedAt: 1, data: {
          installed: true, version: '1.2.3', latestVersion: null, update: { supported: false, command: null },
          signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
        } } } };
      if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) directoryPreflights++;
      vi.stubEnv('HOME', root);
      try { return await native.invokeLocal(method, request, options); }
      finally { vi.stubEnv('HOME', daemonHome); }
    };
    const homeRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request =>
      await invokeNative(request.method, request.request, { signal: request.signal }));
    const ordinaryHomeRpc = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async request =>
      await invokeNative(request.method, request.request, { signal: request.signal }));
    const homeRequest = vi.spyOn(axios, 'request').mockImplementation(async config => {
    const path = new URL(String(config.url)).pathname;
    if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
    throw new Error(`Unexpected Home Action read: ${path}`);
  });
    const settings = accountSettingsParse({ memoryUpkeepInNewBots: false });
    // The person's own stored sign-in, as the terminal reads it from disk.
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const params = { token, credentials,
      sessionId: 'fresh-session', serverId: 'fresh-home', mode: 'plain', ctx: null,
      serverIdentityId: 'fresh-home', serverHttpBaseUrl: 'https://home.test',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
      savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials,
      serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
      snapshot: { settings, rawSettings: {}, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
        scopeKey: resolveAccountSettingsScopeKey({ token }), whenRefreshed: null,
        connectedPurposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes',
          value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) } } } }),
      sessionSpawnDirectTargetTransport: createMachineSessionDirectTargetTransport({ machineId: 'fresh-guest',
        readMachineMetadataSnapshot: () => readEnrolledDevcontainerMetadata(workspaceFolder, process.platform !== 'win32' && !nativeSessionId)(),
        spawnLifecycleHandler: async request => {
          if (request && typeof request === 'object' && 'directory' in request && typeof request.directory === 'string') {
            launched.push(request.directory);
            lastDirectoryKind = 'directoryKind' in request ? request.directoryKind : undefined;
          }
          if (nativeSessionId) {
            const parsed = SpawnDaemonSessionRequestSchema.parse(request);
            committedMetadata = JSON.stringify(buildCommittedLaunchMetadata({
              options: pickDefinedSpawnSessionOptions(parsed), directory: parsed.directory,
            }));
            return { type: 'success', sessionId: nativeSessionId,
              sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
          }
          return { type: 'error', errorCode: 'spawn_failed', errorMessage: 'OS launch refused' };
        } }),
      machineActionDirectTargetTransport: { machineId: 'fresh-guest', invoke: invokeNative },
    } satisfies Parameters<typeof createCliActionDeps>[0];
    const deps = createCliActionDeps(params);
    try {
      const target = { serverId: 'fresh-home', machineId: 'fresh-guest' };
      const request = SessionSpawnNewInputV2Schema.parse({
        creationKey: 'fresh-native-home', executionTarget: target,
        directory: { kind: 'path', path: '~' }, organizationPlacement: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
      });
      const preflight = await deps.sessionSpawnNewDirectoryApprovalPreflight!({ input: request });
      const preflightsBeforeCreate = directoryPreflights;
      const executor = createCliActionExecutor(params);
      const result = await executor.execute('session.spawn_new', projectSessionSpawnNewActionInputV2(request),
        { surface: 'cli', authority: 'present_user' });
      expect(directoryPreflights - preflightsBeforeCreate).toBe(1);
      expect(launched, JSON.stringify({ result, preflight, checkedPaths })).toEqual([root]);
      expect(preflight).toMatchObject({ type: 'not_required', preparedTarget: { directory: root } });
      const beforeNextExecution = directoryPreflights;
      await executor.execute('session.spawn_new', projectSessionSpawnNewActionInputV2({
        ...request, creationKey: 'fresh-native-home-next-execution',
      }), { surface: 'cli', authority: 'present_user' });
      expect(directoryPreflights - beforeNextExecution).toBe(1);
      expect(launched).toEqual([root, root]);
      const denied = await executor.execute('session.spawn_new', projectSessionSpawnNewActionInputV2({
        ...request, creationKey: 'explicit-daemon-home', directory: { kind: 'path', path: daemonHome },
      }), { surface: 'cli', authority: 'present_user' });
      expect(denied).toMatchObject({ ok: false, errorCode: 'spawn_failed', details: { type: 'error', code: 'spawn_failed', retryable: false,
        launchError: { code: 'workspace_access_denied' } } });
      expect(launched).toEqual([root, root]);

      // Approval Artifact persistence and Home currentness are the boundaries;
      // deferred replay, target preparation and native launch stay real.
      const approvals = new Map<string, Parameters<NonNullable<typeof deps.approvalsUpdate>>[0]['request']>();
      const approvalExecutor = createActionExecutor({ ...deps,
        approvalsCreate: async ({ request }) => { approvals.set('directory-approval', request); return { artifactId: 'directory-approval' }; },
        approvalsGet: async ({ artifactId }) => approvals.get(artifactId) ?? null,
        approvalsUpdate: async ({ artifactId, request }) => { approvals.set(artifactId, request); return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
      });
      const beforeDeferred = directoryPreflights;
      const deferred = await approvalExecutor.execute('session.spawn_new', projectSessionSpawnNewActionInputV2({
        ...request, creationKey: 'native-home-deferred', directory: { kind: 'path', path: join(root, 'approved-child') },
      }), { surface: 'cli', authority: 'present_user' });
      expect(deferred).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'directory-approval' } });
      expect(directoryPreflights - beforeDeferred).toBe(1);
      expect(launched).toEqual([root, root]);
      const persistedApproval = approvals.get('directory-approval');
      expect(persistedApproval).not.toHaveProperty('sessionCreationPreparedTarget');
      expect(persistedApproval).not.toHaveProperty('actionArgs.sessionCreationPreparedTarget');
      expect(persistedApproval).not.toHaveProperty('executionOriginV1.sessionCreationPreparedTarget');
      const beforeReplay = directoryPreflights;
      await approvalExecutor.execute('approval.request.decide', { artifactId: 'directory-approval', decision: 'approve' },
        { surface: 'cli', authority: 'present_user' });
      expect(directoryPreflights - beforeReplay).toBe(1);
      expect(launched).toEqual([root, root, join(root, 'approved-child')]);

      // The observed path belongs to the container's POSIX filesystem.
      if (process.platform === 'win32') return;
      const beforeContainerExecution = directoryPreflights;
      const containerStart = await executor.execute('session.spawn_new', projectSessionSpawnNewActionInputV2({
        ...request, creationKey: 'devcontainer-project-start', directory: { kind: 'devcontainerWorkspace' },
      }), { surface: 'cli', authority: 'present_user' });
      expect(directoryPreflights).toBe(beforeContainerExecution);
      expect(launched.at(-1), JSON.stringify(containerStart)).toBe(workspaceFolder);

      const accountFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        if (String(url).endsWith('/v1/account/profile')) return Response.json({ id: 'owner' });
        if (String(url).endsWith('/v1/features')) return Response.json(FeaturesResponseSchema.parse({
          features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fresh-home' },
            encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } },
        }));
        throw new Error(`Unexpected Home fetch: ${String(url)}`);
      });
      try {
        nativeSessionId = 'cdevcontainerprivatefolder01';
        const fallback = await executor.execute('session.spawn_new', projectSessionSpawnNewActionInputV2({
          ...request, creationKey: 'container-private-start', directory: { kind: 'devcontainerWorkspace' },
        }), { surface: 'cli', authority: 'present_user' });
        expect(fallback).toMatchObject({ ok: true, result: { type: 'success', sessionId: nativeSessionId } });
        expect(lastDirectoryKind).toBe('managed');
        expect(launched.at(-1)).not.toBe(workspaceFolder);
        expect(notices).toMatchObject([{ messageRole: 'event', content: { t: 'plain', v: {
          content: { type: 'event', data: { type: 'message', message: expect.stringContaining('private folder') } },
        } } }]);
      } finally {
        accountFetch.mockRestore();
      }
    } finally {
      homeGet.mockRestore(); homePost.mockRestore(); homeRequest.mockRestore(); homeRpc.mockRestore(); ordinaryHomeRpc.mockRestore();
      nativeAccess.mockRestore(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true });
    }
  });
});

function openWorktreeTestMachine(scopePrefix: string) {
  const rpc = new RpcHandlerManager({ scopePrefix, encryptionMode: 'plain', logger() {} });
  const scmRegistry = createTestGitScmBackendRegistry();
  registerSessionCreationTargetPreparationRpc({
    rpcHandlerManager: rpc,
    prepare: input => prepareSessionCreationTarget({ ...input, scmRegistry }),
  });
  return rpc;
}

async function initWorktreeTestRepository(root: string, git: (...args: string[]) => string) {
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'Worktree fixture');
  git('config', 'user.email', 'worktree@example.invalid');
  await fs.writeFile(join(root, 'tracked.txt'), 'original\n');
  git('add', 'tracked.txt');
  git('commit', '-m', 'Initial revision');
}

describe('repeated Session worktree starts', () => {
  it.each(['named draft', 'saved Preset', 'named draft with a saved Preset', 'unattended Fix'] as const)('keeps the checkout selected by %s across independent starts and replacement', async source => {
    const root = await mkdtemp(join(tmpdir(), 'happier-repeat-worktree-'));
    const git = (...args: string[]) => runScmExecutable(root, 'git', args);
    const openMachine = () => openWorktreeTestMachine('worktree-machine');
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const directory = { kind: 'path', path: root } as const;
    const draft = { kind: 'git_worktree', displayName: 'fix-login', baseRef: 'main', branchMode: 'new' } as const;
    const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'daily', name: 'Daily',
      checkout: 'create_worktree', createdAt: 1, updatedAt: 1 });
    const admit = (creationKey: string) => {
      const admitted = projectSessionSpawnStartV1({
        agentTarget, directory, creationKey, executionTarget: { serverId: 'home', machineId: 'worktree-machine' },
        ...(source === 'unattended Fix' ? { fixCheckout: 'unattended' } :
          source === 'saved Preset' ? {} : { checkoutCreationDraft: draft }),
      }, {
        ...(source === 'saved Preset' || source === 'named draft with a saved Preset' ? { documents: { preset } } : {}),
        managed: {}, routingFor: key => ({ key, target: agentTarget }),
      });
      if (!admitted.ok) throw new Error(JSON.stringify(admitted));
      return {
        directory: admitted.input.directory,
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'present-user', creationKey }),
        checkoutCreationDraft: admitted.input.checkoutCreationDraft,
      };
    };
    const prepare = async (machine: RpcHandlerManager, request: ReturnType<typeof admit>) => {
      const result = SessionCreationTargetPreparationResultV1Schema.parse(
        await machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, request),
      );
      if (!result.ok || !result.checkout) throw new Error(JSON.stringify(result));
      return result.checkout;
    };
    try {
      await initWorktreeTestRepository(root, git);
      const firstRequest = admit('first-start');
      const first = await prepare(openMachine(), firstRequest);
      const automatic = source === 'saved Preset' || source === 'unattended Fix';
      if (automatic) expect(first.branchName).toMatch(/-[a-f0-9]{8}$/);
      else expect(first).toMatchObject({
        branchName: 'fix-login', finalDirectory: join(root, '.dev', 'worktree', 'fix-login'), created: true,
      });
      const edits = join(first.finalDirectory, 'tracked.txt');
      await fs.writeFile(edits, 'first start edits\n');

      const secondRequest = admit('second-start');
      const reopenedMachine = openMachine();
      if (automatic) {
        const second = await prepare(openMachine(), secondRequest);
        expect(second.created).toBe(true);
        expect(second.branchName).toMatch(/-[a-f0-9]{8}$/);
        expect(second.finalDirectory).not.toBe(first.finalDirectory);
        expect(await prepare(reopenedMachine, secondRequest)).toMatchObject({
          finalDirectory: second.finalDirectory, branchName: second.branchName, created: false,
        });
        expect(await fs.readFile(join(second.finalDirectory, 'tracked.txt'), 'utf8')).toBe('original\n');
      } else {
        const conflict = await reopenedMachine.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, secondRequest)
          .catch((error: unknown) => error);
        expect(conflict).toMatchObject({ rpcErrorCode: 'checkout_failed', effectAttempted: false,
          failureCause: { errorCode: 'CONFLICTING_WORKTREE' } });
        expect(readSessionCreationTargetPreparationResultV1(conflict)).toMatchObject({ ok: false,
          result: { code: 'spawn_failed', effectAttempted: false, launchError: { code: 'CONFLICTING_WORKTREE' } } });
        expect(await prepare(reopenedMachine, firstRequest)).toMatchObject({
          finalDirectory: first.finalDirectory, branchName: first.branchName, created: false,
        });
        git('branch', 'taken-branch', 'main');
        await fs.mkdir(join(root, '.dev', 'worktree', 'taken-folder'));
        for (const displayName of ['taken-branch', 'taken-folder']) {
          await expect(reopenedMachine.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, {
            ...secondRequest, checkoutCreationDraft: { ...draft, displayName },
          })).rejects.toMatchObject({ rpcErrorCode: 'checkout_failed', effectAttempted: false,
            failureCause: { errorCode: 'CONFLICTING_WORKTREE' } });
        }
      }
      expect(await fs.readFile(edits, 'utf8')).toBe('first start edits\n');
      expect(await fs.readFile(join(root, 'tracked.txt'), 'utf8')).toBe('original\n');
      expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(automatic ? 3 : 2);
      if (!first.branchName) throw new Error('Missing first branch');
      const existing = await prepare(reopenedMachine, { ...admit('open-existing'),
        checkoutCreationDraft: { ...draft, displayName: first.branchName, branchMode: 'existing' } });
      expect(existing).toMatchObject({ finalDirectory: first.finalDirectory, created: false });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('registered Triage handoff through native Session admission', () => {
  it.each([
    { name: 'nothing saved', settings: accountSettingsParse({}), shouldLaunch: true },
    { name: 'Account default is a Pool', settings: accountSettingsParse({
      multiProviderPoolsV1: [{ id: 'account-pool', label: 'Account pool', models: [], legs: [{
        group: { service: { pluginId: 'happier.agent.claude', localId: 'claude' }, groupId: 'default' },
        fallback: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, modelId: 'default' },
      }] }], defaultMultiProviderPoolIdV1: 'account-pool',
    }), shouldLaunch: false },
    { name: 'default Agent switched off', settings: accountSettingsParse({
      backendEnabledByTargetKey: { [buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } })]: false },
    }), shouldLaunch: false },
  ])('$name composes the registered handoff into real Session admission', async ({ settings, shouldLaunch }) => {
    const temp = await fs.realpath(await mkdtemp(join(tmpdir(), 'happier-triage-native-composed-')));
    const root = join(temp, 'repository');
    const daemonHome = join(temp, 'daemon-home');
    await fs.mkdir(root);
    await fs.mkdir(daemonHome);
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: daemonHome,
      runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.scm.backend.git'] } });
    const git = (...args: string[]) => runScmExecutable(root, 'git', args);
    await initWorktreeTestRepository(root, git);
    await fs.appendFile(join(root, '.git', 'info', 'exclude'), '\n/.dev/worktree/\n');
    const originalHead = git('rev-parse', 'HEAD').trim();
    const worktreesBefore = git('worktree', 'list', '--porcelain');
    const directoriesBefore = new Set<string>();
    const rememberDirectories = async (directory: string): Promise<void> => {
      directoriesBefore.add(directory);
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== '.git') await rememberDirectories(join(directory, entry.name));
      }
    };
    await rememberDirectories(temp);
    const native = openWorktreeTestMachine('fresh-guest');
    const launched: Array<ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>> = [];
    const sessionId = 'cworktreelaunchsession001';
    let committedMetadata = '';
    const projectRows = [createPlainProjectAccountRefRow({
      id: 'matched-checkout', serverId: 'fresh-home', machineId: 'fresh-guest', rootPath: root, createdAtMs: 1, projectKey: 'matched-project',
    })];
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const invokeNative: MachineActionDirectTargetTransport['invoke'] = async (method, request, options) => {
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
          claude: { id: 'claude', title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } },
      };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
        'cli.claude': { ok: true, checkedAt: 1, data: { installed: true, version: '1.0.0', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } },
      } };
      vi.stubEnv('HOME', root);
      try { return await native.invokeLocal(method, request, options); } finally { vi.stubEnv('HOME', daemonHome); }
    };
    const homeRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request =>
      await invokeNative(request.method, request.request, { signal: request.signal }));
    const ordinaryHomeRpc = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async request =>
      await invokeNative(request.method, request.request, { signal: request.signal }));
    const homeGet = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === `/v2/sessions/${sessionId}` && committedMetadata) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, active: true, encryptionMode: 'plain', machineId: 'fresh-guest', dataEncryptionKey: null, metadata: committedMetadata,
      }) } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
      throw new Error(`Unexpected Home read: ${path}`);
    });
    const homePost = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path.startsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`)) return projectAccountRowsReadHttpResponse(projectRows, path, body);
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
      if (path.endsWith('/messages')) return { status: 200, data: { didWrite: true, message: { id: 'notice', localId: 'notice', seq: 1, createdAt: 1 } } };
      throw new Error(`Unexpected Home write: ${path}`);
    });
    const homeRequest = vi.spyOn(axios, 'request').mockImplementation(async config => {
      const path = new URL(String(config.url)).pathname;
      if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
      throw new Error(`Unexpected Home request: ${path}`);
    });
    const accountFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/profile')) return Response.json({ id: 'owner' });
      if (String(url).endsWith('/v1/features')) return Response.json(FeaturesResponseSchema.parse({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fresh-home' },
          encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } },
      }));
      throw new Error(`Unexpected Home fetch: ${String(url)}`);
    });
    const credentials: StoredCredentials = { token, encryption: null, credentialProvenance: 'stored_session' };
    const params = { token, credentials, sessionId: 'fresh-session', serverId: 'fresh-home', mode: 'plain', ctx: null,
      serverIdentityId: 'fresh-home', serverHttpBaseUrl: 'https://home.test', actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
      savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
        snapshot: { settings, rawSettings: {}, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1, source: 'network', scopeKey: resolveAccountSettingsScopeKey({ token }), whenRefreshed: null,
          connectedPurposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes', value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) } } } }),
      sessionSpawnDirectTargetTransport: createMachineSessionDirectTargetTransport({
        machineId: 'fresh-guest',
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
        spawnLifecycleHandler: async request => {
          const parsed = SpawnDaemonSessionRequestSchema.parse(request);
          launched.push(parsed);
          committedMetadata = JSON.stringify(buildCommittedLaunchMetadata({
            options: pickDefinedSpawnSessionOptions(parsed), directory: parsed.directory,
          }));
          return { type: 'success', sessionId, sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
        },
      }),
      machineActionDirectTargetTransport: { machineId: 'fresh-guest', invoke: invokeNative },
    } satisfies Parameters<typeof createCliActionDeps>[0];
    const executor = createCliActionExecutor(params);
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'octo-org/example-app' };
    const project = { projectKey: { id: 'matched-project' }, serverId: 'fresh-home', machineId: 'fresh-guest',
      rootPath: root, reachable: true, worktrees: [{ path: root, branch: 'main', isMain: true, isCurrent: true }], forge: repository };
    const source = { pluginId: GITHUB_MANIFEST.id, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
    const sourceFixture = createTriageSourceV1Fixture();
    const instance = { ...sourceFixture.configuredInstance, instance: { ...sourceFixture.configuredInstance.instance, source } };
    const localRef = { kindId: 'issue', collisionScope: 'github:4210', entryId: '17' };
    const entry = { entryRef: { source, ...localRef }, sourceInstanceId: instance.instance.sourceInstanceId };
    const issue = TriageGetResultV1Schema.parse({
      kind: 'present', localRef, repository,
      locator: { v: 1, webUrl: 'https://github.com/octo-org/example-app/issues/17' },
      snapshot: { v: 1, title: 'Fix startup', scopeLabel: repository.repository,
        state: { presentation: 'active', nativeLabel: 'Open' }, facts: [] },
      viewer: { involvement: [] },
    });
    const scope = { serverId: 'fresh-home', accountId: 'owner' };
    const rows = new Map<string, AccountJsonKvRow>();
    const port = {
      read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
      list: async () => [...rows.values()],
      mutate: async (mutations: readonly Readonly<{ key: string; value: unknown; version: number }>[]) => {
        const results = mutations.map(({ key, value, version }) => {
          expect(rows.get(key)?.version ?? -1).toBe(version);
          rows.set(key, { key, value, version: version + 1 });
          return { version: version + 1, key };
        });
        return { success: true, results } satisfies Awaited<ReturnType<AccountJsonKvCollectionPort['mutate']>>;
      },
    };
    const sourceStorage = createConfiguredTaskSourceStorage(instance);
    const storage = { ...sourceStorage, account: { ...sourceStorage.account, kv: createTestkitAccountKv().kv } };
    const declarations: Awaited<ReturnType<Parameters<typeof createManifestTargetedContributionsService>[0]['readCurrentDeclarations']>>['declarations'] = [TRIAGE_MANIFEST, GITHUB_MANIFEST].map(authored => {
      const admitted = ingestPluginManifestV2(authored);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      return { manifest: admitted.manifest, occurrenceId: authored.id,
        sourceCustody: { kind: 'development', registeredRootId: authored.id } };
    });
    const targetedContributions = createManifestTargetedContributionsService({
      readCurrentDeclarations: () => ({ declarations }),
      subscribeToCatalogChanges: () => () => {},
    }).bind({ pluginId: TRIAGE_MANIFEST.id, signal: new AbortController().signal, isCurrent: () => true });

    let plugin: PluginTestkit | undefined;
    function execute<K extends PluginInvocableActionId>(id: K, input: PluginActionInputById[K]):
      Promise<PluginActionResultById[K] | ActionApprovalRequestCreatedResult>;
    function execute<T extends PluginContributionRef>(id: T, input: JsonValue):
      Promise<T extends ActionContract<JsonValue, infer Result> ? Result : JsonValue | void>;
    async function execute(id: string | PluginContributionRef, input: unknown): Promise<unknown> {
      if (typeof id !== 'string') {
        if (id.pluginId !== TRIAGE_MANIFEST.id || !plugin) throw new Error('Unexpected contributed Action');
        return await plugin.invokeAction(id.localId, normalizeStrictJsonValue(input), { surface: 'cli', accountScope: scope });
      }
      switch (id) {
        case 'agents.backends.list':
        case 'session.spawn_new': {
          const result = await executor.execute(id, normalizeStrictJsonValue(input), { surface: 'cli', authority: 'account_automation' });
          if (!result.ok) throw new PluginError({
            code: result.errorCode, message: result.error,
            ...(result.details === undefined ? {} : { details: normalizeStrictJsonValue(result.details) }),
            ...(result.failureCause === undefined ? {} : { failureCause: result.failureCause }),
          });
          return result.result;
        }
        case 'projects.list': return { items: [project], truncated: false };
        case 'tasks.internal.create': return executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent() {}, createId: () => 'issue-task' });
        case 'session.message.send': return { status: 'accepted', localId: 'issue-input' };
        default: throw new Error(`Unexpected host Action ${id}`);
      }
    }

    function executeGet<Input extends JsonValue, Result extends JsonValue | void>(
      operation: AdmittedTargetedOperationExecutionHandle<Input, Result>, input: NoInfer<Input>,
    ): Promise<Result>;
    async function executeGet(operation: AdmittedTargetedOperationExecutionHandle, input: JsonValue): Promise<JsonValue | void> {
      if (operation.identity.role !== 'get') throw new Error('Unexpected GitHub operation');
      expect(TriageGetInputV1Schema.parse(input).localRef).toEqual(localRef);
      return normalizeStrictJsonValue(issue);
    }
    const unusedActionService = async (): Promise<never> => { throw new Error('Unexpected Action service method'); };
    const services = { storage, targetedContributions, actions: {
      execute, executeAdmittedTargetedOperation: executeGet,
      observe: unusedActionService, observeAdmittedTargetedOperation: unusedActionService,
      executeWithExecutionOrigin: unusedActionService, executeAdmittedTargetedOperationWithExecutionOrigin: unusedActionService,
    } } satisfies PluginTestServicesFixture;

    try {
      // Bind the admitted manifests above because the testkit's self-contribution
      // catalog omits descriptors. Qualified Triage calls use this same testkit.
      plugin = await createPluginTestkit({
        manifest: { ...TRIAGE_MANIFEST, contributes: { ...TRIAGE_MANIFEST.contributes, targetedPluginContributions: [] } },
        module: TRIAGE_PLUGIN, services,
      });
      const actionId = TRIAGE_DEFAULT_FIX_ACTION_ID_V1;
      const handoff = TriageSessionHandoffInputV1Schema.parse({
        task: 'fix', configuredActionId: actionId, context: { kind: 'entry', entry },
        evidence: [{ kind: 'entry', entry }], sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'send',
      });
      const start = plugin.invokeAction(TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId, { v: 1, handoff: normalizeStrictJsonValue(handoff) },
        { surface: 'cli', accountScope: scope, caller: { kind: 'automationRun', runId: 'run-fresh', automationId: 'triage',
          cause: { kind: 'manual', invokedAt: 1 } } });
      if (shouldLaunch) {
        expect(await start).toMatchObject({ handoff: { kind: 'sendResult' } });
        expect(launched).toHaveLength(1);
        const [launch] = launched;
        if (!launch) throw new Error('Missing launch');
        expect(launch.directory).not.toBe(root);
        expect(directoriesBefore.has(launch.directory)).toBe(false);
        expect(git('worktree', 'list', '--porcelain').split('\n')).toContain(`worktree ${launch.directory}`);
        const agentTarget = launch.agentTarget ?? (launch.backendTarget && readPersistedBackendTargetRefV2(launch.backendTarget));
        expect(agentTarget).toEqual({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
      } else {
        const refusal: unknown = await start.catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(PluginError);
        expect(refusal).toMatchObject({ code: 'selectionRequired', data: { details: { fields: ['agentChoice'] } } });
        expect(launched).toHaveLength(0);
        expect(git('worktree', 'list', '--porcelain')).toBe(worktreesBefore);
      }
      expect(git('branch', '--show-current').trim()).toBe('main');
      expect(git('rev-parse', 'HEAD').trim()).toBe(originalHead);
      expect(git('status', '--porcelain').trim()).toBe('');
    } finally {
      await plugin?.dispose();
      await runtime.dispose();
      accountFetch.mockRestore();
      homeGet.mockRestore();
      homePost.mockRestore();
      homeRequest.mockRestore();
      homeRpc.mockRestore();
      ordinaryHomeRpc.mockRestore();
      vi.unstubAllEnvs();
      await rm(temp, { recursive: true, force: true });
    }
  });
});
