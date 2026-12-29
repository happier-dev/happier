import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AccountSettingsSchema, admitAgentStartV1, AutomationRunCauseSchema, AutomationTriggerIdSchema, createActionExecutor,
  DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, deriveAutomationOccurrenceKeyV1, FeaturesResponseSchema,
  WorkspaceRefV1Schema } from '@happier-dev/protocol';
import { projectWorkspaceRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { WorkflowRunAcceptedContentV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import axios from 'axios';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PROJECT_TRUST_ROUTE_V1, PROJECT_WORKFLOW_TRUST_PURPOSE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerProjectOpenRpcHandlers } from '@/rpc/handlers/projects/registerProjectOpenRpcHandlers';
import { executeConfiguredFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { createRepositoryWorkflowDefinitions } from '@/session/actions/repositoryWorkflowDefinitions';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { createProjectSetupTrustClient } from '@/workspaces/projectSetup/projectSetupTrust';
import { createProductionWorkflowRunCoordinator } from './production';
import { createRunRepositoryAccounts, requesterToken, RUN_REPOSITORY, startRunRepositoryForge, startRunRepositoryHome } from './runRepository.testkit';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

// This computer's stored identity and sign-in are files outside the behavior under test.
const custody = vi.hoisted(() => ({ installation: null as unknown }));
// Socket.IO is the network Home announces Account changes on; this Home announces none.
const updates = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: updates.io }));
vi.mock('@/daemon/identity/currentMachineInstallation', async original => ({
  ...await original<typeof import('@/daemon/identity/currentMachineInstallation')>(),
  readCurrentMachineInstallation: async () => custody.installation,
}));
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(),
  readStoredCredentials: async () => custody.installation ? { token: 'custodian-token', encryption: null } : null }));

const { machineId, homeId, installationId, branch, service, app, appToken } = RUN_REPOSITORY;
const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
const workflowPath = '.happier/workflows/nightly.yaml';
const workflow = `repo:${workflowPath}`;
let releaseHome = () => {};

