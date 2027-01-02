import { randomUUID } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1, WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { getRandomBytes } from '@/api/encryption';
import { createCliAccountScopedCryptoMaterialSnapshot } from '@/auth/accountScopedCryptoMaterial';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AccountSettingsSchema, ActionIdSchema, admitAgentStartV1, AutomationRunCauseSchema, AutomationTriggerIdSchema, createActionExecutor, createWorkflowAccountRunActionOwner,
  DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, deriveAutomationOccurrenceKeyV1, FeaturesResponseSchema, getActionSpec,
  WorkspaceRefV1Schema } from '@happier-dev/protocol';
import { projectWorkspaceRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { WorkflowRunAcceptedContentV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import axios from 'axios';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ACTION_INVOKE_ACTION_ID_V1, SCM_REMOTE_PUSH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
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
import { buildAutomationPluginEventOccurrenceEvidenceV1, type AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationEventAdmitInputV1Schema, AutomationEventSourcesListInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { createGithubAutomationEventCheckpointedPullObserver } from '../../../../../packages/plugins/scm-github/src/observations/githubAutomationEventObserver';
import type { GithubAutomationEventCheckpointRowV1 } from '../../../../../packages/plugins/scm-github/src/observations/githubAutomationEventCheckpoint';
import { GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID, GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { normalizeGithubWebhookDelivery } from '../../../../../packages/plugins/scm-github/src/observations/githubWebhookNormalization';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '../../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import type { Fastify } from '../../../../server/sources/app/api/types';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerProjectTrustRoutes } from '../../../../server/sources/app/projects/trust/registerProjectTrustRoutes';
import { db } from '../../../../server/sources/storage/db';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createProductionWorkflowRunCoordinator } from './production';
import { isWorkflowStepOfOwner } from './workflowActionAdmission';
import { projectCliAccountCallerContext } from '@/session/actions/createCliActionDeps';
import { createWorkflowPullRequestPublisher, workflowRunFollowUpActionExecution } from './workflowPullRequestPublisher';
import { createWorkflowPullRequestPublicationTestkit } from './workflowPullRequestPublication.testkit';
import { GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { stateInput } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubMutation.test-support';
import { GITHUB_PULL_REQUEST_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { buildWorkflowActionContext } from './workflowActionContext';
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
const selectorId = AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631');
const workflowPath = '.happier/workflows/nightly.yaml';
const workflow = `repo:${workflowPath}`;
const testPath = '.happier/workflows/pr-test.yaml';
const testRef = `repo:${testPath}`;

function pullRequestOccurrence(occurredAt: number, head: string, base: string | null, fork = false,
  publication = false, mergeCommitSha?: string) {
  const repository = publication ? GITHUB_REPOSITORY_RESPONSE : { id: 77, full_name: 'octocat/selected' };
  const delivery = normalizeGithubWebhookDelivery({ eventType: 'pull_request', providerDeliveryId: `pr-${occurredAt}`,
    receivedAtMs: occurredAt, rawBody: new TextEncoder().encode(JSON.stringify({
      action: mergeCommitSha ? 'closed' : 'opened', repository, pull_request: {
        id: occurredAt, number: publication ? GITHUB_PULL_REQUEST_RESPONSE.number : occurredAt, title: 'Update the project',
        merged: mergeCommitSha !== undefined, merge_commit_sha: mergeCommitSha, merged_at: mergeCommitSha ? '2026-08-10T12:06:06Z' : undefined,
        created_at: '2026-08-10T12:05:06Z',
        user: { id: 101, login: 'contributor', type: 'User' },
        head: { sha: head, ref: 'review', repo: fork ? { id: 88, full_name: 'contributor/selected' } : repository },
        base: { ...(base === null ? {} : { sha: base }), ref: 'main', repo: repository },
      },
    })) });
  const observation = delivery.automationEvents.find(row => row.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle);
  if (!observation) throw new Error('Expected the forge lifecycle observation');
  return { v: 1 as const, kind: 'pluginEvent' as const, eventRef: observation.eventRef, occurredAt,
    occurrenceId: observation.occurrenceId, payload: observation.payload,
    sourceSelectorId: selectorId };
}
/** Stand in for GitHub HTTP and the Home that stores and delivers the observer's admitted events. */
function createForkPollingFixture(base: string) {
  const repository = { id: 77, full_name: 'octocat/selected' };
  const pluginId = 'happier.scm.forge.github';
  const selector = selectorId;
  const materialization = { pluginId, machineId, materializationId: 'github-observer' };
  const defineContribution = (kind: string, id: string) => ({ id, qualifiedId: `${pluginId}/${kind}/${id}` });
  const contribution = defineContribution('backgroundServices', GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID);
  const source = { automationId: 'nightly', triggerId, triggerRevision: 1,
    eventRef: { pluginId, localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle },
    sourceInstanceId: 'github:repository:77', sourceSelectorId: selector, sourceContractVersion: 1,
    sourceConfig: { v: 1, repository: { v: 1, repositoryId: '77', owner: 'octocat', name: 'selected', nameWithOwner: repository.full_name },
      credentialRef: { service: { pluginId, localId: 'github-account' }, accountId: 'stub' } },
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
    filter: null, maximumObservationAgeMs: null };
  let now = 1_000;
  let head: string | null = null;
  let opened: string | null = null;
  let row: { rowId: string; revision: number; value: GithubAutomationEventCheckpointRowV1 } | null = null;
  const evidence: AutomationPluginEventOccurrenceEvidenceV1[] = [];
  const observer = createGithubAutomationEventCheckpointedPullObserver({ now: () => now });
  const person = { id: 101, login: 'contributor', type: 'User' };
  const pull = (sha: string) => ({
    id: 455, number: 33, state: 'open', draft: false, user: person, updated_at: new Date(now - 1).toISOString(),
    head: { sha, ref: 'review', repo: { id: 88, full_name: 'contributor/selected' } },
    base: { sha: base, ref: 'main', repo: repository },
  });
  const collection = {
    get: async () => row,
    query: async () => ({ rows: row ? [row] : [], changeCursor: 0 }),
    put: async (value: GithubAutomationEventCheckpointRowV1, options: { expectedRevision: number | 'absent' }) => {
      expect(options.expectedRevision).toEqual(row?.revision ?? 'absent');
      return row = { rowId: value.id, revision: (row?.revision ?? 0) + 1, value };
    },
  };
  const context = {
    plugin: { id: pluginId, version: '0.0.0' }, contribution, surface: 'background', materialization,
    signal: new AbortController().signal,
    services: {
      events: { host: { subscribe: () => ({ dispose() {} }) } },
      connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { Authorization: 'Bearer fixture' } }) },
      storage: { account: { collection: () => collection } },
      http: createPluginHttpFixture({ async request({ url, headers }) {
        const path = new URL(url).pathname;
        const response = (value: unknown, etag?: string) => ({
          status: 200, headers: Object.fromEntries(etag ? [['etag', etag]] : []), body: new TextEncoder().encode(JSON.stringify(value)),
        });
        if (path === '/repos/octocat/selected/pulls') return response(head === null ? [] : [pull(head)]);
        expect(path).toBe('/repos/octocat/selected/events');
        const etag = opened ? 'opened' : 'empty';
        if (headers?.['If-None-Match'] === etag) return { status: 304, headers: {}, body: new Uint8Array() };
        return response(opened === null ? [] : [{
          id: '108', type: 'PullRequestEvent', created_at: new Date(now - 1).toISOString(),
          repo: { id: 77, name: repository.full_name }, actor: person,
          payload: { action: 'opened', pull_request: pull(opened) },
        }], etag);
      } }),
      actions: { async execute(action: unknown, input: unknown) {
        if (action === 'automation.event.sources.list') {
          return AutomationEventSourcesListInputV1Schema.parse(input).knownRevision === '1'
            ? { kind: 'unchanged', revision: '1' } : { kind: 'page', revision: '1', nextCursor: null, definitions: [source] };
        }
        if (action === 'automation.event.source.status.report') return {};
        if (action === 'automation.event.admit') {
          const { eventRef, occurrenceId, occurredAt, payload } = AutomationEventAdmitInputV1Schema.parse(input);
          evidence.push(buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, occurrenceId, occurredAt, payload, sourceSelectorId: selector }));
          return { results: [{ kind: 'admitted', runId: randomUUID(), checkpointSafe: true }] };
        }
        expect(action).toEqual({ pluginId, localId: GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID });
        return await observer.runSourceAttempt(input, {
          ...context, surface: 'plugin', invokedAtMs: now,
          contribution: defineContribution('actions', GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID),
          caller: { kind: 'plugin', pluginId, contribution, originSurface: 'background', materialization,
            occurrenceId: 'observe-fork', sourceCustody: { kind: 'managed', immutableGenerationId: 'test', installSource: 'npm' } },
        } as unknown as PluginInvocationContext);
      } },
    },
  } as unknown as BackgroundServiceContext;
  return { evidence, async poll(nextHead: string | null) {
    if (head === null) opened = nextHead;
    head = nextHead;
    await observer.runCycle(context);
    now += 60_000;
  } };
}

