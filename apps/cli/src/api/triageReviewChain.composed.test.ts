import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  accountSettingsParse,
  FeaturesResponseSchema,
  decodePlainArtifactStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainMachineStoredContent,
  SessionTurnMutationV1Schema,
} from '@happier-dev/protocol';
import {
  SESSION_SYNC_PROTOCOL_VERSION_RUNTIME_ACTIVITY,
  CURRENT_PENDING_INPUT_PROTOCOL_VERSION,
} from '@happier-dev/protocol/clientCompatibility/primitives';
import {
  SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1,
  SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
} from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { HomeGovernanceGetInputV1Schema } from '@happier-dev/protocol/home/governance/actionsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import {
  indexAgentRoutingIdsByContributionIdentity,
  readAgentRoutingIdForContributionIdentity,
} from '@happier-dev/agents';
import { ReviewNativeNewRoundResultV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewCommentPrincipalHeaderV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewCommentMutationBatchRequestV1Schema } from '@happier-dev/protocol/reviews/comments/transport';
import {
  deriveReviewCommentStructuralMutationV1,
  ReviewCommentCommitMutationRequestV1Schema,
  ReviewCommentPrepareMutationRequestV1Schema,
} from '@happier-dev/protocol/reviews/comments/mutation';
import { ReviewEngineInventorySchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
  buildActionExecuteResultFromRecordedApprovalExecution,
  createHostReviewedChildPortV1,
} from '@happier-dev/protocol/actions/actionExecutor';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createSessionRpcAuthorization } from '@/api/session/client/sessionRpcAuthorization';
import { createSessionRunReportPolicyReader } from '@/api/sessionFollowCreationPreferences';
import {
  SessionAutoFollowPreferencesResponseSchema,
  SESSION_FOLLOW_HTTP_PATHS_V1,
} from '@happier-dev/protocol/sessions/follow/api';
import { DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import {
  PROMPT_LIBRARY_ROWS_ROUTE_V1,
  PromptLibraryCatalogKeyV1Schema,
  PromptLibraryRowsListResponseV1Schema,
} from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import type { PrepareExternalActionRequesterAccountContext } from '@/daemon/externalActions/executeExternalAction';
import { ExternalActionMachineRpcExecutionV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import {
  SOCKET_RPC_EVENTS,
  SocketRpcRequestIdSchema,
  projectSocketRpcTargetAcknowledgementV1,
  resolveSocketRpcSameAccountSessionAuthorizationV1,
  type SocketRpcRequestPayload,
} from '@happier-dev/protocol/socketRpc';
import { dispatchOriginalAccountAction, resolveExternalActionRootInvocationAuthority } from '@/api/externalActionExecutionAuthorization';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { ActionIdSchema, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { StoredTargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { configuration, reloadConfiguration } from '@/configuration';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import * as persistence from '@/persistence';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { readAgentIsolationSnapshot } from '@/daemon/agentIsolation/agentIsolationPolicy';
import { createOtherComputerSignInToken, registerOtherComputerSignInRoute } from '@/testkit/http/otherComputerSignIn';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { PLUGIN_ACTION_EXECUTE_PATH } from '@/plugins/daemon/controlRoutes';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '@/daemon/externalActions/approvalExecutionAuthorization';
import {
  createDaemonExternalActionContributedApprovalReplay,
  createDaemonExternalActionContributedInvoker,
} from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readRequesterAccountActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import {
  withConfiguredDaemonTestHome,
  writeDaemonSettingsFixture,
} from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import {
  createCommittedContributedActionDefinitionLister,
  createCommittedContributedActionSchemaReader,
} from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createTriageGithubChainSource, TRIAGE_CHAIN_PULL_REQUEST_NUMBER } from '@/plugins/runtime/triageReviewChain.composed.testkit';
import {
  createChainReviewerPluginRecipe,
  createChainParentSessionClient,
  CHAIN_REVIEWER_IDENTITY,
  CHAIN_SESSION_AGENT_IDENTITY,
  startChainReviewDaemonAdmission,
} from '@/plugins/runtime/triageReviewChainReviewer.composed.testkit';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { readCurrentMountedAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import {
  createBareGitRemoteFixture,
  createLocalScmRepositoryFixture,
  runScmExecutable,
} from '@/testkit/scm/scmBackendContractFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import {
  registerAccountHomeHttp,
  registerMachineActionHomeHttp,
  registerMachineApprovalDecisionHomeHttp,
} from '@/session/actions/widgetApproval.testkit';
import { createSessionSpawnComposedBoundary } from '@/session/creation/sessionSpawnComposed.testkit';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { createExecutionRunRpcApprovalDeps } from '@/rpc/handlers/executionRuns/createExecutionRunRpcApprovalDeps';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { createCommittedExecutionRunTranscriptPublisher } from '@/agent/runtime/bridges/executionRun/executionRunTranscriptPublisher';
import {
  createSessionRuntimeActivityHomeStub,
  createSessionTranscriptHomeStub,
  createSessionTurnMutationAppliedSocketAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { submitTriageEntrySessionStart } from '../../../../packages/plugins/triage/src/ui/header/startEntrySessionCommand';
import {
  prepareTriagePullRequestReviewContinuationV1,
  settleTriagePullRequestReviewContinuationV1,
} from '../../../../packages/plugins/triage/src/sessions/pullRequestReviewContinuation';
import {
  TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
  TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
} from '../../../../packages/plugins/triage/src/actions/entrySessionProtocol';
import {
  TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1,
  TriageReobserveEntryResultV1Schema,
} from '../../../../packages/plugins/triage/src/actions/reobserveEntryProtocol';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

vi.mock('node:fs/promises', async (importOriginal) => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...filesystem,
    // The test runner can be inside the jobs slice without access to a systemd user bus.
    readFile: (...args: Parameters<typeof filesystem.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/user.slice\n')
      : filesystem.readFile(...args),
  };
});

const accountId = 'triage-chain-owner';
const installedAccountId = 'triage-chain-machine-custodian';
const serverId = 'srv_triage_chain';
const machineId = 'triage-chain-machine';
const origin = 'https://triage-review-chain.test';
const tokenForAccount = (
  requesterAccountId: string,
  kind: 'account' | 'terminal' = 'account',
) =>
  `e30.${Buffer.from(
    JSON.stringify({
      sub: requesterAccountId,
      tokenEpoch: 0,
      provenance: {
        v: 1,
        kind,
        authority: kind === 'account' ? 'present_user' : 'account_automation',
      },
    }),
  ).toString('base64url')}.fixture`;
const token = tokenForAccount(accountId);
const credentials = {
  token,
  encryption: null,
  credentialProvenance: 'stored_session' as const,
};
const requesterTerminalCredentials = {
  ...credentials,
  token: tokenForAccount(accountId, 'terminal'),
};
const installedCredentials = {
  ...credentials,
  token: tokenForAccount(installedAccountId, 'terminal'),
};
const foreignCredentials = {
  ...credentials,
  token: tokenForAccount('another-account'),
};
const admittedFixtureAccounts = new Map([
  [credentials.token, accountId],
  [requesterTerminalCredentials.token, accountId],
  [installedCredentials.token, installedAccountId],
]);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetActiveAccountSettingsSnapshotForTests();
});

it(
  'carries an admitted different Account through the Triage Review start and refuses foreign or absent custody',
  async () =>
    withConfiguredDaemonTestHome(
      {
        prefix: 'triage-review-chain-',
        machineId,
        env: {
          HAPPIER_ACTIVE_SERVER_ID: serverId,
          HAPPIER_SERVER_URL: origin,
          HAPPIER_WEBAPP_URL: origin,
        },
      },
      async ({ homeDir }) => {
        let installedAccount = { accountId, credentials: requesterTerminalCredentials };
        vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
        await writeDaemonSettingsFixture(homeDir, {
          activeServerId: serverId,
          servers: {
            [serverId]: {
              id: serverId,
              name: 'Triage chain Home',
              serverUrl: origin,
              webappUrl: origin,
              createdAt: 1,
              updatedAt: 1,
              lastUsedAt: 1,
            },
          },
          machineIdByServerId: { [serverId]: machineId },
        });
        reloadConfiguration();
        await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: serverId,
          observation: 'exact',
          descriptor: {
            v: 1,
            homeServerIdentityId: serverId,
            canonicalServerUrl: origin,
            revision: 1,
            endpoints: [{ kind: 'https', url: origin }],
          },
        });
        expect(configuration.activeServerId).toBe(serverId);
        expect(configuration.apiServerUrl).toBe(origin);
        // Approved replay reads this Machine's saved installation identity.
        const installation = await readOrCreateInstallationIdentity();
        const { installationId } = installation;
        const keys = {
          publicKey: decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url'),
          secretKey: decodeBase64(installation.privateKey, 'base64url'),
        };
        // The local client uses the requester's login to administer the source.
        // The receiving Machine executor and its publication use its custodian.
        await persistence.writeStoredCredentialsForServerId(serverId, requesterTerminalCredentials);
        const repository = createLocalScmRepositoryFixture({
          executable: 'git',
          repoMode: '.git',
          prefix: 'triage-chain-repository-',
        });
        const remote = createBareGitRemoteFixture('triage-chain-remote-');
        const git = (...args: string[]) =>
          runScmExecutable(repository.rootPath, 'git', args);
        const baseSha = repository.headCommit;
        await writeFile(
          join(repository.rootPath, repository.trackedPath),
          'base\nreviewable change\n',
        );
        git('add', repository.trackedPath);
        git('commit', '-m', 'pull request change');
        const headSha = git('rev-parse', 'HEAD');
        git(
          'remote',
          'add',
          'origin',
          'https://github.com/octo-org/example-app.git',
        );
        git(
          'config',
          `url.${remote.remotePath}.insteadOf`,
          'https://github.com/octo-org/example-app.git',
        );
        git(
          'push',
          'origin',
          `${baseSha}:refs/heads/main`,
          `${headSha}:refs/heads/frame-pump`,
          `${headSha}:refs/pull/${TRIAGE_CHAIN_PULL_REQUEST_NUMBER}/head`,
        );
        // Fetch uses the local bare transport; Git's publish URL remains
        // recognizable to the real hosting-provider detector.
        git(
          'remote',
          'set-url',
          '--push',
          'origin',
          'git@github.com:octo-org/example-app.git',
        );
        git('checkout', '--detach', baseSha);

        const app = fastify();
        const reviewCommentAccounts: string[] = [];
        const artifactRequests: Array<{ path: string; account: string | undefined }> = [];
        type PreparedComment = ReturnType<typeof deriveReviewCommentStructuralMutationV1>['records'][number];
        const preparedComments = new Map<string, PreparedComment>();
        const committedComments: PreparedComment[] = [];
        for (const phase of ['prepareBatch', 'commitBatch'] as const) {
          app.post(`/v1/reviews/comments/mutations/${phase}`, async (request, reply) => {
            const requester = admittedFixtureAccounts.get(request.headers.authorization?.slice('Bearer '.length) ?? '');
            reviewCommentAccounts.push(requester ?? 'unrecognized');
            if (requester !== accountId) return reply.code(403).send();
            const { items } = ReviewCommentMutationBatchRequestV1Schema.parse(request.body);
            return { items: items.map(item => {
              if (!item.principalHeader) throw new Error('Review comment has no signed principal');
              const principal = ReviewCommentPrincipalHeaderV1Schema.parse(
                JSON.parse(Buffer.from(item.principalHeader, 'base64url').toString('utf8')),
              );
              if (phase === 'prepareBatch') {
                const prepared = ReviewCommentPrepareMutationRequestV1Schema.parse(item.input);
                const receipt = randomUUID();
                const { records } = deriveReviewCommentStructuralMutationV1({
                  mutation: prepared.mutation, accountId: requester, actor: principal.actor,
                  current: [], runtime: { now: Date.now, createId: prefix => `${prefix}-${randomUUID()}` },
                });
                const [record] = records;
                if (!record) throw new Error('Review comment mutation did not prepare a record');
                preparedComments.set(receipt, record);
                return { ok: true, value: { v: 1, receipt, request: prepared, records, replayed: false, failed: [] } };
              }
              const committed = ReviewCommentCommitMutationRequestV1Schema.parse(item.input);
              const record = preparedComments.get(committed.receipt);
              if (!record) throw new Error('Review comment commit has no preparation');
              committedComments.push(record);
              return { ok: true, value: { v: 1, comments: committed.records.map(({ sensitiveEnvelope }) => ({
                v: 1, structural: record.structural, sensitiveEnvelope,
              })), replayed: false, failed: [] } };
            }) };
          });
        }
        const homeErrors: unknown[] = [];
        app.addHook('onError', async (request, _reply, error) => {
          homeErrors.push({
            url: request.url,
            message: error.message,
            stack: error.stack,
          });
        });
        app.addHook('onRequest', async (request, reply) => {
          const path = request.url.split('?')[0];
          const requester = admittedFixtureAccounts.get(request.headers.authorization?.slice('Bearer '.length) ?? '');
          if (path.startsWith('/v1/artifacts/')) artifactRequests.push({ path, account: requester });
          if (path !== '/v1/account/profile') return;
          return requester ? reply.send({ id: requester }) : reply.code(403).send();
        });
        let accountSettings = accountSettingsParse({});
        const publishAccountSettings = () => setActiveAccountSettingsSnapshot({
          source: 'network',
          settings: accountSettings,
          rawSettings: accountSettings,
          settingsVersion: 1,
          loadedAtMs: 1,
          settingsSecretsReadKeys: [],
          scopeKey: resolveAccountSettingsScopeKey({ token: token }),
        });
        publishAccountSettings();
        const actionsSettingsProvider = createActionSettingsProvider({
          getAccountSettings: () => accountSettings,
        });
        const homeFeatures = registerAccountHomeHttp(app, {
          accountId,
          serverId,
          get settings() { return accountSettings; },
        });
        const features = FeaturesResponseSchema.parse({
          ...homeFeatures,
          features: {
            ...homeFeatures.features,
            execution: { runs: { enabled: true } },
            connectedServices: { enabled: true },
            sharing: { session: { enabled: true } },
            plugins: { enabled: true },
          },
          capabilities: {
            ...homeFeatures.capabilities,
            encryption: {
              ...homeFeatures.capabilities.encryption,
              storagePolicy: 'optional',
              allowAccountOptOut: true,
              defaultAccountMode: 'plain',
            },
            connectedServices: { qualifiedAccounts: { protocolVersion: 4 } },
            session: {
              ...homeFeatures.capabilities.session,
              runtimeActivity: {
                protocolVersion: SESSION_SYNC_PROTOCOL_VERSION_RUNTIME_ACTIVITY,
              },
              pendingInput: {
                protocolVersion: CURRENT_PENDING_INPUT_PROTOCOL_VERSION,
              },
              publisherAuthority: { protocolVersion: 1 },
            },
          },
        });
        app.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
        // Work on another person's Machine runs with the sign-in Home makes for it.
        registerOtherComputerSignInRoute(app);
        const otherComputerToken = createOtherComputerSignInToken(accountId, machineId);
        admittedFixtureAccounts.set(otherComputerToken, accountId);
        app.get(SESSION_FOLLOW_HTTP_PATHS_V1.preferences, async () =>
          SessionAutoFollowPreferencesResponseSchema.parse({
            ...DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1,
            runReportPolicy: { preset: 'important' },
          }),
        );
        let promptLibraryRowsReadable = true;
        const promptLibraryReaders: Array<'requester' | 'requester-terminal' | 'installed'> = [];
        app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async (request, reply) => {
          const bearer = request.headers.authorization;
          if (bearer === `Bearer ${credentials.token}` || bearer === `Bearer ${otherComputerToken}`) promptLibraryReaders.push('requester');
          else if (bearer === `Bearer ${requesterTerminalCredentials.token}`) promptLibraryReaders.push('requester-terminal');
          else if (bearer === `Bearer ${installedCredentials.token}`) promptLibraryReaders.push('installed');
          else return reply.code(403).send();
          if (!promptLibraryRowsReadable) return reply.code(403).send();
          return PromptLibraryRowsListResponseV1Schema.parse({
            status: 'listed',
            rows: PromptLibraryCatalogKeyV1Schema.options.filter(key => key !== 'role-overrides').map((key) => ({
              key,
              revision: 1,
              content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
            })),
          });
        });
        app.get('/v1/features', async () => features);
        app.get('/v1/features/authenticated', async () => features);
        const projectRows = createProjectAccountRowsHttpBoundary([]);
        for (const operation of ['list', 'read', 'mutate']) {
          app.post(
            `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/${operation}`,
            async (request, reply) => {
              const result = await projectRows(request.url, request.body);
              return reply.code(result.status).send(result.data);
            },
          );
        }
        app.post('/v1/home/governance/get', async (request) => {
          expect(
            HomeGovernanceGetInputV1Schema.parse(request.body).projection,
          ).toBe('session_defaults');
          return HomeSessionDefaultsProjectionV1Schema.parse({
            homeDefaults: null,
          });
        });
        const nativeFetch = globalThis.fetch;
        vi.stubGlobal(
          'fetch',
          async (
            input: Parameters<typeof fetch>[0],
            init?: Parameters<typeof fetch>[1],
          ) => {
            const url = new URL(
              typeof input === 'object' && 'url' in input
                ? input.url
                : String(input),
            );
            if (
              url.origin === origin &&
              url.pathname.startsWith('/v1/features')
            )
              return Response.json(features);
            return nativeFetch(input, init);
          },
        );
        const machineMetadata = MachinePublishedMetadataV1Schema.parse({
          host: 'chain-fixture',
          platform: process.platform,
          happyCliVersion: '0.0.0-test',
          homeDir,
          happyHomeDir: homeDir,
        });
        const readAgentIsolation = () =>
          readAgentIsolationSnapshot({
            metadata: {
              status: 'ready',
              metadata: machineMetadata,
              metadataVersion: 1,
            },
            daemonState: null,
            runtimeId: undefined,
            platform: process.platform,
          });
        app.get(`/v1/machines/${machineId}`, async () => ({
          machine: {
            id: machineId,
            active: true,
            installationId,
            installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString(
              'base64url',
            ),
            kind: 'persistent',
            managedMachineRef: null,
            storageMode: 'plain',
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            metadata: encodePlainMachineStoredContent(machineMetadata),
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
            revokedAt: null,
            replacedByMachineId: null,
            access: {
              custodian: { accountId: installedAccount.accountId, displayName: 'Machine custodian' },
              role: 'manage',
              resourceMode: 'plain',
              accessState: 'ready',
            },
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: {
              sessionSpawn: { protocolVersions: [1, 2, 3, 4] },
              sessionSpawnPlacementOrigin: { protocolVersions: [1] },
            },
          },
        }));
        const transcript: unknown[] = [];
        const transportFailures: unknown[] = [];
        const transportResults: unknown[] = [];
        const runAdmissions: Array<Readonly<{ accountId: string; custodianAccountId: string }>> = [];
        const reviewActionOutcomes: unknown[] = [];
        const activityHome = createSessionRuntimeActivityHomeStub({
          machineId,
        });
        const transcriptHome = createSessionTranscriptHomeStub();
        const parentSessions: ReturnType<
          typeof createChainParentSessionClient
        >[] = [];
        let sessionSocketOrigin: string | undefined;
        const sessionNetworkPeers = new Map<string, RpcHandlerManager>();
        let prepareSessionRequesterAccountContext:
          | PrepareExternalActionRequesterAccountContext
          | undefined;
        const runManagers: ExecutionRunHostBridge[] = [];
        const spawn = createSessionSpawnComposedBoundary({
          machineId,
          serverId,
          accountId,
          credentials,
          requesterBootstrapBoundary: {
            get installedCredentials() { return installedAccount.credentials; },
            serverId,
            serverHttpBaseUrl: origin,
            happyHomeDir: homeDir,
            getObservedServerIdentityId: () => serverId,
          },
          onSpawn: async (request) => {
            // An approved start by the installed Account itself carries no separate
            // requester; a named one can only be this same person.
            const ownAttribution = { accountId, machineId, installationId, serverId };
            expect(installedAccount.accountId).toBe(accountId);
            expect(request.requesterWorkAttributionV1 ?? ownAttribution).toMatchObject(ownAttribution);
            const sessionId = request.existingSessionId!;
            // A Session's host keeps the sign-in it was started with.
            const hostAccount = installedAccount;
            expect(spawn.sessionAccountIds.get(sessionId)).toBe(accountId);
            if (!prepareSessionRequesterAccountContext)
              throw new Error('Missing Home Session requester custody owner');
            const bornRow = spawn.sessions.get(sessionId);
            if (!bornRow || !sessionSocketOrigin)
              throw new Error(
                'Missing committed parent Session or Home socket',
              );
            const parentSession = createChainParentSessionClient({
              row: bornRow,
              credentials,
              machineId,
              socketOrigin: sessionSocketOrigin,
              actionsSettingsProvider,
            });
            parentSessions.push(parentSession);
            const permissionHandler = createProviderEnforcedPermissionHandler({
              session: parentSession,
              logPrefix: '[triage-review-chain]',
              getAccountSettings: () => accountSettings,
            });
            permissionHandler.setPermissionMode('read-only');
            parentSession.setSessionRuntimeControls({
              readPermissionHandler: () => permissionHandler,
            });
            // The real client owns parent custody and transcript publication.
            // Home routes Run RPC only to this observed receiver; the client's
            // ordinary Run registrar is unused and closes with the client.
            const sessionRpc = new RpcHandlerManager({
              scopePrefix: sessionId,
              scopeKind: 'session',
              localMachineId: machineId,
              encryptionMode: 'plain',
              authorizeRequest: createSessionRpcAuthorization({
                sessionId,
                localMachineId: machineId,
                serverUrl: origin,
                isClosed: () => false,
                readHomeServerIdentityId: () => serverId,
              }),
              prepareRequesterAccountContext:
                prepareSessionRequesterAccountContext,
              logger() {},
            });
            sessionNetworkPeers.set(sessionId, sessionRpc);
            const resolveHostAccountSettings = createExecutionRunAccountSettingsSnapshotResolver({
              machineId,
              serverHttpBaseUrl: origin,
              readCredentials: async () => hostAccount.credentials,
              isOwnerCurrent: () => sessionNetworkPeers.has(sessionId),
              onSettings: () => {},
            });
            registerExecutionRunRpcHandlers(sessionRpc, {
              sessionId,
              cwd: request.directory,
              machineId,
              serverId,
              serverUrl: origin,
              runtimeAccountId: hostAccount.accountId,
              parentProvider: readAgentRoutingIdForContributionIdentity(
                indexAgentRoutingIdsByContributionIdentity(
                  source!.runtime.registry.contributes.agentDefinitionsById.values(),
                ),
                CHAIN_SESSION_AGENT_IDENTITY,
              )!,
              readPromptCredentials: async () => hostAccount.credentials,
              // As the Session host does: its own sign-in, with that Account's opened Settings.
              resolveOwnAccountActionExecutor: async signal => {
                await resolveHostAccountSettings({ signal });
                return createCliActionExecutor({
                  token: hostAccount.credentials.token,
                  credentials: hostAccount.credentials,
                  mode: 'plain',
                  ctx: null,
                  sessionId,
                  serverId,
                  serverIdentityId: serverId,
                  serverHttpBaseUrl: origin,
                  actionsSettingsProvider,
                  resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features }),
                  savedSecretOperationContext: resolveHostAccountSettings.readOperationContext() ?? undefined,
                });
              },
              actionApprovalDeps: createExecutionRunRpcApprovalDeps({
                readCredentials: async () => hostAccount.credentials,
              }),
              resolveRunReportPolicy: createSessionRunReportPolicyReader({
                serverId,
                serverHttpBaseUrl: origin,
                accountId,
                readCredentials: async () => credentials,
                isCurrent: () => sessionNetworkPeers.has(sessionId),
              }),
              resolveAccountSettings: async () => accountSettings,
              resolveAccountSettingsSnapshot: resolveHostAccountSettings,
              readRequesterWorkAttributionV1: async () =>
                request.requesterWorkAttributionV1 ?? null,
              sessionInteractionHost: {
                session: parentSession,
                machineId,
                permissionHandler,
                readOwnerAccountCredentials: async () => credentials,
              },
              getPermissionRequestStore: () =>
                parentSession.getAgentStateRequestStore(),
              sendAcp: createCommittedExecutionRunTranscriptPublisher({
                enqueueAgentMessageCommitted:
                  parentSession.enqueueAgentMessageCommitted.bind(
                    parentSession,
                  ),
                readParentToolNormalizationSource: () => null,
              }),
              onManagerCreated: (manager) => {
                runManagers.push(manager);
              },
            });
          },
        });
        spawn.installRoutes(app);
        const rpc = new RpcHandlerManager({
          scopePrefix: machineId,
          encryptionMode: 'plain',
          logger() {},
          authorizeRequest: (request) =>
            authorizeMachineRpcRequest(request, {
              machineId,
              resolveHomeServerIdentityId: async () => serverId,
              resolveCustodianAccountId: async () => installedAccount.accountId,
              resolveInstallationId: () => installationId,
              readAgentIsolation,
              verifyMachineAdmission: async ({ context: admission }) =>
                (admission.actorAccountId === accountId || admission.actorAccountId === installedAccountId) &&
                admission.custodianAccountId === installedAccount.accountId,
            }),
        });
        const filesystem = createFilesystemEffectAdmission({
          readAgentIsolation,
          resolveHomeServerIdentityId: async () => serverId,
          resolveHostIdentity: async () => ({
            machineId,
            installationId,
            custodianAccountId: installedAccount.accountId,
          }),
        });
        registerScmHandlers(rpc, repository.rootPath, {
          machineId,
          selectWorkspaceSource: filesystem.selectWorkspaceSource,
          admitWorkspaceSource: filesystem.rpc,
          resolveRequester: filesystem.resolveRpcRequester,
        });
        spawn.registerHandlers(rpc, filesystem);
        registerCapabilitiesHandlers(rpc, {
          filesystemEffectAdmission: filesystem,
        });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
          resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: serverId, machineId }),
          resolveAccountPluginExecutionSelection: (pluginId, signal) =>
            readCurrentMountedAccountPluginExecutionSelection({
              pluginId,
              runtime: { credentials: installedAccount.credentials, serverHttpBaseUrl: origin, isCurrent: async () => true },
              ...(signal ? { signal } : {}),
            }),
        });
        const direct = { machineId, invoke: rpc.invokeLocal.bind(rpc) };
        const definitions = createCommittedContributedActionDefinitionLister();
        const daemonWork = new AbortController();
        const createDaemonExecutor = (
          receiverCredentials: persistence.StoredCredentials,
          requesterAccountContext?: RequesterAccountActionContext,
        ) => {
          const approvalOriginCurrentness = (source: persistence.StoredCredentials) =>
            createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
              credentials: source, machineId, serverId, serverApiUrl: origin,
            });
          const isApprovalExecutionOriginCurrent = approvalOriginCurrentness(receiverCredentials);
          const prepareApprovalExecutionAuthorization = createDaemonApprovalExecutionAuthorizationPreparer({
            receivingCustody: testAccountActionCustody,
            machineId, serverId, serverBaseUrl: origin, requesterAccountContext,
            daemonWorkSignal: daemonWork.signal,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
            prepareRequesterAccountContext: async request =>
              await prepareSessionRequesterAccountContext?.(request) ?? null,
          });
          const invokeContributedAction = createDaemonExternalActionContributedInvoker();
          return createCliActionExecutorHarness(
          {
            token: receiverCredentials.token,
            credentials: receiverCredentials,
            mode: 'plain',
            ctx: null,
            sessionId: '',
            serverId,
            serverIdentityId: serverId,
            serverHttpBaseUrl: origin,
            runtimeActionMachineId: machineId,
            actionsSettingsProvider,
            machineActionDirectTargetTransport: direct,
            savedSecretOperationContext: requesterAccountContext?.savedSecretOperationContext,
            externalActionMachineInstallationId: installationId,
            externalActionMachineRequestPrivateKey: keys.secretKey,
            resolveServerFeaturesSnapshot: async () => ({
              status: 'ready',
              features,
            }),
          },
          {
            invokeContributedAction: request => invokeContributedAction(request, receiverCredentials),
            isApprovalExecutionOriginCurrent,
            prepareApprovalExecutionAuthorization,
            targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
              credentials: receiverCredentials,
              isApprovalExecutionOriginCurrent,
              prepareApprovalExecutionAuthorization,
              resolvePreparedApprovalExecutionOriginCurrentness: authorization => {
                const requester = readRequesterAccountActionContext(authorization);
                return requester && approvalOriginCurrentness(requester.credentials);
              },
            }),
            listContributedActionDefinitions: definitions,
            readContributedActionSchemas:
              createCommittedContributedActionSchemaReader(definitions),
          },
          );
        };
        const requesterRoot = createDaemonExecutor(credentials);
        const installedRoot = createDaemonExecutor(installedCredentials);
        const daemon = await startChainReviewDaemonAdmission({
          happyHomeDir: homeDir,
          serverId,
          machineId,
        });
        // These are the actual daemon's published OS-boundary bytes.
        const daemonState = JSON.parse(
          await readFile(daemon.statePath, 'utf8'),
        ) as Record<string, unknown>;
        await writeFile(
          daemon.statePath,
          JSON.stringify({ ...daemonState, machineId, accountId }),
        );
        const restoreHttp = installAxiosFastifyAdapter({ app, origin });
        let source:
          | Awaited<ReturnType<typeof createTriageGithubChainSource>>
          | undefined;
        let terminalDaemon: ReturnType<typeof createDaemonControlApp> | undefined;
        try {
          const accountExecutor = createCliActionExecutor({
            token,
            credentials,
            mode: 'plain',
            ctx: null,
            sessionId: '',
            serverId,
            serverIdentityId: serverId,
            serverHttpBaseUrl: origin,
            actionsSettingsProvider,
            resolveServerFeaturesSnapshot: async () => ({
              status: 'ready',
              features,
            }),
            // The placement owner tries real Account Actions first. Its remote
            // port models the UI's Home transport, using real signed admission.
            requestPluginActionExecution: async (
              request,
              options,
              invocation,
            ) => {
              if (!invocation)
                throw new Error('Missing original Action identity');
              const context = invocation.context;
              if (!context?.authority)
                throw new Error('Missing admitted caller authority');
              return {
                matched: true,
                result: await dispatchOriginalAccountAction({
                  actionId: ActionIdSchema.parse(invocation.actionId),
                  input: request.input,
                  requestId: request.actionRequestId ?? randomUUID(),
                  target: context?.externalActionTarget ?? {
                    kind: 'machine',
                    machineId,
                  },
                  credentials,
                  serverHttpBaseUrl: origin,
                  serverIdentityId: serverId,
                  authority: context?.authority,
                  signal: options?.signal,
                  invocation: {
                    caller: { kind: 'host' },
                    surface: request.surface,
                    authority: context.authority,
                  },
                }),
              };
            },
          });
          const machineReceiver = {
            machineId,
            serverId,
            serverIdentityId: serverId,
            serverHttpBaseUrl: origin,
            accountId,
            credentials,
            installation,
            readInstalledAccount: () => installedAccount,
            get executor() { return installedAccount.accountId === accountId ? requesterRoot.executor : installedRoot.executor; },
            createRequesterExecutor: (admitted: RequesterAccountActionContext) =>
              createDaemonExecutor(admitted.credentials, admitted).executor,
          };
          // The person's decision has its own Home route. The Action route below
          // is registered last, so its Home socket carries the Session RPCs.
          await registerMachineApprovalDecisionHomeHttp(app, machineReceiver);
          await registerMachineActionHomeHttp(app, {
            ...machineReceiver, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
          });
          await registerMachineActionHomeHttp(app, {
            ...machineReceiver, actionId: 'review.engines.list',
          });
          await registerMachineActionHomeHttp(app, {
            ...machineReceiver,
            executionAuthorizationRefusals: [
              {
                token: foreignCredentials.token,
                statusCode: 403,
                body: {
                  error: 'credential_scope_denied',
                  failureCause: {
                    phase: 'execution_authorization',
                    errorClass: 'Error',
                    errorCode: 'machine_manage_required',
                    httpStatus: null,
                  },
                },
              },
            ],
            actionId: 'action.invoke',
            configureScopedRpcNetwork: ({
              server,
              issued,
              prepareRequesterAccountContext,
            }) => {
              prepareSessionRequesterAccountContext =
                prepareRequesterAccountContext;
              const socketAddress = server.httpServer.address();
              if (!socketAddress || typeof socketAddress === 'string')
                throw new Error('Missing listening Home socket address');
              sessionSocketOrigin = `http://127.0.0.1:${socketAddress.port}`;
              server.use((peer, next) => {
                next(admittedFixtureAccounts.has(peer.handshake.auth.token)
                  ? undefined
                  : new Error('Fixture Home socket bearer refused'));
              });
              server.on('connection', (peer) => {
                peer.onAny((event: string, ...args: unknown[]) => {
                  if (event === SOCKET_RPC_EVENTS.REGISTER) {
                    const registration = args[0];
                    if (
                      registration &&
                      typeof registration === 'object' &&
                      'method' in registration &&
                      typeof registration.method === 'string'
                    )
                      peer.emit(SOCKET_RPC_EVENTS.REGISTERED, {
                        method: registration.method,
                      });
                    return;
                  }
                  const acknowledge = args.at(-1);
                  try {
                    const answer =
                      event === 'session-turn-mutation'
                        ? createSessionTurnMutationAppliedSocketAck(
                            SessionTurnMutationV1Schema.parse(args[0]),
                          )
                        : (activityHome.answer(event, args[0]) ??
                          transcriptHome.answer(event, args[0]));
                    if (answer !== null && typeof acknowledge === 'function') {
                      if (
                        event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 ||
                        event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1
                      )
                        transcript.push(args[0]);
                      acknowledge(answer);
                    }
                  } catch (error) {
                    transportFailures.push({
                      event,
                      code: 'fixture_parent_session_ack_failed',
                      error:
                        error instanceof Error ? error.message : String(error),
                    });
                    if (typeof acknowledge === 'function')
                      acknowledge({ ok: false, error: 'invalid_request' });
                  }
                });
                peer.on(
                  SOCKET_RPC_EVENTS.CALL,
                  (
                    packet: SocketRpcRequestPayload,
                    acknowledge: (response: unknown) => void,
                  ) => {
                    let phase = 'session_peer';
                    void (async () => {
                      const separator = packet.method.indexOf(':');
                      const sessionId = packet.method.slice(0, separator);
                      const method = packet.method.slice(separator + 1);
                      const manager = sessionNetworkPeers.get(sessionId);
                      if (!manager)
                        throw new Error('Home has no born Session RPC peer');
                      phase = 'signed_execution';
                      const execution =
                        packet.externalActionExecution === undefined
                          ? undefined
                          : ExternalActionMachineRpcExecutionV1Schema.parse(
                              packet.externalActionExecution,
                            );
                      if (execution) {
                        expect(
                          issued.get(execution.authorization.token)?.binding,
                        ).toEqual(execution.authorization.binding);
                        expect(
                          verifyExternalActionMachineRpcRequestV1({
                            authorizationToken: execution.authorization.token,
                            requesterAccountContext:
                              execution.authorization.requesterAccountContext,
                            reviewedChild: execution.reviewedChild,
                            effectActionId: execution.effectActionId,
                            target: execution.target,
                            installationId: execution.installationId,
                            event: SOCKET_RPC_EVENTS.CALL,
                            method: packet.method,
                            requestId: SocketRpcRequestIdSchema.parse(
                              packet.requestId,
                            ),
                            params: packet.params,
                            signature: execution.machineSignature,
                            publicKey: keys.publicKey,
                          }),
                        ).toBe(true);
                        if (method === 'execution.run.start') {
                          const { accountId, custodianAccountId } = execution.authorization.binding;
                          runAdmissions.push({ accountId, custodianAccountId });
                        }
                      }
                      phase = 'session_authorization';
                      const authorization =
                        resolveSocketRpcSameAccountSessionAuthorizationV1(
                          method,
                          sessionId,
                          // Home admits Agent work for a signed Action, or for the Session owner's own sign-in.
                          { admittedAgentStart: execution !== undefined
                            || admittedFixtureAccounts.get(peer.handshake.auth.token) === accountId },
                        );
                      if (!authorization)
                        throw new Error(
                          'Session RPC requires a separate Home admission',
                        );
                      phase = 'session_receiver';
                      const result = await runWithServerHttpBaseUrl(
                        origin,
                        () =>
                          manager.handleRequest(
                            {
                              method: packet.method,
                              params: packet.params,
                              requestId: packet.requestId,
                              authorization,
                              ...(execution
                                ? {
                                    callerAuthority:
                                      resolveExternalActionRootInvocationAuthority(
                                        execution.authorization,
                                      ),
                                    callerInputAuthorization:
                                      execution.authorization,
                                    ...(execution.authorization.binding
                                      .sessionActionOrigin
                                      ? {
                                          sessionActionOrigin:
                                            execution.authorization.binding
                                              .sessionActionOrigin,
                                        }
                                      : {}),
                                  }
                                : {}),
                            },
                            undefined,
                            'authenticated_home_socket',
                          ),
                      );
                      transportResults.push({
                        method: packet.method,
                        ...(result &&
                        typeof result === 'object' &&
                        'errorCode' in result
                          ? { errorCode: result.errorCode }
                          : {}),
                        ...(method === 'execution.run.start' && result && typeof result === 'object' && 'details' in result
                          ? { details: result.details }
                          : {}),
                      });
                      acknowledge(
                        projectSocketRpcTargetAcknowledgementV1(result),
                      );
                    })().catch(() => {
                      transportFailures.push({
                        method: packet.method,
                        phase,
                        code: 'fixture_session_rpc_delivery_failed',
                      });
                      acknowledge({
                        ok: false,
                        errorCode: 'fixture_session_rpc_delivery_failed',
                        error: 'Session RPC delivery failed',
                      });
                    });
                  },
                );
              });
            },
          });
          source = await createTriageGithubChainSource({
            app,
            origin,
            accountId,
            serverId,
            machineId,
            credentials,
            baseSha,
            headSha,
            changedPath: repository.trackedPath,
            readPullRequestPatch: (head) => {
              const diff = git('diff', baseSha, head);
              return diff.slice(diff.indexOf('@@'));
            },
            happyHomeDir: homeDir,
            controller: pluginReloadController,
            additionalPlugins: [
              createChainReviewerPluginRecipe({
                observeReviewAction: (payload) =>
                  reviewActionOutcomes.push(payload.outcome),
              }),
            ],
            runtimeOptions: {
              resolveAuthenticatedAccountId: async () => installedAccount.accountId,
              externalActionHomeBinding: {
                serverId,
                serverIdentityId: serverId,
                externalActionMachineInstallationId: installationId,
                externalActionMachineRequestPrivateKey: keys.secretKey,
              },
              machineActionDirectTargetTransport: direct,
            },
          });
          const readArtifactBody = (artifactId: string): unknown => {
            const row = source!.artifacts.read(artifactId);
            if (!row) throw new Error('The Account has no such record');
            const content = decodePlainArtifactStoredContent(row.body);
            if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string')
              throw new Error('The Account record has no readable body');
            return JSON.parse(content.body);
          };
          const readSavedApproval = (artifactId: string) =>
            StoredTargetActionApprovalRequestV1Schema.parse(readArtifactBody(artifactId));
          const receiveMachine = async (
            params: Parameters<typeof machineRpc.callExactMachineRpc>[0],
          ) => {
            expect(params.machineId).toBe(machineId);
            const context = params.externalAction?.context;
            const authorization = context?.externalActionExecutionAuthorization;
            // Home also classifies ordinary authenticated Machine RPC. Native
            // folder preflight deliberately uses that route without an Action
            // envelope; no unsigned local custody crosses this boundary.
            const bearerAccountId = admittedFixtureAccounts.get(params.credentials.token);
            const actorAccountId = authorization?.binding.accountId ?? bearerAccountId;
            if (!actorAccountId) throw new Error('Fixture Machine RPC bearer refused');
            if (authorization) expect(actorAccountId).toBe(accountId);
            return direct
              .invoke(
                params.method,
                params.prepareRequest
                  ? params.prepareRequest()
                  : params.request,
                {
                  signal: params.signal,
                  localActionContext: params.operationContext ?? context,
                  rpcContext: {
                    callerAuthority:
                      context?.authority ??
                      readAuthTokenProvenance(
                        decodeJwtPayload(params.credentials.token),
                        { allowLegacyHome: false },
                      )?.provenance.authority,
                    ...(authorization
                      ? {
                          callerInputAuthorization: authorization,
                        }
                      : {}),
                    machineAdmission: {
                      actorAccountId,
                      custodianAccountId: installedAccount.accountId,
                      machineId,
                      installationId,
                      role: 'manage',
                      encryptionMode: 'plain',
                    },
                    verifyMachineAdmissionCurrent: async () =>
                      actorAccountId === accountId || actorAccountId === installedAccountId,
                  },
                },
              )
              .then((result) => {
                transportResults.push({
                  method: params.method,
                  ...(result &&
                  typeof result === 'object' &&
                  'errorCode' in result
                    ? { errorCode: result.errorCode }
                    : {}),
                });
                return result;
              })
              .catch((error) => {
                transportFailures.push({
                  method: params.method,
                  error:
                    error instanceof Error
                      ? {
                          name: error.name,
                          message: error.message,
                          stack: error.stack,
                        }
                      : error,
                });
                throw error;
              });
          };
          const signMachineIn = async (account: typeof installedAccount) => {
            installedAccount = account;
            await writeFile(daemon.statePath, JSON.stringify({ ...daemonState, machineId, accountId: account.accountId }));
            await persistence.writeStoredCredentialsForServerId(serverId, account.credentials);
            await source!.reopenRuntime();
          };
          // The requester's own client, on a Machine that may be signed in as someone else.
          const callMachineAsRequester = (
            actionId: Parameters<typeof dispatchOriginalAccountAction>[0]['actionId'],
            input: unknown,
            requestId: string = randomUUID(),
          ) => dispatchOriginalAccountAction({
            actionId, input, requestId, credentials,
            target: { kind: 'machine', machineId },
            serverHttpBaseUrl: origin, serverIdentityId: serverId,
            authority: 'present_user',
            invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
          });
          vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(
            receiveMachine,
          );
          vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(
            receiveMachine,
          );
          await app.ready();
          // A typed command reaches the daemon of this computer over its private control route.
          terminalDaemon = createDaemonControlApp({
            getChildren: () => [],
            machineId,
            controlToken: 'triage-chain-control',
            stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => { throw new Error('A typed command starts through the Action owner'); },
            requestShutdown: () => {},
            onHappySessionWebhook: () => {},
            externalActionApi: {
              receivingCustody: testAccountActionCustody,
              currentServerId: serverId,
              currentAccountId: accountId,
              executor: requesterRoot.executor,
              verifyPat: async () => { throw new Error('A typed command has no API token'); },
              resolveTarget: async () => { throw new Error('A typed plugin command names no other target'); },
              resolveInstallationId: () => installationId,
              resolvePluginExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
            },
            pluginChangeService: {
              requestPluginChange: async () => { throw new Error('No plugin change'); },
              decidePluginChange: async () => { throw new Error('No plugin change'); },
              statusPluginChange: async () => ({ kind: 'expired' }),
              listPendingPluginChanges: async () => ({ changes: [] }),
              shutdown: async () => {},
            },
          });
          const executeTypedCommand = async (
            action: string | { pluginId: string; localId: string }, actionInput: unknown,
          ) => {
            const ref = typeof action === 'string' ? { pluginId: 'happier.triage', localId: action } : action;
            const response = await terminalDaemon!.inject({
              method: 'POST', url: PLUGIN_ACTION_EXECUTE_PATH,
              headers: { 'x-happier-daemon-token': 'triage-chain-control' },
              payload: { actionId: `${ref.pluginId}/${ref.localId}`, input: actionInput, surface: 'cli',
                actionRequestId: randomUUID() },
            });
            const { result } = response.json();
            if (!result?.ok) throw Object.assign(new Error(JSON.stringify(response.json())), { failure: result });
            return result.result;
          };
          await runWithServerHttpBaseUrl(origin, async () => {
            const sourceInstanceId =
              await source!.configureSource(accountExecutor);
            for (const scenario of [
              'other-account',
              'unauthenticated',
              'owner',
            ] as const) {
              const birthsBefore = spawn.births.length;
              const managersBefore = runManagers.length;
              const input = source!.buildStartInput({
                sourceInstanceId,
                directory: repository.rootPath,
                agentTarget: {
                  kind: 'agent',
                  identity: CHAIN_SESSION_AGENT_IDENTITY,
                },
              });
              const refusals: unknown[] = [];
              const askedActions: string[] = [];
              const executeAction = async (
                action: string | { pluginId: string; localId: string },
                actionInput: unknown,
              ) => {
                const ref =
                  typeof action === 'string'
                    ? { pluginId: 'happier.triage', localId: action }
                    : action;
                const wrapper = { action: ref, input: actionInput };
                const target = { kind: 'machine' as const, machineId };
                const requestId = randomUUID();
                const birthsAtAsk = spawn.births.length;
                const runsAtAsk = runManagers.flatMap(manager => manager.listPublic()).length;
                if (scenario === 'other-account') {
                  // Another client's bearer is refused at Home before it can
                  // acquire this process's Account runtime or Machine custody.
                  const result = await dispatchOriginalAccountAction({
                    actionId: 'action.invoke',
                    input: wrapper,
                    requestId,
                    target,
                    credentials: foreignCredentials,
                    serverHttpBaseUrl: origin,
                    serverIdentityId: serverId,
                    authority: 'present_user',
                    invocation: {
                      caller: { kind: 'host' },
                      surface: 'cli',
                      authority: 'present_user',
                    },
                  });
                  refusals.push(result);
                  throw Object.assign(new Error('Action refused'), {
                    failure: result,
                  });
                }
                if (scenario !== 'unauthenticated') {
                  const asked = installedAccount.accountId === accountId
                    ? await accountExecutor.execute('action.invoke', wrapper, {
                        surface: 'cli',
                        authority: 'present_user',
                        serverId,
                        serverIdentityId: serverId,
                        externalActionTarget: target,
                        actionRequestId: requestId,
                      })
                    : await callMachineAsRequester('action.invoke', wrapper, requestId);
                  const pending = asked.ok
                    ? ActionApprovalRequestCreatedResultSchema.safeParse(asked.result) : undefined;
                  let result = asked;
                  if (pending?.success) {
                    // Nothing starts until this requester answers the saved Ask.
                    askedActions.push(ref.localId);
                    expect(spawn.births).toHaveLength(birthsAtAsk);
                    expect(runManagers.flatMap(manager => manager.listPublic())).toHaveLength(runsAtAsk);
                    const decided = await callMachineAsRequester('approval.request.decide', {
                      artifactId: pending.data.artifactId, decision: 'approve',
                      serverIdentityId: serverId, originServerId: serverId,
                    });
                    // The saved request keeps the outcome this person's client reads.
                    const saved = readSavedApproval(pending.data.artifactId);
                    result = decided.ok
                      ? buildActionExecuteResultFromRecordedApprovalExecution(saved) ?? decided : decided;
                  }
                  if (!result.ok) {
                    refusals.push(result);
                    throw Object.assign(
                      new Error(
                        JSON.stringify({
                          action: ref,
                          requestId,
                          result,
                          transportFailures,
                          homeErrors,
                        }),
                      ),
                      {
                        failure: result,
                      },
                    );
                  }
                  expect(result, JSON.stringify(result)).toMatchObject({
                    ok: true,
                  });
                  return result.result;
                }
                // A contribution has no person-host authority. The real reviewed
                // child port carries policy admission, never requester credentials.
                const context: ActionExecutorContext = {
                  surface: 'cli',
                  authority: 'account_automation',
                  serverId,
                  serverIdentityId: serverId,
                  actionRequestId: requestId,
                  externalActionTarget: target,
                };
                const result = (
                  await executeContributedAction({
                    runtimeRegistry: source!.runtime.registry,
                    actionId: `${ref.pluginId}/${ref.localId}`,
                    input: actionInput,
                    approvalContext: {
                      ...context,
                      hostReviewedChild: createHostReviewedChildPortV1({
                        actionId: 'action.invoke',
                        input: wrapper,
                        context,
                        reviewAdmitted: true,
                      }),
                    },
                    context: { surface: 'cli', invocationSurface: 'cli' },
                  })
                ).result;
                if (!result?.ok) {
                  refusals.push(result);
                  throw Object.assign(new Error('Action refused'), {
                    failure: result,
                  });
                }
                return result.result;
              };
              if (scenario !== 'owner') {
                await expect(
                  submitTriageEntrySessionStart({ executeAction }, input),
                ).rejects.toBeDefined();
                expect(refusals).toEqual(
                  scenario === 'other-account'
                    ? [
                        expect.objectContaining({
                          ok: false,
                          errorCode: 'machine_manage_required',
                          effectAttempted: false,
                          failureCause: expect.objectContaining({
                            errorCode: 'machine_manage_required',
                          }),
                        }),
                      ]
                    : [
                        expect.objectContaining({
                          ok: false,
                          errorCode: 'filesystem_identity_custody_unavailable',
                          data: expect.objectContaining({
                            details: expect.objectContaining({
                              reason: 'requester_identity_unavailable',
                            }),
                          }),
                        }),
                      ],
                );
                expect(spawn.births).toHaveLength(birthsBefore);
                expect(runManagers).toHaveLength(managersBefore);
                continue;
              }
              // The computer's owner types the start: that is the wish, and nothing asks for it again.
              const typed = await submitTriageEntrySessionStart({ executeAction: executeTypedCommand }, input);
              expect(typed, JSON.stringify({ typed, transportResults, transportFailures, homeErrors,
                failures: spawn.failures.map(String) })).toMatchObject({
                type: 'linked', disposition: 'created',
                review: { observed: { baseSha, headSha }, workspace: { serverId, machineId } },
              });
              expect(askedActions).toEqual([]);
              expect(spawn.births).toHaveLength(1);
              expect(runManagers.flatMap(manager => manager.listPublic())).toEqual([]);
              // This person asks to approve both starts from a terminal.
              for (const localId of [
                TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
                TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
              ])
                accountSettings = {
                  ...accountSettings,
                  actionsSettingsV1: setActionApprovalOverride({
                    settings: accountSettings.actionsSettingsV1,
                    actionId: `happier.triage/actions/${localId}`,
                    surface: 'cli',
                    approvalRequired: true,
                  }),
                };
              publishAccountSettings();
              const started = await submitTriageEntrySessionStart(
                { executeAction },
                source!.buildStartInput({
                  sourceInstanceId, directory: repository.rootPath,
                  agentTarget: { kind: 'agent', identity: CHAIN_SESSION_AGENT_IDENTITY },
                }),
              );
              expect(
                started,
                JSON.stringify({
                  started,
                  askedActions,
                  refusals,
                  homeErrors,
                  acceptedWorkspaces: spawn.acceptedWorkspaces.map(
                    ({ sessionId, phase, metadata }) => ({
                      sessionId,
                      phase,
                      path: metadata.path,
                      workspaceId: metadata.workspaceId,
                    }),
                  ),
                  transportFailures,
                  nativeResults: spawn.nativeResults,
                  failures: spawn.failures.map((error) =>
                    error instanceof Error
                      ? {
                          name: error.name,
                          message: error.message,
                          stack: error.stack,
                        }
                      : error,
                  ),
                  httpFailures: spawn.httpFailures.map(({ url, error }) => ({
                    url,
                    error:
                      error instanceof Error
                        ? {
                            name: error.name,
                            message: error.message,
                            stack: error.stack,
                          }
                        : error,
                  })),
                }),
              ).toMatchObject({
                type: 'linked',
                disposition: 'created',
                review: {
                  observed: { baseSha, headSha },
                  workspace: { serverId, machineId },
                },
              });
              if (started.type !== 'linked' || !started.review)
                throw new Error('Expected the retained Review continuation');
              expect(spawn.births).toHaveLength(2);
              const engineId = buildBackendTargetKeyV2({
                kind: 'agent',
                identity: CHAIN_REVIEWER_IDENTITY,
              });
              const enginePicker = await accountExecutor.execute(
                'review.engines.list',
                {
                  sessionId: started.sessionId,
                  includeDisabled: true,
                  engineIds: [engineId],
                  scope: 'worktree',
                },
                {
                  surface: 'cli',
                  authority: 'present_user',
                  serverId,
                  serverIdentityId: serverId,
                  externalActionTarget: {
                    kind: 'session',
                    sessionId: started.sessionId,
                  },
                },
              );
              expect(
                enginePicker,
                JSON.stringify({ enginePicker, transportResults }),
              ).toMatchObject({ ok: true });
              if (!enginePicker.ok)
                throw new Error('Review engine picker refused');
              const inventory = ReviewEngineInventorySchema.parse(
                enginePicker.result,
              );
              expect(inventory.items, JSON.stringify(inventory)).toEqual(
                expect.arrayContaining([
                  expect.objectContaining({
                    value: engineId,
                    enabled: true,
                    available: true,
                  }),
                ]),
              );
              // The page reads the pull request's comparison before it offers the review.
              for (const other of source!.competingEntries) {
                const alternative = TriageReobserveEntryResultV1Schema.parse(await executeAction(
                  TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1,
                  { v: 1, entryRef: other.entryRef, sourceInstanceId, lastKnownLocator: other.locator },
                ));
                expect(alternative).toMatchObject({
                  kind: 'observed', entryRef: other.entryRef,
                  observation: { outcome: { kind: 'present', snapshot: { reviewRevision: { headSha: other.headSha } } } },
                });
              }
              const observed = TriageReobserveEntryResultV1Schema.parse(await executeAction(
                TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1,
                { v: 1, entryRef: input.entryRef, sourceInstanceId,
                  lastKnownLocator: input.display.locator, includeComparisonSource: true },
              ));
              if (observed.kind !== 'observed' || !observed.comparisonSource)
                throw new Error(`The pull request has no comparison: ${JSON.stringify(observed)}`);
              expect(observed).toMatchObject({
                entryRef: input.entryRef,
                observation: { outcome: { kind: 'present', snapshot: { reviewRevision: { baseSha, headSha } } } },
              });
              // The mounted chooser uses the canonical Review composition;
              // this is the person's explicit selection at that UI boundary.
              const prepared =
                await prepareTriagePullRequestReviewContinuationV1(
                  {
                    executeAction,
                    selectActionInput: async (request) => {
                      expect(request).toMatchObject({
                        hostAction: {
                          action: 'review.start',
                          projection: 'composition',
                        },
                        sessionId: started.sessionId,
                      });
                      return {
                        kind: 'reviewComposition',
                        input: ReviewStartInputSchema.parse({
                          reviewers: [
                            {
                              kind: 'engine',
                              engineId,
                              modelSelection: null,
                            },
                          ],
                          instructions: 'Review this captured pull request.',
                        }),
                      };
                    },
                  },
                  {
                    actionId: 'review',
                    sessionId: started.sessionId,
                    review: started.review,
                    instructions: 'Review this captured pull request.',
                    comparisonSource: observed.comparisonSource,
                  },
                  undefined,
                );
              expect(prepared.kind, JSON.stringify({ prepared, homeErrors, transportFailures })).toBe('ready');
              if (prepared.kind !== 'ready')
                throw new Error('The mounted Review chooser did not prepare');
              // The preexisting Session retains its requester's ownership. From here the
              // Machine is signed in as another Account, which admits the new Review.
              await signMachineIn({ accountId: installedAccountId, credentials: installedCredentials });
              promptLibraryRowsReadable = false;
              await expect(executeAction(
                TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, prepared.input,
              )).rejects.toMatchObject({ failure: { errorCode: 'account_role_overrides_unavailable' } });
              expect(transportResults.at(-1)).toMatchObject({
                method: `${started.sessionId}:execution.run.start`,
                errorCode: 'account_role_overrides_unavailable',
                details: { reason: 'forbidden', executionRunStart: { runCreation: 'noRunCreated' } },
              });
              expect(runManagers.flatMap(manager => manager.listPublic())).toEqual([]);
              promptLibraryRowsReadable = true;
              const readsBefore = promptLibraryReaders.length;
              const continuation = settleTriagePullRequestReviewContinuationV1(
                await executeAction(
                  TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
                  prepared.input,
                ),
              );
              expect(
                continuation,
                JSON.stringify({
                  continuation,
                  transportResults,
                  transportFailures,
                  reviewActionOutcomes,
                  homeErrors,
                }),
              ).toMatchObject({
                kind: 'settled',
                result: {
                  status: 'accepted',
                  reviewResult: { results: [{ ok: true }] },
                },
              });
              if (continuation.kind === 'settled')
                expect(continuation.result).not.toHaveProperty('failure');
              expect(promptLibraryReaders.slice(readsBefore)).toContain('requester');
              expect(promptLibraryReaders).not.toContain('installed');
              expect(runManagers.flatMap(manager => manager.listPublic())).toEqual([
                expect.objectContaining({ intent: 'review' }),
              ]);
              for (const manager of runManagers)
                for (const run of manager.listPublic()) {
                  await manager.waitForTerminal(run.runId);
                  expect(manager.get(run.runId)?.requesterReviewPorts).toBeUndefined();
                }
              expect(runManagers.flatMap(manager => manager.listPublic())).toEqual([
                expect.objectContaining({ intent: 'review', status: 'succeeded' }),
              ]);
              expect(runAdmissions).toEqual([
                { accountId, custodianAccountId: installedAccountId },
                { accountId, custodianAccountId: installedAccountId },
              ]);
              expect(daemon.admissionRequests).toEqual(
                expect.arrayContaining([{ status: 200 }]),
              );
              if (
                continuation.kind !== 'settled' ||
                !('review' in continuation.result) ||
                !continuation.result.review
              ) {
                throw new Error(
                  'The launcher did not return an admitted Review',
                );
              }
              const review = continuation.result.review;
              expect(review.reviewId).toEqual(expect.any(String));
              expect(reviewCommentAccounts).toEqual([accountId, accountId]);
              expect(source!.githubWrites).toEqual([]);
              const reviewRecordAccounts = artifactRequests
                .filter(request => request.path === `/v1/artifacts/${review.reviewId}`)
                .map(request => request.account);
              expect(new Set(reviewRecordAccounts)).toEqual(new Set([accountId]));
              expect(committedComments).toMatchObject([{ structural: {
                accountId, reviewId: review.reviewId, sessionId: started.sessionId,
              } }]);
              expect(transcript.length).toBeGreaterThan(0);
              const row = source!.artifacts.read(review.reviewId);
              expect(row?.ownerAccountId).toBe(accountId);
              if (!row)
                throw new Error('The admitted Review was not persisted');
              expect(
                ReviewArtifactHeaderV1Schema.parse(
                  decodePlainArtifactStoredContent(row.header),
                ),
              ).toMatchObject({
                reviewId: review.reviewId,
                requestedBy: { actorKind: 'person', accountId },
              });
              const readReviewRounds = () =>
                ReviewArtifactBodyV1Schema.parse(readArtifactBody(review.reviewId)).rounds;
              const [firstRound] = readReviewRounds();
              expect(firstRound).toMatchObject({ ordinal: 1, state: 'completed', reviewedHead: headSha });
              const firstRun = firstRound?.runs.find(run => run.kind === 'execution');
              if (!firstRun?.sessionId) throw new Error('The first round has no Session Run');
              // The pull request gets another commit; the saved round is all the next one starts from.
              git('checkout', '--detach', headSha);
              await writeFile(join(repository.rootPath, repository.trackedPath), 'base\nreviewable change\nsecond change\n');
              git('commit', '-am', 'pull request follow-up');
              const nextHeadSha = git('rev-parse', 'HEAD');
              git('push', remote.remotePath, `${nextHeadSha}:refs/heads/frame-pump`, `${nextHeadSha}:refs/pull/${TRIAGE_CHAIN_PULL_REQUEST_NUMBER}/head`);
              git('checkout', '--detach', baseSha);
              source!.pullRequest.head.sha = nextHeadSha;
              const nextRound = await callMachineAsRequester(
                REVIEW_NEW_ROUND_ACTION_ID_V1,
                { runId: firstRun.runId, sessionId: firstRun.sessionId },
              );
              expect(nextRound, JSON.stringify({ nextRound, transportResults: transportResults.slice(-6), transportFailures, homeErrors }))
                .toMatchObject({ ok: true });
              if (!nextRound.ok) throw new Error('The next Review round was refused');
              const nextRun = ReviewNativeNewRoundResultV1Schema.parse(nextRound.result);
              expect(nextRun.reviewRound).toMatchObject({ reviewId: review.reviewId, roundOrdinal: 2 });
              const nextManager = runManagers.find(manager => manager.get(nextRun.runId));
              if (!nextManager) throw new Error('The next Review round has no Run');
              await nextManager.waitForTerminal(nextRun.runId);
              expect(runManagers.flatMap(manager => manager.listPublic())).toEqual([
                expect.objectContaining({ runId: firstRun.runId, status: 'succeeded' }),
                expect.objectContaining({ runId: nextRun.runId, intent: 'review', status: 'succeeded' }),
              ]);
              const rounds = readReviewRounds();
              expect(rounds, JSON.stringify(rounds)).toMatchObject([
                { ordinal: 1, state: 'completed', reviewedHead: headSha },
                { ordinal: 2, state: 'completed', reviewedHead: nextHeadSha,
                  runs: [{ kind: 'execution', runId: nextRun.runId, sessionId: started.sessionId }] },
              ]);
              expect(rounds[1]!.comparisonId).not.toBe(rounds[0]!.comparisonId);
              expect(new Set(reviewCommentAccounts)).toEqual(new Set([accountId]));
              // Back on a Machine signed in as this person, their client reads the pull request.
              await signMachineIn({ accountId, credentials: requesterTerminalCredentials });
              const relation = await source!.readRelation(accountExecutor, {
                sourceInstanceId,
                entryRef: input.entryRef,
              });
              expect(relation).toMatchObject({
                kind: 'read',
                admittedReview: review,
                linkedSessions: expect.arrayContaining([
                  expect.objectContaining({ sessionId: started.sessionId }),
                ]),
              });
              expect(refusals).toEqual([
                expect.objectContaining({ ok: false, errorCode: 'account_role_overrides_unavailable' }),
              ]);
              expect(askedActions).toEqual([
                TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
                TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
                TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
              ]);
              expect(transportFailures).toEqual([]);
              expect(spawn.failures).toEqual([]);
              expect(spawn.httpFailures).toEqual([]);
            }
          });
        } finally {
          daemonWork.abort();
          await terminalDaemon?.close();
          sessionNetworkPeers.clear();
          for (const manager of runManagers) await manager.dispose();
          for (const session of parentSessions) await session.close();
          await spawn.close();
          await source?.dispose();
          restoreHttp();
          await daemon.close();
          await app.close();
          await rm(repository.rootPath, { recursive: true, force: true });
          await rm(remote.remotePath, { recursive: true, force: true });
        }
      },
    ),
  // Real authored Account runtime compilation and the full native chain exceed
  // the unit lane's budget. With its second Review round this journey was measured at 288 s.
  480_000,
);