/** One enrolled computer of a Machine Pool, claiming the Runs that a guest's schedule or event trigger starts. */
async function createPoolComputer(input: Readonly<{ startedBy: 'schedule' | 'event' | 'preset'; choice?: object; guestAccounts?: readonly string[];
  forgeAccepts?: string; refuse?: string; checkoutWorkflow?: true }>) {
  const root = await realpath(await createTempDir('scheduled-pool-repository-'));
  onTestFinished(() => removeTempDir(root));
  const homeFolder = join(root, 'home');
  await mkdir(homeFolder);
  await writeFile(join(homeFolder, 'sentinel.txt'), 'home folder\n');
  vi.stubEnv('HOME', homeFolder);
  await writeFile(join(root, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'));
  const rows = createProjectAccountRowsHttpBoundary([]);
  const home = await startRunRepositoryHome({ mode: 'plain', ...(input.refuse ? { refuse: input.refuse } : {}),
    answer: async ({ method, path, body }) => {
      if (method === 'GET' && path.startsWith('/v1/features')) return { status: 200, data: FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: homeId } } }) };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'guest' } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1 } };
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: MachinePublishedRowV1Schema.parse({
        id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId,
        access: { custodian: { accountId: 'custodian', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } }) } };
      return path.includes('/project') && method === 'POST' ? await rows(path, body) : undefined;
    } });
  bindApiSessionSocketMock(updates.io, createApiSessionSocketStub());
  releaseHome = publishServerHttpRuntimeOrigin(home.url, 'https');
  await seedTestServerProfile({ id: configuration.activeServerId, serverUrl: home.url, homeId });
  const forge = await startRunRepositoryForge(input.forgeAccepts);
  const usedByOwner: string[] = [];
  const usedByGuest: string[] = [];
  const plugins = await createAdmittedPluginRuntimeFixture({ happyHomeDir: root, controller: pluginReloadController,
    runtimeOptions: { pluginIds: [...RUN_REPOSITORY.pluginIds], connectedAccounts: createRunRepositoryAccounts(['own-default'], usedByOwner) } });
  onTestFinished(plugins.dispose);
  custody.installation = home.installation;

  // The installed receiver: real RPC admission and the real Project Open. Its owner lets Agents work as this computer's user.
  const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain',
    authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId,
      resolveCustodianAccountId: async () => 'custodian', resolveInstallationId: () => installationId,
      verifyMachineAdmission: async () => true }) });
  registerProjectOpenRpcHandlers(rpc, { serverId: homeId, machineId, runtime: { serverId: homeId, machineId, serverHttpBaseUrl: home.url,
    accountId: 'custodian', readAgentIsolation: () => ({ enabled: false }),
    prepareRequesterCredentials: async () => ({ connectedAccounts: createRunRepositoryAccounts(input.guestAccounts ?? [], usedByGuest), dispose: async () => {} }),
    readCredentials: async () => { throw new Error('Project Open used the installed Account'); } } });
  const credentials = { token: requesterToken('guest'), encryption: null, credentialProvenance: 'stored_session' as const };
  const attribution = { serverId: configuration.activeServerId, accountId: 'guest', machineId, installationId };
  const actions = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] } });
  const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
  const checkout = WorkspaceRefV1Schema.parse({ v: 1, id: 'guest-checkout', serverId: homeId, machineId,
    rootPath: forge.sourceRepositoryPath, createdAtMs: 1 });
  const { projectKey } = projectWorkspaceRefV1(checkout);
  const sourceCheckout = { projectKey, workspace: workspaceAddressFromRefV2(checkout) };
  const trustProject = { serverId: homeId, projectId: projectKey };
  const trust = createProjectSetupTrustClient({ credentials, serverHttpBaseUrl: home.url });
  if (input.checkoutWorkflow) {
    let record: { revision: number; content: unknown } | undefined;
    const networkPost = axios.post.bind(axios);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      if (!String(url).startsWith(`${home.url}${PROJECT_TRUST_ROUTE_V1}/`)) return networkPost(url, body, options);
      expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      if (String(url).endsWith('/read')) return { status: 200, data: record
        ? { status: 'present', ...record } : { status: 'absent' } };
      record = { revision: (record?.revision ?? 0) + 1, content: body.content };
      return { status: 200, data: { status: 'updated', revision: record.revision, cursor: record.revision } };
    });
    await mkdir(join(checkout.rootPath, '.happier/workflows'), { recursive: true });
  }
  const openRepository = (author: 'present_user' | 'agent' | 'schedule') =>
    createRepositoryWorkflowDefinitions({
      context: { surface: author === 'agent' ? 'agent' : 'cli',
        authority: author === 'present_user' ? 'present_user' : 'account_automation' },
      project: trustProject, rootPath: checkout.rootPath, trust, checkout: sourceCheckout,
      executeFilesystem: ({ actionId, input, context }) => executeConfiguredFilesystemEffect({
        workingDirectory: checkout.rootPath, accessPolicy: { kind: 'restrictedRoots', roots: [checkout.rootPath] },
      }, { actionId, input }, context.signal),
    });
  const edit = (author: 'present_user' | 'agent', expectedHash: string | null, marker: string) => {
    // JSON is a YAML subset. The normal Repository Workflow save still parses and writes the document.
    const yaml = JSON.stringify({ kind: 'happier.workflow', version: 1, definition: { version: 1, inputs: [], blocks: [{
      kind: 'code', id: 'marker', input: [], code: `
        const { writeFile } = await import('node:fs/promises');
        await writeFile('nightly-marker.txt', ${JSON.stringify(marker)});
        return { outcome: 'continue' };
      `,
    }] } });
    return openRepository(author).update({ workflow, expectedHash, yaml });
  };

  const directPreset = input.startedBy === 'preset';
  const childId = randomUUID();
  const readParentMarker = { kind: 'code' as const, id: 'same-folder', input: [], code: `
    const { copyFile } = await import('node:fs/promises');
    await copyFile('first-step.txt', 'second-step.txt');
    return { outcome: 'continue' };
  ` };

  return { forge, usedByOwner, usedByGuest, home, homeFolder, checkout, edit, approve: async (digest: string) =>
    trust.approveReviewedEffect({ purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
      snapshot: await trust.readWorkflowTrust(trustProject), reviewedDigestsByPath: { [workflowPath]: digest }, authority: 'present_user' }),
  tick: async (occurredAt: number, checkoutRefusal?: "workspace_conflict") => {
    const runId = randomUUID();
    const event = { v: 1, kind: 'pluginEvent', eventRef: { pluginId: 'com.acme.github', localId: 'issue-opened-v1' },
      sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631', occurrenceId: `issue-${occurredAt}`, occurredAt,
      payload: { action: 'opened', issue: { number: 42 } } } as const;
    const byEvent = input.startedBy === 'event';
    const cause = AutomationRunCauseSchema.parse(directPreset ? { kind: 'manual', invokedAt: occurredAt } : { kind: 'trigger', triggerId, triggerRevision: 1, occurredAt,
      ...(byEvent ? { triggerKind: 'pluginEvent', evidence: { eventRef: event.eventRef, sourceSelectorId: event.sourceSelectorId } }
        : { triggerKind: 'schedule', evidence: { scheduledFor: occurredAt } }),
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: byEvent ? event : { v: 1, kind: 'schedule', scheduledFor: occurredAt } }) });
    const storage = createWorkflowRunStorageTestkit({ runId, accountId: 'guest', machineId,
      origin: { kind: 'automation', automationId: 'nightly', cause } });
    const requester = createWorkflowRunMachineTransport({ runId, credentials, requesterWorkAttributionV1: attribution,
      isCurrent: async () => true,
      boundary: { serverId: configuration.activeServerId, serverHttpBaseUrl: home.url, happyHomeDir: root, getObservedServerIdentityId: () => homeId },
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'custodian', machineId, installationId, role: 'use', encryptionMode: 'plain' },
      transport: { machineId, invoke: (method, request, options) => rpc.invokeLocal(method, request, options) } });
    try {
      const outcome = await createProductionWorkflowRunCoordinator({
        token: credentials.token, accountId: 'guest', machineId, storage,
        resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
        isAcceptedAuthorizationCurrent: async () => true,
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        resolveMaterializationHost: async ({ runId, workDepth, directory }) => ({
          effects: {
            resolveTargetAvailability: async () => true,
            ...(directPreset ? { readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId
              ? { sourceKey: childId, definition: { version: 1, inputs: [], blocks: [readParentMarker] } } : null } : {}),
          },
          admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
            caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId, directory },
            ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling }),
        }),
        openTriggeredRepository: requester.invokeProjectFilesSource,
        ...(input.checkoutWorkflow ? { resolveCurrentWorkspaceRefs: async () => [checkout],
          readRepositoryWorkflow: async ({ workflow, project }) => {
            expect(project).toMatchObject({ machineId, directory: checkout.rootPath, workspaceRefId: checkout.id });
            if (checkoutRefusal) throw Object.assign(new Error(checkoutRefusal), {
              code: 'target_unavailable', details: { reason: checkoutRefusal },
            });
            return await openRepository('schedule').get(workflow);
          } } : {}),
        execution: {
          credentials, serverId: configuration.activeServerId, serverIdentityId: homeId,
          machineAdmissionTransport: async () => { throw new Error('unexpected Machine input RPC'); },
          resolveExistingSessionConversation: async () => { throw new Error('unexpected existing Session'); },
          detachedRun: { actionExecutor: createActionExecutor({}), buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
          sessionInput: { enqueue: async () => { throw new Error('unexpected Session input'); }, observe: async () => { throw new Error('unexpected Session input'); } },
          sessionStartup: async () => { throw new Error('unexpected Session'); },
          action: { executor: createActionExecutor({ readActionsSettings: () => actions }),
            buildContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
            observeRun: async () => { throw new Error('unexpected child Run'); } },
        },
        onCommittedTransition: () => {},
      })({ runId, attempt: 1, expectedRevision: 0, accountCurrentness, automationId: 'nightly', automationCause: cause, causeWorkDepth: 0,
        ...(byEvent ? { automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: event }) } : {}),
        ...(input.checkoutWorkflow ? { workflowDefinitionId: workflow } : {}),
        definitionEnvelope: JSON.stringify({ t: 'plain', v: input.checkoutWorkflow ? {
          executionTarget: { kind: 'session' },
          workspace: { directory: checkout.rootPath, workspaceRefId: checkout.id },
          workflowTarget: { workflowDefinitionId: workflow, owner: null },
        } : {
          executionTarget: { kind: 'session' },
          workspace: { directory: '~', sessionPlacement: {
            ...(directPreset ? { kind: 'preset', homeId, presetId: 'repository-preset' }
              : { kind: 'pool', homeId, poolId: '64c30260-70d7-4144-9065-e6adead71f0f' }),
            projectFiles: { kind: 'git_clone', source: RUN_REPOSITORY.source, branch, ...input.choice },
          } },
          inlineDefinition: { version: 1, inputs: [], blocks: [
            { kind: 'code', id: 'read-marker', input: [], code: `
              const { copyFile } = await import('node:fs/promises');
              await copyFile('sentinel.txt', 'first-step.txt');
              return { outcome: 'continue' };
            ` },
            directPreset ? { kind: 'workflow', id: 'child-workflow', workflowRef: childId, input: {} } : readParentMarker,
          ] },
        } }) });
      const envelope = storage.acceptedEnvelope();
      const accepted = envelope ? WorkflowRunAcceptedContentV1Schema.parse(JSON.parse(envelope).v.content) : undefined;
      return { outcome, rows: storage.rows(), target: accepted?.workspaceTarget, source: accepted?.source };
    } finally { await requester.dispose(); }
  } };
}