let releaseHome = () => {};

/** One enrolled computer of a Machine Pool, claiming the Runs that a guest's schedule or event trigger starts. */
async function createPoolComputer(input: Readonly<{ startedBy: 'schedule' | 'event' | 'preset' | 'runNow'; choice?: object; guestAccounts?: readonly string[];
  forgeAccepts?: string; refuse?: string; checkoutWorkflow?: true; inlineInCheckout?: true;
  encrypted?: true; realProjectTrust?: true; ownerComputer?: boolean; askBrowser?: boolean; triggerAsks?: boolean;
  exerciseCodeApproval?: boolean; revokeOnBrowserOpen?: string; publication?: ReturnType<typeof createWorkflowPullRequestPublisher>;
  deletedProfile?: boolean;
  githubPrepare?: ReturnType<typeof createActionExecutor>['prepare'] }>) {
  const root = await realpath(await createTempDir('scheduled-pool-repository-'));
  onTestFinished(() => removeTempDir(root));
  const homeFolder = join(root, 'home');
  await mkdir(homeFolder);
  await writeFile(join(homeFolder, 'sentinel.txt'), 'home folder\n');
  vi.stubEnv('HOME', homeFolder);
  await writeFile(join(root, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'));
  const machineKey = new Uint8Array(32).fill(7);
  const contentRoot = new Uint8Array(32).fill(9);
  const credentials = { token: requesterToken('guest'), credentialProvenance: 'stored_session' as const,
    encryption: input.encrypted ? { type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot } : null };
  const material = input.encrypted ? createCliAccountScopedCryptoMaterialSnapshot(credentials) : null;
  if (input.encrypted && !material?.contentPublicKeyFingerprint) throw new Error('Expected the Account key snapshot');
  const recipientPublicKey = material ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
  const resolveAccountEncryption = async () => ({ kind: 'available' as const,
    ...material?.contentPublicKeyFingerprint ? { material, witness: { mode: 'e2ee' as const, version: 1,
      contentKeyFingerprint: material.contentPublicKeyFingerprint } } : { witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } },
  });
  const { witness: accountCurrentness } = await resolveAccountEncryption();
  const writePolicy = admitAccountWritePolicy({ mode: accountCurrentness.mode, accountScopedWriteV2At: null });
  const seal = (kind: 'automation_template_payload' | 'automation_trigger_evidence', payload: unknown) =>
    JSON.stringify(material
      ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy, kind, material: material.material, payload, randomBytes: getRandomBytes }) }
      : { t: 'plain', v: payload });
  const rows = createProjectAccountRowsHttpBoundary([]);
  const mode = input.encrypted ? 'e2ee' : 'plain';
  const custodianAccountId = input.ownerComputer ? 'guest' : 'custodian';
  const home = await startRunRepositoryHome({ mode,
    ...(material ? { contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) } : {}), ...(input.refuse ? { refuse: input.refuse } : {}),
    answer: async ({ method, path, body }) => {
      if (method === 'GET' && path.startsWith('/v1/features')) return { status: 200, data: FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: homeId } } }) };
      if (method === 'GET' && path.startsWith('/v1/artifacts/deleted-profile')) return { status: 404, data: {} };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'guest' } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1 } };
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: MachinePublishedRowV1Schema.parse({
        id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId,
        access: { custodian: { accountId: custodianAccountId, displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } }) } };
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
    prepareRequesterCredentials: async account => {
      expect(account.authorization.binding.accountId).toBe('guest');
      const connectedAccounts = createRunRepositoryAccounts(input.guestAccounts ?? [], usedByGuest);
      return { connectedAccounts, prepareConnectedAccountOperationSelection: connectedAccounts.prepareOperationSelection,
        dispose: async () => {} };
    },
    readCredentials: async () => { throw new Error('Project Open used the installed Account'); } } });
  const attribution = { serverId: configuration.activeServerId, accountId: 'guest', machineId, installationId };
  const actions = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: input.exerciseCodeApproval ? {} : { 'machines.command.run': ['cli', 'agent'] },
    ...(input.askBrowser ? { actions: { [BROWSER_VIEW_OPEN_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } } } : {}) });
  const scmDispatches: string[] = [];
  const browserCommands: Array<ReturnType<typeof BrowserOpenViewCommandV1Schema.parse>> = [];
  const checkout = WorkspaceRefV1Schema.parse({ v: 1, id: 'guest-checkout', serverId: homeId, machineId,
    rootPath: forge.sourceRepositoryPath, createdAtMs: 1 });
  const { projectKey } = projectWorkspaceRefV1(checkout);
  const sourceCheckout = { projectKey, workspace: workspaceAddressFromRefV2(checkout) };
  const trustProject = { serverId: homeId, projectId: projectKey };
  const trust = createProjectSetupTrustClient({ credentials, serverHttpBaseUrl: home.url });
  if (input.realProjectTrust) {
    const database = await createLightSqliteHarness({ tempDirPrefix: 'workflow-pr-trust-' });
    onTestFinished(database.close);
    await db.account.create({ data: { id: 'guest', encryptionMode: mode,
      ...(input.encrypted ? createSignedAccountContentBinding(credentials.encryption?.publicKey) : {}) } });
    const app = createAuthenticatedTestApp() as Fastify;
    registerProjectTrustRoutes(app);
    onTestFinished(() => app.close());
    const networkPost = axios.post.bind(axios);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      if (!String(url).startsWith(`${home.url}${PROJECT_TRUST_ROUTE_V1}/`)) return networkPost(url, body, options);
      expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      const result = await app.inject({ method: 'POST', url: String(url).slice(home.url.length),
        headers: { 'content-type': 'application/json', 'x-test-user-id': 'guest' }, payload: JSON.stringify(body) });
      return { status: result.statusCode, data: result.json() };
    });
  } else if (input.checkoutWorkflow) {
    let record: { revision: number; content: unknown } | undefined;
    const networkPost = axios.post.bind(axios);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      if (!String(url).startsWith(`${home.url}${PROJECT_TRUST_ROUTE_V1}/`)) return networkPost(url, body, options);
      expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      if (String(url).endsWith('/read')) return { status: 200, data: record
        ? (record.content === null ? { status: 'deleted', revision: record.revision } : { status: 'present', ...record })
        : { status: 'absent' } };
      record = { revision: (record?.revision ?? 0) + 1, content: (body as { content: unknown }).content };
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
  const edit = (author: 'present_user' | 'agent', expectedHash: string | null, marker: string, options?: {
    workflow?: string; call?: string; readCheckout?: boolean; purpose?: WorkflowDefinitionV1['purpose']; savedFrom?: WorkflowDefinitionV1['savedFrom']; inputs?: WorkflowDefinitionV1['inputs']; blocks?: WorkflowDefinitionV1['blocks'];
  }) => {
    // JSON is a YAML subset. The normal Repository Workflow save still parses and writes the document.
    const yaml = JSON.stringify({ kind: 'happier.workflow', version: 1, definition: { version: 1, purpose: options?.purpose, savedFrom: options?.savedFrom, inputs: options?.inputs ?? [], blocks: options?.blocks ?? (options?.call
      ? [{ kind: 'workflow', id: 'pr-test', workflowRef: options.call, input: {} }]
      : [{ kind: 'code', id: 'marker', input: [], code: `
        const { readFile, writeFile } = await import('node:fs/promises');
        await writeFile('nightly-marker.txt', ${JSON.stringify(marker)}${options?.readCheckout ? " + ':' + (await readFile('pr-head.txt', 'utf8'))" : ''});
        return { outcome: 'continue' };
      ` }]) } });
    return openRepository(author).update({ workflow: options?.workflow ?? workflow, expectedHash, yaml });
  };

  const directPreset = input.startedBy === 'preset';
  const childId = randomUUID();
  const readParentMarker = { kind: 'code' as const, id: 'same-folder', input: [], code: `
    const { copyFile } = await import('node:fs/promises');
    await copyFile('first-step.txt', 'second-step.txt');
    return { outcome: 'continue' };
  ` };

  return { forge, usedByOwner, usedByGuest, home, homeFolder, checkout, edit, browserCommands, scmDispatches, get openedViews() { return browserCommands.map(command => command.commandId); },
  readWorkingSuite: () => openRepository('schedule').get(workflow),
  exerciseProjectRevocation: async () => {
    const otherProject = { ...trustProject, projectId: 'other-project' };
    expect(await trust.list(trustProject)).toEqual([
      { project: trustProject, purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1, revision: expect.any(Number) },
    ]);
    const before = await trust.readWorkflowTrust(trustProject);
    const other = await trust.approveReviewedEffect({ purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
      snapshot: await trust.readWorkflowTrust(otherProject), reviewedDigestsByPath: before.digestsByPath, authority: 'present_user' });
    expect(other.status).toBe('updated');
    expect(await trust.revoke({ project: trustProject })).toMatchObject({ status: 'updated' });
    expect(await trust.list(trustProject)).toEqual([]);
    expect(await trust.readWorkflowTrust(otherProject)).toMatchObject({ digestsByPath: before.digestsByPath });
  },
  approve: async (digest: string) =>
    trust.approveReviewedEffect({ purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
      snapshot: await trust.readWorkflowTrust(trustProject), reviewedDigestsByPath: { [workflowPath]: digest }, authority: 'present_user' }),
  tick: async (occurredAt: number, checkoutRefusal?: "workspace_conflict",
    pr?: ReturnType<typeof pullRequestOccurrence> | AutomationPluginEventOccurrenceEvidenceV1, approve?: (waiting: unknown) => void, asSchedule = false,
    priorCheckout?: 'same_project' | 'different_project') => {
    const authoredCheckout = priorCheckout ? WorkspaceRefV1Schema.parse({
      v: 1, id: 'original-checkout', serverId: homeId, machineId: 'original-machine',
      rootPath: join(root, 'original-checkout'), createdAtMs: 1,
      projectKey: priorCheckout === 'same_project' ? projectKey : 'another-project',
    }) : checkout;
    const runId = randomUUID();
    const event = buildAutomationPluginEventOccurrenceEvidenceV1(pr ?? { eventRef: { pluginId: 'com.acme.github', localId: 'issue-opened-v1' },
      sourceSelectorId: selectorId, occurrenceId: `issue-${occurredAt}`, occurredAt,
      payload: { action: 'opened', issue: { number: 42 } } });
    const byEvent = input.startedBy === 'event' && !asSchedule;
    const cause = AutomationRunCauseSchema.parse(directPreset || input.startedBy === 'runNow' ? { kind: 'manual', invokedAt: occurredAt } : { kind: 'trigger', triggerId, triggerRevision: 1, occurredAt,
      ...(byEvent ? { triggerKind: 'pluginEvent', evidence: { eventRef: event.eventRef, sourceSelectorId: event.sourceSelectorId } }
        : { triggerKind: 'schedule', evidence: { scheduledFor: occurredAt } }),
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: byEvent ? event : { v: 1, kind: 'schedule', scheduledFor: occurredAt } }) });
    const storage = createWorkflowRunStorageTestkit({ runId, accountId: 'guest', machineId,
      origin: { kind: 'automation', automationId: 'nightly', cause },
      ...(recipientPublicKey ? { keyCensus: { runId, ownerAccountId: 'guest', access: 'owner', visibleTeamId: null,
        ownerAccountCurrentness: accountCurrentness, encryptionMode: accountCurrentness.mode, dataEncryptionKey: null,
        callerDataEncryptionKey: null, recipients: [], ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipientPublicKey),
          bindingFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) } } } : {}),
    });
    const runActions = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => 'guest', storage,
      resolveEncryption: resolveAccountEncryption, normalizeAbsolutePath: path => path, randomBytes: getRandomBytes,
      definitions: { get: async () => { throw new Error('The saved Run owns its definition'); } },
    });
    const caller = { surface: 'ui', authority: 'present_user' } as const;
    const requester = createWorkflowRunMachineTransport({ runId, credentials, requesterWorkAttributionV1: attribution,
      isCurrent: async () => true,
      boundary: { serverId: configuration.activeServerId, serverHttpBaseUrl: home.url, happyHomeDir: root, getObservedServerIdentityId: () => homeId },
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'custodian', machineId, installationId, role: 'use', encryptionMode: 'plain' },
      transport: { machineId, invoke: (method, request, options) => rpc.invokeLocal(method, request, options) } });
    try {
      const buildCoordinator = () => createProductionWorkflowRunCoordinator({
        token: credentials.token, accountId: 'guest', machineId, storage,
        machineOwnRuntime: input.ownerComputer,
        resolveAccountEncryption,
        isAcceptedAuthorizationCurrent: async () => true,
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        resolveMaterializationHost: async ({ runId, workDepth, directory }) => ({
          effects: {
            resolveTargetAvailability: async () => true,
            readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
            ...(directPreset ? { readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId
              ? { sourceKey: childId, definition: { version: 1, inputs: [], blocks: [readParentMarker] } } : null } : {}),
          },
          admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
            caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId, directory },
            ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling }),
        }),
        openTriggeredRepository: requester.invokeProjectFilesSource,
        ...(input.checkoutWorkflow || input.inlineInCheckout
          ? { resolveCurrentWorkspaceRefs: async () => priorCheckout ? [authoredCheckout, checkout] : [checkout] } : {}),
        ...(input.checkoutWorkflow ? { readRepositoryWorkflow: async ({ workflow, commit, project }) => {
            expect(project).toMatchObject({ machineId, directory: checkout.rootPath, workspaceRefId: checkout.id });
            if (checkoutRefusal) throw Object.assign(new Error(checkoutRefusal), {
              code: 'target_unavailable', details: { reason: checkoutRefusal },
            });
            const repository = openRepository('schedule');
            return await (commit === undefined ? repository.get(workflow) : repository.getAtCommit(workflow, commit));
          } } : {}),
        execution: {
          credentials, serverId: configuration.activeServerId, serverIdentityId: homeId,
          machineAdmissionTransport: async () => { throw new Error('unexpected Machine input RPC'); },
          resolveExistingSessionConversation: async () => { throw new Error('unexpected existing Session'); },
          detachedRun: { actionExecutor: createActionExecutor({}), buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
          sessionInput: { enqueue: async () => { throw new Error('unexpected Session input'); }, observe: async () => { throw new Error('unexpected Session input'); } },
          sessionStartup: async () => { throw new Error('unexpected Session'); },
          action: {
            executor: (() => {
              const native = createActionExecutor({ readActionsSettings: () => actions,
                scmActionExecute: async ({ actionId }) => {
                  scmDispatches.push(actionId);
                  throw new Error('unexpected SCM Action dispatch');
                },
                runtimeActionExecute: async ({ actionId, input: actionInput }) => {
                  if (actionId !== BROWSER_VIEW_OPEN_ACTION_ID_V1) throw new Error('unexpected runtime Action');
                  const command = BrowserOpenViewCommandV1Schema.parse(actionInput);
                  browserCommands.push(command);
                  const { commandId } = command;
                  if (commandId === input.revokeOnBrowserOpen) {
                    expect(await trust.revoke({ project: trustProject })).toMatchObject({ status: 'updated' });
                  }
                  return { v: 1, commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
                } });
              if (!input.githubPrepare) return native;
              return { ...native, prepare: (...args: Parameters<typeof native.prepare>) =>
                args[0] === ACTION_INVOKE_ACTION_ID_V1 ? input.githubPrepare!(...args) : native.prepare(...args) };
            })(),
            buildContext: async execution => {
              if (input.ownerComputer === undefined) return { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' };
              if (!input.githubPrepare) return buildWorkflowActionContext(execution, input.ownerComputer ? undefined : attribution);
              return projectCliAccountCallerContext({
                ...buildWorkflowActionContext(execution, { ...attribution, serverId: 'server-1' }),
                serverId: 'server-1', serverIdentityId: homeId, executionRunTargetMachineId: machineId,
              }, 'guest');
            },
            observeRun: async () => { throw new Error('unexpected child Run'); } },
        },
        ...(input.publication ? { preparePullRequestPublication: input.publication } : {}),
        onCommittedTransition: transition => {
          return transition.publishPullRequest ? { followUps: transition.publishPullRequest() } : undefined;
        },
      });
      const evidence = { ...event, sourceInstanceId: 'forge', sourceContractVersion: 1, observationReceivedAt: occurredAt,
        filter: { version: null, result: 'matched' } };
      const automationEvidenceEnvelope = byEvent ? seal('automation_trigger_evidence', evidence) : undefined;
      const triggerDefinitionEnvelope = byEvent && (material || input.deletedProfile) ? JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        ...(material ? { mode: 'e2ee' as const, material: material.material, randomBytes: getRandomBytes, writePolicy }
          : { mode: 'plain' as const }),
        binding: { v: 1, automationId: 'nightly', triggerId, triggerRevision: 1, triggerKind: 'pluginEvent',
          eventRef: event.eventRef, sourceSelectorId: event.sourceSelectorId },
        definition: { v: 1, sourceInstanceId: evidence.sourceInstanceId, sourceConfig: {},
          ...(input.deletedProfile ? { defaultApprovalProfileId: 'deleted-profile' } : {}),
          displayLabel: 'Pull request', filter: null, maximumObservationAgeMs: null },
      })) : undefined;
      const authoredWorkspace = { directory: authoredCheckout.rootPath, workspaceRefId: authoredCheckout.id,
        ...(priorCheckout ? { sessionPlacement: { kind: 'machine', target: { serverId: homeId, machineId: authoredCheckout.machineId } } } : {}) };
      const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness, automationId: 'nightly', automationCause: cause, causeWorkDepth: 0,
        ...(input.startedBy === 'runNow' ? { invokedByOwner: true as const } : {}),
        automationEvidenceEnvelope, triggerDefinitionEnvelope,
        ...(input.checkoutWorkflow ? { workflowDefinitionId: material ? PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 : workflow } : {}),
        definitionEnvelope: seal('automation_template_payload', input.checkoutWorkflow ? {
          executionTarget: { kind: 'session' },
          workspace: authoredWorkspace,
          workflowTarget: { workflowDefinitionId: workflow, owner: null },
          ...(input.triggerAsks ? { actionAsks: [triggerId] } : {}),
        } : {
          executionTarget: { kind: 'session' },
          workspace: input.inlineInCheckout ? authoredWorkspace : { directory: '~', sessionPlacement: {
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
        }) };
      if (material) expect(claim.definitionEnvelope).not.toContain(workflowPath);
      let outcome = await buildCoordinator()(claim);
      if (approve) {
        approve(outcome);
        expect(storage.acceptedEnvelope()).toBeNull();
        const hold = storage.rows().find(row => row.index.lifecycle === 'waiting_for_review');
        if (!hold) throw new Error('The fork did not wait for a review');
        await runActions.execute({ actionId: 'workflow.run.invocations.complete_review', input: { runId,
          invocation: { recordId: hold.index.id }, expectedContentRevision: hold.index.contentRevision, mode: 'use_result' },
          context: caller });
        // Only Home's persisted claim and review survive restarting the coordinator.
        outcome = await buildCoordinator()({ ...claim, attempt: 2, expectedRevision: storage.run().revision });
      }
      await outcome.followUps;
      const envelope = storage.acceptedEnvelope();
      const accepted = envelope && !material ? WorkflowRunAcceptedContentV1Schema.parse(JSON.parse(envelope).v.content) : undefined;
      return { outcome, rows: storage.rows(), target: accepted?.workspaceTarget, source: accepted?.source,
        origin: accepted && 'origin' in accepted ? accepted.origin : undefined,
        triggerEventValues: accepted && 'triggerEventValues' in accepted ? accepted.triggerEventValues ?? [] : [], envelope };
    } finally { await requester.dispose(); }
  } };
}

afterEach(() => {
  releaseHome(); custody.installation = null;
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests(); withdrawActiveProjectAccountRowsSnapshot();
});

describe.skipIf(process.platform === 'win32')('a pull request that runs a repository suite', { timeout: 120_000 }, () => {
  it.each([
    { name: 'no event input' },
    { name: 'PR title in setup Code', eventInput: 'setup' },
    { name: 'PR title in called Code', eventInput: 'called test' },
    { name: 'PR payload bound to setup Code', payloadBinding: 'setup' },
    { name: 'PR payload passed to a called file', payloadBinding: 'called test' },
    { name: 'host checkout commit bound to setup Code', hostInput: true },
    { name: 'saved trigger approval profile deleted', deletedProfile: true },
    { name: 'browser Action set to Ask', askBrowser: true },
    { name: 'PR trigger set to Ask', triggerAsks: true },
  ] as const)('uses repository consent according to the accepted inputs and policy ($name)', async scenario => {
    const eventInput = 'eventInput' in scenario ? scenario.eventInput : undefined;
    const payloadBinding = 'payloadBinding' in scenario ? scenario.payloadBinding : undefined;
    const hostInput = 'hostInput' in scenario;
    const deletedProfile = 'deletedProfile' in scenario;
    const askBrowser = 'askBrowser' in scenario;
    const triggerAsks = 'triggerAsks' in scenario;
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true, ownerComputer: true,
      exerciseCodeApproval: true, askBrowser, triggerAsks, deletedProfile });
    const directory = computer.checkout.rootPath;
    const target = { kind: 'externalUrl', targetId: 'runner', url: 'http://localhost:3000/test' };
    const title = { kind: 'trigger_event' as const,
      event: { pluginId: 'happier.scm.forge.github', localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle },
      path: ['pullRequest', 'title'] };
    const setupInput = eventInput === 'setup' ? [title] : payloadBinding === 'setup'
      ? [{ kind: 'input' as const, name: 'payload', path: ['pullRequest', 'title'] }] : hostInput
        ? [{ kind: 'input' as const, name: 'expectedHeadSha' }] : [];
    const browserInput = Object.fromEntries(Object.entries({ browserSessionId: 'pr-browser', viewId: 'preview',
      kind: 'openView', commandId: 'open-preview', platform: 'web', engineOverride: 'managed',
    }).map(([key, value]) => [key, { kind: 'literal' as const, value }]));
    expect(await computer.edit('present_user', null, 'browser test', { workflow: testRef, purpose: 'test',
      inputs: [{ name: 'target', valueType: 'json', required: true },
        ...(payloadBinding === 'called test' ? [{ name: 'title', valueType: 'string' as const, required: true }] : [])],
      blocks: [
        ...(payloadBinding === 'called test' ? [{ kind: 'code' as const, id: 'check-payload',
          input: [{ kind: 'input' as const, name: 'title' }], code: 'return {};' }] : []),
        ...(eventInput === 'called test' ? [{ kind: 'code' as const, id: 'check-title', input: [title], code: 'return {};' }] : []),
        { kind: 'action', id: 'browse', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1,
          input: { ...browserInput, target: { kind: 'input', name: 'target' } } },
      ],
    })).toMatchObject({ consent: 'trusted' });
    expect(await computer.edit('present_user', null, 'suite', { purpose: 'suite',
      inputs: payloadBinding ? [{ name: 'payload', valueType: 'json', required: true }]
        : hostInput ? [{ name: 'expectedHeadSha', valueType: 'string', required: true }] : [],
      blocks: [
      { kind: 'group', id: 'setup', purpose: 'setup', body: [{
        kind: 'code', id: 'serve', input: setupInput,
        code: `return { target: ${JSON.stringify(target)} };`,
      }] },
      { kind: 'workflow', id: 'test', workflowRef: testRef, input: {
        target: payloadBinding === 'called test' ? { kind: 'literal', value: target }
          : { kind: 'result', producer: { blockId: 'setup', scope: { kind: 'current' } }, path: ['serve', 'target'] },
        ...(payloadBinding === 'called test'
          ? { title: { kind: 'input', name: 'payload', path: ['pullRequest', 'title'] } }
          : {}),
      } },
    ] })).toMatchObject({ consent: 'trusted' });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Trusted suite']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    runGit(directory, ['commit', '--allow-empty', '-m', 'Pull request head']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    const result = await computer.tick(16, undefined, pullRequestOccurrence(16, head, base));
    expect(result.triggerEventValues).toEqual(eventInput
      ? [expect.objectContaining({ value: 'Update the project' })]
      : []);
    if (triggerAsks) expect(result.origin).toMatchObject({ triggerAsks: true });
    if (payloadBinding || deletedProfile) expect(result.origin).toMatchObject({ actionPolicy: { approvalProfileSource: 'outside_start' } });
    if (!eventInput && !payloadBinding && !deletedProfile && !askBrowser && !triggerAsks) {
      expect(result.outcome, JSON.stringify({ outcome: result.outcome, rows: result.rows })).toMatchObject({ state: 'succeeded' });
      expect(computer.browserCommands).toEqual([expect.objectContaining({ commandId: 'open-preview', target })]);
    } else {
      expect(result.rows.filter(row => row.index.lifecycle === 'failed').map(row => row.contentEnvelope).join('\n'))
        .toContain('approvals_not_supported');
      expect(computer.openedViews).toEqual([]);
    }
  });

  it('asks before a GitHub write invoked by Code in a trusted pull request test', async () => {
    const kit = await createWorkflowPullRequestPublicationTestkit('guest', machineId, undefined, homeId);
    onTestFinished(kit.dispose);
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true, ownerComputer: true,
      exerciseCodeApproval: true, githubPrepare: kit.prepare });
    const directory = computer.checkout.rootPath;
    const request = { action: { pluginId: 'happier.scm.forge.github', localId: GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1.status },
      input: { ...stateInput(), context: 'happier/custom-status', state: 'success',
        description: 'Custom status', targetUrl: 'https://reports.example.test/run' } };
    expect(await computer.edit('present_user', null, 'test', { purpose: 'test',
      blocks: [{ kind: 'code', id: 'check', input: [], code: `
        const { execFileSync } = await import('node:child_process');
        const expectedHeadSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        const args = ${JSON.stringify(request)};
        return await tools.call({ source: "happier", tool: "${ACTION_INVOKE_ACTION_ID_V1}",
          args: { ...args, input: { ...args.input, expectedHeadSha } } });
      ` }],
    })).toMatchObject({ consent: 'trusted' });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Trusted test']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    runGit(directory, ['commit', '--allow-empty', '-m', 'Pull request head']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    kit.provider.setHead(head);
    const result = await computer.tick(19, undefined, pullRequestOccurrence(19, head, base, false, true));
    expect(result.triggerEventValues).toEqual([]);
    expect(kit.asks, JSON.stringify({ outcome: result.outcome, rows: result.rows })).toHaveLength(1);
    expect(kit.provider.writes).toEqual([]);
  });

  it.each([
    ['step', SCM_REMOTE_PUSH_ACTION_ID_V1, {}], ['Code', SCM_REMOTE_PUSH_ACTION_ID_V1, {}],
    ['step', 'scm.pullRequest.runStacked', { action: 'push' }], ['Code', 'scm.pullRequest.runStacked', { action: 'push' }],
  ] as const)('asks before a built-in GitHub write through %s: %s', async (entry, actionId, pushInput) => {
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true, ownerComputer: true,
      exerciseCodeApproval: true });
    const directory = computer.checkout.rootPath;
    expect(await computer.edit('present_user', null, 'test', { purpose: 'test',
      blocks: entry === 'step' ? [{ kind: 'action', id: 'push', actionId,
        input: Object.fromEntries(Object.entries(pushInput).map(([key, value]) => [key, { kind: 'literal' as const, value }])) }]
        : [{ kind: 'code', id: 'push', input: [], code: `
          const result = await tools.call({ source: "happier", tool: "${actionId}", args: ${JSON.stringify(pushInput)} });
          if (!result.ok) throw new Error(result.errorCode);
          return {};
        ` }],
    })).toMatchObject({ consent: 'trusted' });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Trusted test']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    runGit(directory, ['commit', '--allow-empty', '-m', 'Pull request head']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    const result = await computer.tick(19, undefined, pullRequestOccurrence(19, head, base));
    expect(result.triggerEventValues).toEqual([]);
    expect(computer.scmDispatches).toEqual([]);
    expect(result.rows.filter(row => row.index.lifecycle === 'failed').map(row => row.contentEnvelope).join('\n'))
      .toContain('approvals_not_supported');
  });

  it.each([undefined, true] as const)('runs the suite and the called test from the occurrence base against each pull request head (encrypted=%s)', async encrypted => {
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true, encrypted, realProjectTrust: true, ownerComputer: true });
    const directory = computer.checkout.rootPath;
    const suite = await computer.edit('present_user', null, 'suite', { call: testRef });
    const child = await computer.edit('present_user', null, 'base test', { workflow: testRef, readCheckout: true });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Base suite']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    await computer.edit('present_user', child.digest, 'head test', { workflow: testRef });
    expect(await computer.edit('agent', suite.digest, 'head suite')).toMatchObject({ consent: 'changed_since_approved' });
    for (const [number, marker] of [[17, 'first'], [18, 'second']] as const) {
      await writeFile(join(directory, 'pr-head.txt'), marker);
      runGit(directory, ['add', '.happier', 'pr-head.txt']);
      runGit(directory, ['commit', '-m', marker]);
      const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
      const occurrence = pullRequestOccurrence(number, head, base);
      const result = await computer.tick(number, undefined, occurrence);
      expect(result.outcome, JSON.stringify(result.outcome)).toMatchObject({ state: 'succeeded' });
      if (encrypted) {
        expect(JSON.parse(result.envelope!)).toMatchObject({ t: 'encrypted' });
        expect(result.envelope).not.toContain(workflowPath);
        expect(result.envelope).not.toContain(base);
      } else {
        expect(result.source).toMatchObject({ kind: 'repo', workflow, commit: base, branch: 'main',
          versionApproval: { kind: 'pullRequest', accountId: 'guest' } });
        expect(result.target).toMatchObject({ expectedHeadSha: head });
      }
      const worktree = runGit(directory, ['worktree', 'list', '--porcelain']).split('\n\n')
        .map(row => row.split('\n')).find(([path, revision]) => path !== `worktree ${directory}` && revision === `HEAD ${head}`)
        ?.[0]?.slice('worktree '.length);
      expect(worktree).toBeDefined();
      await expect(readFile(join(worktree!, 'nightly-marker.txt'), 'utf8')).resolves.toBe(`base test:${marker}`);
    }

    const current = await computer.readWorkingSuite();
    await computer.edit('agent', current.digest, 'colleague changed the suite');
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Colleague merged an unapproved suite']);
    const unapprovedBase = runGit(directory, ['rev-parse', 'HEAD']).trim();
    runGit(directory, ['commit', '--allow-empty', '-m', 'New fork head']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    const before = runGit(directory, ['worktree', 'list', '--porcelain']);
    const unapproved = await computer.tick(19, undefined, pullRequestOccurrence(19, head, unapprovedBase, true));
    expect(unapproved.outcome).toMatchObject({ state: 'failed', reason: 'approval_required', admission: 'refused' });
    expect(unapproved.rows).toHaveLength(0);

    const historicalBytes = runGit(directory, ['show', `${base}:${workflowPath}`]);
    await writeFile(join(directory, workflowPath), historicalBytes);
    expect(await computer.readWorkingSuite()).toMatchObject({ consent: 'trusted', digest: suite.digest });

    await computer.exerciseProjectRevocation();
    const revoked = await computer.tick(20, undefined, pullRequestOccurrence(20, head, base));
    expect(revoked.outcome).toMatchObject({ state: 'failed', reason: 'approval_required', admission: 'refused' });
    expect(revoked.envelope).toBeNull();
    expect(await computer.readWorkingSuite()).toMatchObject({ consent: 'review_required' });
    const afterSchedule = await computer.tick(21, undefined, undefined, undefined, true);
    expect(afterSchedule.outcome).toMatchObject({ state: 'failed', reason: 'approval_required', admission: 'refused' });
    expect(runGit(directory, ['worktree', 'list', '--porcelain'])).toBe(before);
  });

  it.each(['missing base', 'lost base', 'head-only test'] as const)('refuses %s without creating a checkout', async unavailable => {
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true });
    const directory = computer.checkout.rootPath;
    await computer.edit('present_user', null, 'suite', { call: testRef });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Base suite']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    if (unavailable === 'lost base') runGit(directory, ['checkout', '--detach', 'HEAD^']);
    await computer.edit('present_user', null, 'head-only test', { workflow: testRef });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'New test']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    const occurrence = pullRequestOccurrence(22, head, unavailable === 'missing base' ? null : base);
    if (unavailable === 'lost base') {
      runGit(directory, ['branch', '-f', branch, head]);
      runGit(directory, ['reflog', 'expire', '--expire=now', '--all']);
      runGit(directory, ['prune', '--expire=now']);
      expect(() => runGit(directory, ['cat-file', '-e', base])).toThrow();
    }
    const before = runGit(directory, ['worktree', 'list', '--porcelain']);
    const result = await computer.tick(22, undefined, occurrence);
    expect(result.outcome).toMatchObject({ state: 'failed', reason: 'source_unavailable', admission: 'refused' });
    expect(result.envelope).toBeNull();
    expect(runGit(directory, ['worktree', 'list', '--porcelain'])).toBe(before);
  });

  it('refuses a confirmed merge without an exact commit before opening a checkout', async () => {
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true });
    const directory = computer.checkout.rootPath;
    await computer.edit('present_user', null, 'base suite');
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Base suite']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    runGit(directory, ['commit', '--allow-empty', '-m', 'Pull request head']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    const occurrence = pullRequestOccurrence(22, head, base);
    if (!occurrence.payload || !('pullRequest' in occurrence.payload)) throw new Error('Expected PR payload');
    const before = runGit(directory, ['worktree', 'list', '--porcelain']);
    const merged = { ...occurrence, payload: {
      ...occurrence.payload, pullRequest: { ...occurrence.payload.pullRequest, action: 'merged' },
    } };
    expect((await computer.tick(22, undefined, merged)).outcome).toMatchObject({
      state: 'failed', reason: 'pull_request_head_unavailable', admission: 'refused',
    });
    expect(runGit(directory, ['worktree', 'list', '--porcelain'])).toBe(before);

    runGit(directory, ['commit', '--allow-empty', '-m', 'Merge commit']);
    const mergeCommitSha = runGit(directory, ['rev-parse', 'HEAD']).trim();
    const knownMerge = { ...merged, occurredAt: 23, occurrenceId: 'known-merge', payload: {
      ...merged.payload, pullRequest: { ...merged.payload.pullRequest, mergeCommitSha },
    } };
    const accepted = await computer.tick(23, undefined, knownMerge);
    expect(accepted.outcome, JSON.stringify(accepted.outcome)).toMatchObject({ state: 'succeeded' });
    expect(accepted.source).toMatchObject({ commit: base });
    expect(accepted.target).toMatchObject({ expectedHeadSha: mergeCommitSha });
    expect(runGit(directory, ['worktree', 'list', '--porcelain'])).toContain(`HEAD ${mergeCommitSha}`);
  });

  it.each(['approved', 'approved fork', 'changed suite', 'changed child'] as const)(
    'checks base-file consent before running a merged PR suite (%s)', async consent => {
      const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true, ownerComputer: true });
      const directory = computer.checkout.rootPath;
      await computer.edit('present_user', null, 'suite', { call: testRef });
      await computer.edit('present_user', null, 'child', { workflow: testRef, blocks: [{
        kind: 'action', id: 'open-test-page', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1,
        input: Object.fromEntries(Object.entries({ browserSessionId: 'merge-test', viewId: 'test-page',
          kind: 'openView', commandId: 'open-test-page', platform: 'web', engineOverride: 'managed',
          target: { kind: 'externalUrl', targetId: 'test-page', url: 'http://localhost:3000/test' },
        }).map(([key, value]) => [key, { kind: 'literal', value }])),
      }] });
      const changed = consent === 'changed suite' ? workflowPath : consent === 'changed child' ? testPath : undefined;
      if (changed) {
        const path = join(directory, changed);
        await writeFile(path, `${await readFile(path, 'utf8')}\n`);
      }
      runGit(directory, ['add', '.happier']);
      runGit(directory, ['commit', '-m', 'Base suite and child']);
      const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
      runGit(directory, ['commit', '--allow-empty', '-m', 'Pull request head']);
      const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
      runGit(directory, ['commit', '--allow-empty', '-m', 'Landed merge']);
      const mergeCommitSha = runGit(directory, ['rev-parse', 'HEAD']).trim();

      const occurrence = pullRequestOccurrence(22, head, base, consent === 'approved fork', false, mergeCommitSha);
      const result = await computer.tick(22, undefined, occurrence);

      if (changed) {
        expect(result.outcome).toMatchObject({ state: 'failed', reason: 'approval_required', admission: 'refused' });
        expect(result.envelope).toBeNull();
        expect(computer.openedViews).toEqual([]);
      } else {
        expect(result.outcome, JSON.stringify(result.outcome)).toMatchObject({ state: 'succeeded' });
        expect(result.source).toMatchObject({ kind: 'repo', commit: base,
          versionApproval: { kind: 'pullRequest', accountId: 'guest' } });
        expect(result.target).toMatchObject({ expectedHeadSha: mergeCommitSha });
        expect(result.rows.some(row => row.index.lifecycle === 'waiting_for_review'
          || row.index.lifecycle === 'waiting_for_approval')).toBe(false);
        expect(computer.openedViews).toEqual(['open-test-page']);
      }
    },
  );

  it('runs the separate merged start only at the merge commit', async () => {
    const computer = await createPoolComputer({ startedBy: 'event', inlineInCheckout: true });
    const directory = computer.checkout.rootPath;
    const commit = (text: string) => {
      runGit(directory, ['add', 'sentinel.txt']);
      runGit(directory, ['commit', '-m', text]);
      return runGit(directory, ['rev-parse', 'HEAD']).trim();
    };
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    await writeFile(join(directory, 'sentinel.txt'), 'pull request head');
    const head = commit('Pull request head');
    const occurrence = pullRequestOccurrence(22, head, base);
    if (!occurrence.payload || !('pullRequest' in occurrence.payload)) throw new Error('Expected PR payload');
    const merged = {
      ...occurrence,
      eventRef: { ...occurrence.eventRef, localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestMerged },
      payload: { repository: occurrence.payload.repository, pullRequest: { id: '22', number: 22 } },
    };
    const before = runGit(directory, ['worktree', 'list', '--porcelain']);
    expect((await computer.tick(22, undefined, merged)).outcome).toMatchObject({
      state: 'failed', reason: 'pull_request_head_unavailable', admission: 'refused',
    });
    expect(runGit(directory, ['worktree', 'list', '--porcelain'])).toBe(before);

    await writeFile(join(directory, 'sentinel.txt'), 'merged tree');
    const mergeCommitSha = commit('Merge commit');
    runGit(directory, ['commit', '--allow-empty', '-m', 'Later base']);
    const accepted = await computer.tick(23, undefined, {
      ...merged, occurredAt: 23, occurrenceId: 'distinct-merge', payload: {
        ...merged.payload, pullRequest: { ...merged.payload.pullRequest, mergeCommitSha },
      },
    });
    expect(accepted.outcome, JSON.stringify(accepted.outcome)).toMatchObject({ state: 'succeeded' });
    expect(accepted.target).toMatchObject({ expectedHeadSha: mergeCommitSha });
    expect(runGit(directory, ['worktree', 'list', '--porcelain'])).toContain(`HEAD ${mergeCommitSha}`);
  });

  it.each(['default', 'Ask', 'Off', 'event input'] as const)('honors %s when publishing the exact pull request result as the requester', async policy => {
    const settings = policy === 'Ask' || policy === 'Off' ? ActionsSettingsV1Schema.parse({ v: 1, actions: Object.fromEntries(
      Object.values(GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1).map(localId => [
        formatQualifiedPluginActionId({ pluginId: 'happier.scm.forge.github', localId }),
        policy === 'Ask' ? { approvalRequiredSurfaces: ['agent'] } : { enabled: false },
      ]),
    ) }) : undefined;
    const kit = await createWorkflowPullRequestPublicationTestkit('guest', machineId, 'custodian', homeId);
    onTestFinished(kit.dispose);
    const notes: string[] = [];
    let approvedStatus: Parameters<typeof kit.prepare> | undefined;
    const publisher = createWorkflowPullRequestPublisher({
      restricted: false, serverId: 'server-1', webappUrl: 'https://app.example.test',
      prepare: (...args) => {
        const input = args[1] as { input?: { state?: string } } | undefined;
        if (input?.input?.state && input.input.state !== 'pending') approvedStatus = args;
        return kit.prepare(...args);
      },
      note: (_, code) => { notes.push(code); },
      buildContext: async effect => projectCliAccountCallerContext({
        ...buildWorkflowActionContext(workflowRunFollowUpActionExecution(effect), {
          serverId: 'server-1', accountId: 'guest', machineId, installationId: 'qa-test-installation',
        }),
        serverId: 'server-1', serverIdentityId: homeId, executionRunTargetMachineId: machineId,
        ...(settings ? { actionsSettings: settings } : {}),
      }, 'guest'),
    });
    const publication: typeof publisher = (effect, sendPending) => {
      const handle = publisher(effect, sendPending);
      return {
        ...handle,
        publishFinished: async finished => {
          await handle.publishFinished(finished);
          const diagnostic = handle.readDiagnostic();
          if (diagnostic) notes.push(diagnostic.code);
        },
      };
    };
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true, ownerComputer: true, publication });
    const directory = computer.checkout.rootPath;
    await computer.edit('present_user', null, 'failing test', { purpose: 'test',
      blocks: [{ kind: 'code', id: 'check', input: policy === 'event input' ? [{ kind: 'trigger_event',
        event: { pluginId: 'happier.scm.forge.github', localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle },
        path: ['pullRequest', 'title'] }] : [], code: "throw new Error('test failure')" }] });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Trusted test']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    runGit(directory, ['commit', '--allow-empty', '-m', 'Pull request head']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    kit.provider.setHead(head);
    const result = await computer.tick(40, undefined, pullRequestOccurrence(40, head, base, false, true));
    expect(result.outcome).toMatchObject({ state: 'failed' });
    expect(result.source).toMatchObject({ versionApproval: { kind: 'pullRequest', accountId: 'guest' } });
    if (policy === 'Ask' || policy === 'Off') {
      if (policy === 'Ask') expect(kit.asks, JSON.stringify({ notes, invocations: kit.invocations })).toEqual([
        expect.objectContaining({ executionOriginV1: expect.objectContaining({ accountId: 'guest',
          caller: expect.objectContaining({ kind: 'workflowRun', authenticatedStarterV1: expect.objectContaining({
            requester: { serverId: homeId, accountId: 'guest' },
          }) }) }) }),
      ]);
      else expect(kit.asks).toEqual([]);
      expect(kit.provider.writes).toEqual([]);
      return;
    }
    if (policy === 'event input') {
      expect(result.triggerEventValues).toEqual([expect.objectContaining({ value: 'Update the project' })]);
      expect(result.origin).toMatchObject({ actionPolicy: { approvalProfileSource: 'outside_start' } });
    }
    expect(kit.provider.statuses.get(head), JSON.stringify({ notes, outcome: result.outcome, asks: kit.asks, invocations: kit.invocations })).toMatchObject({ state: 'failure' });
    expect(kit.provider.comments.get('comment-1')).toBeDefined();
    expect(kit.asks).toEqual([]);
    expect(kit.invocations).not.toHaveLength(0);
    expect(new Set(kit.invocations.map(invocation => invocation.accountId))).toEqual(new Set(['guest']));

    if (!approvedStatus) throw new Error('Expected the suite to publish a failed status');
    const [actionId, request, context] = approvedStatus;
    const original = request as { action: { pluginId: string; localId: string }; input: {
      localRef: { entryId: string }; expectedHeadSha: string;
    } };
    const statusActionId = formatQualifiedPluginActionId(original.action);
    expect(readHostReviewedChildOperationV1(context, statusActionId, original.input)).not.toBeNull();
    const otherSha = 'f'.repeat(40);
    for (const input of [
      { ...original.input, expectedHeadSha: otherSha },
      { ...original.input, localRef: { ...original.input.localRef, entryId: '1285' } },
    ]) {
      expect(readHostReviewedChildOperationV1(context, statusActionId, input)).toBeNull();
      const prepared = await kit.prepare(actionId, { ...original, input }, context);
      const response = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
      expect(response).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    }
    expect(kit.asks).toHaveLength(2);
    expect(kit.provider.statuses.has(otherSha)).toBe(false);
    expect(kit.provider.comments.size).toBe(1);
  });

  it('restores a fork after approval and uses the occurrence base even after the checkout advances', async () => {
    const computer = await createPoolComputer({ startedBy: 'event', checkoutWorkflow: true, ownerComputer: true });
    const directory = computer.checkout.rootPath;
    const suite = await computer.edit('present_user', null, 'base suite', { readCheckout: true });
    runGit(directory, ['add', '.happier']);
    runGit(directory, ['commit', '-m', 'Base suite']);
    const base = runGit(directory, ['rev-parse', 'HEAD']).trim();
    await writeFile(join(directory, 'pr-head.txt'), 'fork');
    await computer.edit('agent', suite.digest, 'fork suite');
    runGit(directory, ['add', '.happier', 'pr-head.txt']);
    runGit(directory, ['commit', '-m', 'Fork commit']);
    const head = runGit(directory, ['rev-parse', 'HEAD']).trim();
    const polling = createForkPollingFixture(base);
    await polling.poll(null);
    expect(polling.evidence).toEqual([]);
    await polling.poll(head);
    expect(polling.evidence).toHaveLength(1);
    const occurrence = polling.evidence[0]!;
    expect(occurrence.payload).toMatchObject({ pullRequest: { number: 33, action: 'opened', headSha: head } });
    const before = runGit(directory, ['worktree', 'list', '--porcelain']);
    const result = await computer.tick(occurrence.occurredAt, undefined, occurrence, waiting => {
      expect(waiting).toMatchObject({ state: 'waiting_for_review' });
      expect(runGit(directory, ['worktree', 'list', '--porcelain'])).toBe(before);
      runGit(directory, ['commit', '--allow-empty', '-m', 'New checkout revision']);
    });
    expect(result.outcome, JSON.stringify(result.outcome)).toMatchObject({ state: 'succeeded' });
    expect(result.source).toMatchObject({ kind: 'repo', commit: base, branch: 'main',
      versionApproval: { kind: 'pullRequest', accountId: 'guest' } });
    expect(result.target).toMatchObject({ expectedHeadSha: head });
    const worktree = runGit(directory, ['worktree', 'list', '--porcelain']).split('\n\n')
      .map(row => row.split('\n')).find(([, revision]) => revision === `HEAD ${head}`)
      ?.[0]?.slice('worktree '.length);
    expect(worktree).toBeDefined();
    await expect(readFile(join(worktree!, 'nightly-marker.txt'), 'utf8')).resolves.toBe('base suite:fork');
    const nextHead = runGit(directory, ['rev-parse', 'HEAD']).trim();
    await polling.poll(nextHead);
    expect(polling.evidence).toHaveLength(2);
    const changed = polling.evidence[1]!;
    expect(changed.payload).toMatchObject({ pullRequest: { number: 33, action: 'synchronize', headSha: nextHead } });
    expect(changed.occurrenceId).not.toBe(occurrence.occurrenceId);
    const next = await computer.tick(changed.occurredAt, undefined, changed);
    expect(next.outcome).toMatchObject({ state: 'waiting_for_review' });
    expect(next.envelope).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('a schedule that reads the Workflow in a chosen checkout', { timeout: 120_000 }, () => {
  it.each([undefined, true] as const)('uses the assigned computer checkout for a moved occurrence (encrypted=%s)', async encrypted => {
    const computer = await createPoolComputer({ startedBy: 'schedule', checkoutWorkflow: true, encrypted });
    const marker = join(computer.checkout.rootPath, 'nightly-marker.txt');
    await computer.edit('present_user', null, 'destination checkout');
    const withoutProject = await computer.tick(1_000, undefined, undefined, undefined, false, 'different_project');
    expect.soft(withoutProject.outcome).toMatchObject({
      state: 'failed', reason: 'workflow_repository_checkout_required', admission: 'refused',
    });
    expect(withoutProject.rows).toHaveLength(0);
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    const withProject = await computer.tick(2_000, undefined, undefined, undefined, false, 'same_project');
    expect(withProject.outcome, JSON.stringify(withProject.outcome)).toMatchObject({ state: 'succeeded' });
    await expect(readFile(marker, 'utf8')).resolves.toBe('destination checkout');
  });

  it.each([undefined, true] as const)('runs a moved inline schedule in the assigned Project (encrypted=%s)', async encrypted => {
    const computer = await createPoolComputer({ startedBy: 'schedule', inlineInCheckout: true, encrypted });
    const input = join(computer.checkout.rootPath, 'sentinel.txt');
    const output = join(computer.checkout.rootPath, 'second-step.txt');
    await writeFile(input, 'same computer');
    const local = await computer.tick(1_000);
    expect(local.outcome).toMatchObject({ state: 'succeeded' });
    await expect(readFile(output, 'utf8')).resolves.toBe('same computer');
    await rm(output);

    const missing = await computer.tick(2_000, undefined, undefined, undefined, false, 'different_project');
    expect.soft(missing.outcome).toMatchObject({
      state: 'failed', reason: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, admission: 'refused',
    });
    expect(missing.rows).toHaveLength(0);
    await expect(readFile(output, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    await writeFile(input, 'assigned computer');
    const moved = await computer.tick(3_000, undefined, undefined, undefined, false, 'same_project');
    expect(moved.outcome).toMatchObject({ state: 'succeeded' });
    await expect(readFile(output, 'utf8')).resolves.toBe('assigned computer');
  });

  const open = (id: string): WorkflowDefinitionV1['blocks'][number] => ({
    kind: 'action', id, actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1,
    input: Object.fromEntries(Object.entries({ browserSessionId: 'schedule-browser', viewId: id,
      kind: 'openView', commandId: id, platform: 'web', engineOverride: 'managed',
      target: { kind: 'externalUrl', targetId: 'schedule-page', url: 'http://localhost:3000/test' },
    }).map(([key, value]) => [key, { kind: 'literal', value }])),
  });

  it('runs Actions in the trusted root and child of a schedule until the child file changes', async () => {
    const computer = await createPoolComputer({ startedBy: 'schedule', checkoutWorkflow: true, ownerComputer: true });
    await computer.edit('present_user', null, 'child', { workflow: testRef, blocks: [open('child-open')] });
    await computer.edit('present_user', null, 'root', { blocks: [open('root-open'),
      { kind: 'workflow', id: 'call-child', workflowRef: testRef, input: {} }] });

    const first = await computer.tick(1_000);
    expect(first.outcome).toMatchObject({ state: 'succeeded' });
    expect(computer.openedViews).toEqual(['root-open', 'child-open']);

    const childPath = join(computer.checkout.rootPath, testPath);
    await writeFile(childPath, `${await readFile(childPath, 'utf8')}\n`);
    const changed = await computer.tick(2_000);
    expect(changed.outcome).toMatchObject({ state: 'failed', reason: 'approval_required', admission: 'refused' });
    expect(computer.openedViews).toEqual(['root-open', 'child-open']);
  });

  it.each([
    { name: 'the Run is on another person’s computer', ownerComputer: false },
    { name: 'the Action is set to Ask', ownerComputer: true, askBrowser: true },
    { name: 'the trigger is set to Ask', ownerComputer: true, triggerAsks: true },
  ])('still requires an Action approval when $name', async ({ name: _name, ...policy }) => {
    const computer = await createPoolComputer({ startedBy: 'schedule', checkoutWorkflow: true, ...policy });
    await computer.edit('present_user', null, 'root', { blocks: [open('root-open')] });

    // This Home fixture has no approval transport. The refusal means the Action reached that boundary.
    expect((await computer.tick(1_000)).outcome).toMatchObject({ state: 'failed', reason: 'approvals_not_supported' });
    expect(computer.openedViews).toEqual([]);
  });

  it('keeps the saved Ask choice in the accepted Run when the owner presses Run now', async () => {
    const computer = await createPoolComputer({ startedBy: 'runNow', checkoutWorkflow: true, ownerComputer: true, triggerAsks: true });
    await computer.edit('present_user', null, 'root', { blocks: [open('root-open')] });

    expect((await computer.tick(1_000)).origin).toMatchObject({ triggerAsks: true });
    expect(computer.openedViews).toEqual([]);
  });

  it('finishes the accepted child after withdrawal and refuses the next schedule', async () => {
    const computer = await createPoolComputer({ startedBy: 'schedule', checkoutWorkflow: true, ownerComputer: true,
      realProjectTrust: true, revokeOnBrowserOpen: 'root-open' });
    await computer.edit('present_user', null, 'child', { workflow: testRef, blocks: [open('child-open')] });
    await computer.edit('present_user', null, 'root', { blocks: [open('root-open'),
      { kind: 'workflow', id: 'call-child', workflowRef: testRef, input: {} }] });

    expect((await computer.tick(1_000)).outcome).toMatchObject({ state: 'succeeded' });
    expect(computer.openedViews).toEqual(['root-open', 'child-open']);
    expect(await computer.readWorkingSuite()).toMatchObject({ consent: 'review_required' });
    expect((await computer.tick(2_000)).outcome).toMatchObject({ state: 'failed', reason: 'approval_required', admission: 'refused' });
    expect(computer.openedViews).toEqual(['root-open', 'child-open']);
  });

  it('does not use scheduled file trust when the owner only approved a start requested by their Agent', () => {
    const source = { kind: 'repo' as const, workflow, digest: 'a'.repeat(64), versionApproval: { kind: 'schedule' as const, accountId: 'owner' } };
    expect(isWorkflowStepOfOwner({ source, origin: { kind: 'direct', startApprovedBy: { accountId: 'owner' } } },
      '$root', 'owner')).toBe(false);
  });

  it.each([false, true])('runs the requester’s saved file and refuses later bytes until approved (from Review: %s)', async fromReview => {
    const computer = await createPoolComputer({ startedBy: 'schedule', checkoutWorkflow: true });
    const marker = join(computer.checkout.rootPath, 'nightly-marker.txt');
    const testOrigin = fromReview ? { purpose: 'test' as const,
      savedFrom: { reviewId: 'schedule-review', expectationId: 'a'.repeat(64) } } : undefined;
    const authored = await computer.edit('present_user', null, 'person', testOrigin);
    expect(authored.consent).toBe('trusted');
    const first = await computer.tick(1_000);
    expect(first.outcome).toMatchObject({ state: 'succeeded' });
    expect(first.target?.project.directory).toBe(computer.checkout.rootPath);
    expect(first.source).toEqual({ kind: 'repo', workflow, digest: authored.digest, branch,
      checkout: { projectKey: projectWorkspaceRefV1(computer.checkout).projectKey, workspace: workspaceAddressFromRefV2(computer.checkout) } });
    await expect(readFile(marker, 'utf8')).resolves.toBe('person');

    const changed = await computer.edit('agent', authored.digest, 'agent', testOrigin);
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

  it('opens a private repository with the guest’s explicitly selected connected account', async () => {
    const computer = await createPoolComputer({ startedBy,
      choice: { gitAccount: { service, accountId: 'guest-selected' } },
      guestAccounts: ['guest-default', 'guest-selected'], forgeAccepts: 'token-guest-selected' });
    const run = await computer.tick(1_000);
    expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ state: 'succeeded' });
    await expect(readFile(join(run.target!.project.directory, 'second-step.txt'), 'utf8')).resolves.toBe('selected branch\n');
    expect([...new Set(computer.usedByGuest)]).toEqual(['guest-selected']);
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