afterEach(() => {
  releaseHome(); custody.installation = null;
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests(); withdrawActiveProjectAccountRowsSnapshot();
});

describe.skipIf(process.platform === 'win32')('a schedule that reads the Workflow in a chosen checkout', { timeout: 120_000 }, () => {
  it('runs the requester’s saved file and refuses later bytes until the requester approves them', async () => {
    const computer = await createPoolComputer({ startedBy: 'schedule', checkoutWorkflow: true });
    const marker = join(computer.checkout.rootPath, 'nightly-marker.txt');
    const authored = await computer.edit('present_user', null, 'person');
    expect(authored.consent).toBe('trusted');
    const first = await computer.tick(1_000);
    expect(first.outcome).toMatchObject({ state: 'succeeded' });
    expect(first.target?.project.directory).toBe(computer.checkout.rootPath);
    expect(first.source).toEqual({ kind: 'repo', workflow, digest: authored.digest, branch,
      checkout: { projectKey: projectWorkspaceRefV1(computer.checkout).projectKey, workspace: workspaceAddressFromRefV2(computer.checkout) } });
    await expect(readFile(marker, 'utf8')).resolves.toBe('person');

    const changed = await computer.edit('agent', authored.digest, 'agent');
    expect(changed.consent).toBe('changed_since_approved');
    const second = await computer.tick(2_000);
    expect(second.outcome).toMatchObject({ state: 'failed', reason: 'approval_required', admission: 'refused' });
    expect(second.target).toBeUndefined();
    expect(second.rows).toHaveLength(0);
    await expect(readFile(marker, 'utf8')).resolves.toBe('person');

    await expect(computer.approve(changed.digest)).resolves.toMatchObject({ status: 'updated' });
    expect((await computer.tick(3_000)).outcome).toMatchObject({ state: 'succeeded' });
    await expect(readFile(marker, 'utf8')).resolves.toBe('agent');

    await rm(join(computer.checkout.rootPath, workflowPath));
    const missing = await computer.tick(4_000);
    expect(missing.outcome).toMatchObject({ state: 'failed', reason: 'source_unavailable', admission: 'refused' });
    expect(missing.rows).toHaveLength(0);

    await mkdir(join(computer.checkout.rootPath, workflowPath));
    const unreadable = await computer.tick(5_000);
    expect(unreadable.outcome).toMatchObject({ state: 'failed', reason: 'source_unavailable', admission: 'refused' });
    expect(unreadable.rows).toHaveLength(0);

    const conflicted = await computer.tick(6_000, 'workspace_conflict');
    expect(conflicted.outcome).toMatchObject({ state: 'failed', reason: 'target_unavailable', admission: 'refused',
      targetUnavailableReason: 'workspace_conflict' });
    expect(conflicted.rows).toHaveLength(0);
    await expect(readFile(marker, 'utf8')).resolves.toBe('agent');
  });
});

describe.skipIf(process.platform === 'win32').each(['schedule', 'event'] as const)('a Run that a trigger starts on a computer of a Machine Pool (%s)', { timeout: 120_000 }, startedBy => {
  it('starts in its saved repository and branch, and the next Run in that branch as it then is', async () => {
    const computer = await createPoolComputer({ startedBy });
    const first = await computer.tick(1_000);
    expect(first.outcome, JSON.stringify(first)).toMatchObject({ state: 'succeeded' });
    const directory = first.target!.project.directory;
    expect(await readFile(join(directory, 'second-step.txt'), 'utf8')).toBe('selected branch\n');
    // Every step and a resumed Run go on in this one checkout; none of them makes its own.
    expect(first.target!.projectFiles).toEqual({ kind: 'none' });
    expect(await readFile(join(computer.homeFolder, 'sentinel.txt'), 'utf8')).toBe('home folder\n');

    const { sourceRepositoryPath, bareRepositoryPath } = computer.forge;
    await writeFile(join(sourceRepositoryPath, 'sentinel.txt'), 'newer commit\n');
    runGit(sourceRepositoryPath, ['commit', '-am', 'newer']);
    runGit(sourceRepositoryPath, ['push', bareRepositoryPath, branch]);
    const second = await computer.tick(2_000);
    expect(second.outcome, JSON.stringify(second)).toMatchObject({ state: 'succeeded' });
    expect(second.target!.project.directory).not.toBe(directory);
    expect(await readFile(join(second.target!.project.directory, 'second-step.txt'), 'utf8')).toBe('newer commit\n');
    expect(await readFile(join(directory, 'second-step.txt'), 'utf8')).toBe('selected branch\n');
    expect(computer.usedByOwner).toEqual([]);
  });

  it('opens a private repository with the requester’s own account, never the computer owner’s', async () => {
    const computer = await createPoolComputer({ startedBy, guestAccounts: ['guest-default'], forgeAccepts: 'token-guest-default' });
    const run = await computer.tick(1_000);
    expect(run.outcome, JSON.stringify(run)).toMatchObject({ state: 'succeeded' });
    expect(await readFile(join(run.target!.project.directory, 'second-step.txt'), 'utf8')).toBe('selected branch\n');
    expect([...new Set(computer.usedByGuest)]).toEqual(['guest-default']);
    expect(computer.usedByOwner).toEqual([]);
  });

  it('opens the repository with the saved GitHub App, admitted for the requester', async () => {
    const computer = await createPoolComputer({ startedBy, choice: { gitHubApp: app }, forgeAccepts: appToken });
    const run = await computer.tick(1_000);
    expect(run.outcome, JSON.stringify(run)).toMatchObject({ state: 'succeeded' });
    expect(await readFile(join(run.target!.project.directory, 'second-step.txt'), 'utf8')).toBe('selected branch\n');
    expect(computer.home.issuedFor).toEqual(['guest']);
    expect(computer.usedByOwner).toEqual([]);
  });

  it.each([
    ['a GitHub App the requester can no longer use', { gitHubApp: app }, 'github_account_access_required'],
    ['a connected account of the computer’s owner', { gitAccount: { service, accountId: 'own-default' } }, 'REMOTE_AUTH_REQUIRED'],
  ])('does not start any step with %s', async (_choice, choice, reason) => {
    const computer = await createPoolComputer({ startedBy, choice, forgeAccepts: 'token-own-default', refuse: 'github_account_access_required' });
    const refused = await computer.tick(1_000);
    expect(refused.outcome, JSON.stringify(refused)).toMatchObject({ state: 'failed', admission: 'refused', reason });
    expect(refused.rows).toEqual([]);
    expect(computer.usedByOwner).toEqual([]);
  });
});

it.skipIf(process.platform === 'win32')('shares the direct Preset repository between Code and its child Workflow', { timeout: 120_000 }, async () => {
  const computer = await createPoolComputer({ startedBy: 'preset' });
  const run = await computer.tick(1_000);

  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ state: 'succeeded' });
  const directory = run.target!.project.directory;
  await expect(readFile(join(directory, 'second-step.txt'), 'utf8')).resolves.toBe('selected branch\n');
  expect(run.target).toMatchObject({
    projectFiles: { kind: 'none' },
    sessionPlacement: { kind: 'machine', projectFiles: { kind: 'none' } },
  });
  expect(computer.usedByOwner).toEqual([]);
});
