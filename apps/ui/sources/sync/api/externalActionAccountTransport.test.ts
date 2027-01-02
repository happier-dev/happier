import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { AcpCatalogDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { computeMachineInstallationKeyFingerprintV1, computeMachineInstallationKeyFingerprintsV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { readAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readRunConnectedServiceSelectionV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readTeamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, PROJECT_TRUST_ROUTE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationXWingFixture, installationXWingSeedFixture, machineRowKeysFixture, installationKeyPairFixture, machineMetadataKeysFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, type ProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema,
    type PromptLibraryCatalogKeyV1, type PromptLibraryContentV1, type SkillRulesRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { projectAdmittedSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveSessionComposerSendDestination } from '@/sync/domains/session/input/resolveSessionComposerSendDestination';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionModelSelectionDisposition } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { PROFILE_RECORD_READ_ROUTE_V1, ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { DaemonLocalServiceLauncherSnapshotRequestV1Schema, type DaemonLocalServiceLauncherSnapshotRequestV1,
    type DaemonLocalServiceLauncherSnapshotResponseV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, sealAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import type { WorkflowActionExecute } from '@happier-dev/protocol/actions/executor/types';
import { createUiActionExecutorBoundary, createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { openExternalActionInvocationTransportKeyV1, openRestrictedProjectCopyReceiverV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DaemonProviderConnectionsDescribeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { projectProviderDescribeV1 } from '@happier-dev/protocol/providers/connections/describeProjectionV1';
import { PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    ProviderConnectionsCatalogV1Schema, sealProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { PluginUiSelectedActionInputCarrierV1Schema } from '@happier-dev/protocol/plugins/ui/selectedActionInput';
import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_PROVISIONERS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { bindCallerInput } from '@happier-dev/protocol/actions/executor/callerInput';
import { answerExternalActionAccountForHome, servedMachineActionRelayInstallationPublicKey, servedMachineActionRelayInstallationRecipient } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createHash } from 'node:crypto';
import { bindExternalActionExecutionAuthorizationHttpPathV1, projectExternalActionHttpError, projectExternalActionManagedAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { readExternalActionReviewDocumentSubjectEnvelopeV1, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionRequestEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionProjectSessionDefaultsEnvelopeAdmissionV1, projectExternalActionRegistryAppUpdateEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1, isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, sealMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { RestrictedSpawnBeforeActionSelectionV1Schema } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import nacl from 'tweetnacl';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { openMachineSessionSecretGrantV1, SessionSecretGrantRequestV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { ExternalActionRequesterInvocationV1Schema, openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1, projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewHomeActionInputV2Schema, SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionAuthoringInputV2, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { projectSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { buildWorkspaceSyncMaterializationOpenInputV1, deriveWorkspaceSyncRelationshipId, projectWorkspaceSyncAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { isExternalActionInvocationTransportFrameV2, openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createExistingSessionDirectoryPreflightResult, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1, projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { ExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { readSpawnSessionRpcTimeoutMsFromEnv } from '@/sync/domains/session/spawn/spawnSessionRpcTimeout';
import { createHydratedPlainMachineFixture, createMachineFixture, createMachineMetadataFixture, createMachineReadBatchResponseFixture, createOwnMachineRowFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHostResourceFollowSocketBoundary } from '@/dev/testkit/harness/hostResourceFollowSocketBoundary';
import { keepHyphenatedNameTogether } from '@/utils/sessions/machineDisplayNames';
import { readPresentationNotice, retirePresentationNotice, subscribePresentationNotices } from '@/components/sessions/presentation/presentationNotices';
import { requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { t } from '@/text';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { storage } from '@/sync/domains/state/storageStore';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DESIGN_BUILD_SAVE_ACTION_REF_V1, DESIGN_REPO_LIST_LOCAL_IDS_V1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildActionIdsV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { buildProjectAccountRowPhysicalKeyV1, ProjectAccountRowMutationRequestV1Schema, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { computeWorkspaceSyncPolicyDigest, WorkspaceSyncRelationshipV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { ACTION_OPERATION_GET_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';

const machineProjectionRpc = vi.hoisted(() => ({
    describe: undefined as ReturnType<typeof import('@/dev/testkit/mocks/machineProjectionRpc').answerMachineProjectionDescribeAtRpcBoundary> | undefined,
}));
const launcherRpc = vi.hoisted(() => ({ snapshot: undefined as ((payload: unknown) => unknown) | undefined }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>();
    return {
        ...actual,
        machineRpcWithServerScope: async (request: Parameters<typeof actual.machineRpcWithServerScope>[0]) => {
            if (request.method === 'daemon.localServices.launcher.snapshot' && launcherRpc.snapshot) {
                return launcherRpc.snapshot(request.payload);
            }
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE && machineProjectionRpc.describe) {
                return machineProjectionRpc.describe(request);
            }
            return actual.machineRpcWithServerScope(request);
        },
    };
});
afterEach(() => { launcherRpc.snapshot = undefined; });

const disclosureConsent = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: disclosureConsent } }).module;
});
// The app's packaged plugin inventory, as a fresh page load has it. The app reads the list once, so it names every plugin a case here uses.
const packagedPlugins = vi.hoisted(() => ({ cold: [] as unknown[] }));
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packagedPlugins.cold; },
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [], BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
// Only authenticated HTTP and device credential IO leave this process.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { observeRequesterMachineNotices } = await import('@/sync/ops/account/requesterMachineNotice');
const { executeOriginalAccountActionTransport, executeOriginalAccountMachineAction, projectPortableActionHomeInput,
    executeOriginalAccountRequesterOperation, readOriginalAccountActionMachine } = await import('./externalActionAccountTransport');
const { machinePluginUiResourceRead, machinePluginStructuredMessageActionExecute } = await import('@/sync/ops/machineContributionRegistryProjection');
let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
let serverId: string;

async function signGuestComputerFixture({ installation, homeId, machineId, custodianAccountId }: {
    installation: Pick<NonNullable<ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>['installationRecipient']>,
        'installationId' | 'installationMlDsa65PublicKey' | 'installationXWingPublicKey'>;
    homeId: string;
    machineId: string;
    custodianAccountId: string;
}) {
    const { installationId } = installation;
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
    const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const recoverySecret = getRandomBytes(32);
    const pqSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
    const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
        homeId, accountId: custodianAccountId, recoverySecret, incumbentSigningSeed: recoverySecret, pqSigningSeed,
    });
    const installationBinding = await signMachineInstallationBindingV1({
        recoverySecret, randomBytes: getRandomBytes,
        accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(pqSigningSeed), 'base64url'),
        payload: { v: 1, homeId, accountId: custodianAccountId, machineId, installationId,
            installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey },
    });
    if (!installationBinding) throw new Error('Expected the signed installation fixture');
    return { installationBinding, custodianRecipient };
}

function answerPromptLibraryRows(rows: readonly Readonly<{
    key: PromptLibraryCatalogKeyV1; revision: number; content: PromptLibraryContentV1 | null;
}>[]) {
    homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows } });
    for (const key of PromptLibraryCatalogKeyV1Schema.options) {
        const row = rows.find(row => row.key === key);
        homes.answer(serverId, `GET ${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${key}`, { body: row === undefined
            ? { status: 'absent' }
            : row.content === null
                ? { status: 'deleted', revision: row.revision }
                : { status: 'present', revision: row.revision, content: row.content },
        });
    }
}

it('projects a selected Machine to the receiving Home identity before sealing the Action', () => {
    const account = { serverId: 'local-home-profile', serverIdentityId: 'srv_home' };
    const draft = { machine: { machineId: 'chosen', serverId: account.serverId }, cwd: '/project' };
    expect(projectPortableActionHomeInput(draft, account)).toEqual({
        ...draft, machine: { ...draft.machine, serverId: account.serverIdentityId },
    });
    expect(draft.machine.serverId).toBe(account.serverId);
    const foreign = { ...draft, machine: { ...draft.machine, serverId: 'srv_other' } };
    expect(projectPortableActionHomeInput(foreign, account)).toBe(foreign);
});

it('projects the Home named by a selected source checkout together with the root Home', () => {
    const account = { serverId: 'local-home-profile', serverIdentityId: 'srv_home' };
    const open = {
        serverId: account.serverId, machineId: 'machine-b',
        source: { kind: 'workspace', workspaceId: 'ws', checkout: { serverId: account.serverId, workspaceId: 'ws', machineId: 'machine-a', rootPath: '/source' } },
    };
    expect(projectPortableActionHomeInput(open, account)).toEqual({
        ...open, serverId: 'srv_home', source: { ...open.source, checkout: { ...open.source.checkout, serverId: 'srv_home' } },
    });
    expect(open.source.checkout.serverId).toBe(account.serverId);
});
const path = '/v1/actions/plugins.uninstall';
const binding: ExternalActionEncryptionBindingV2 = {
    serverIdentityId: 'srv_plugin_transport', accountId: 'owner',
    authentication: { kind: 'account', tokenEpoch: 0 },
    actionId: 'plugins.uninstall', requestId: 'uninstall-1', target: { kind: 'machine', machineId: 'machine-1' },
};

async function approveGuestSessionStart({ captured, row, actionArgs, requestId, olderAsk }: {
    captured: NonNullable<typeof account>;
    row: { id: string; accessClass: 'full' | 'restricted'; access: { custodian: { accountId: string; displayName: string } } };
    actionArgs: ReturnType<typeof projectSessionSpawnNewActionInputV2>;
    requestId: string;
    olderAsk?: boolean;
}) {
    const machineId = row.id;
    const homeId = captured.serverIdentityId;
    if (!homeId) throw new Error('Expected the Home identity');
    await initializeRealAppRuntimeForTests();
    installHomeGovernanceBoundaries(homes);
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    const { buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
    const { projectRequesterSessionCredentialDisclosure } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
    const artifactId = 'agent-asked-to-start';
    const ask = ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, actionId: 'session.spawn_new', actionArgs,
        requestedSurface: 'agent', createdBy: { surface: 'agent', sessionId: 'asking-session' },
        approval: { result: 'required', flow: 'deferred' }, summary: 'Start on this computer with the picked tool and Skill',
        preview: { requesterCredentialDisclosure: { ...projectRequesterSessionCredentialDisclosure({
            disposition: 'ordinary_requester', accountId: captured.accountId, machineId,
            custodian: row.access.custodian, effectiveAccessClass: row.accessClass,
        }), effectiveAccessClass: olderAsk ? undefined : row.accessClass } },
        executionOriginV1: { v: 1, serverId: homeId, serverIdentityId: homeId, accountId: captured.accountId,
            actionId: 'session.spawn_new', machineId, target: { kind: 'machine', machineId }, requestId,
            authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 },
            actionRequestAttributionV1: { requestRef: 'asking-turn', requester: { serverId: homeId, accountId: captured.accountId },
                persona: { serverId: homeId, sessionId: 'asking-session' }, origin: null } },
    });
    await captured.workflowArtifacts.create({ artifactId, header: buildApprovalRequestArtifactHeaderV1(ask), body: JSON.stringify(ask) });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    homes.answer(serverId, 'GET /v1/machines/machine-1/access', { body: {
        machineId, custodian: row.access.custodian, access: { ...row.access, effectiveAccessClass: row.accessClass },
        canManage: false, grants: [], ownDirectGrant: false, ownAccessSources: [],
    } });
    homes.answer(serverId, '/v1/actions/approval.request.decide/execution-authorization', {
        status: 403, body: { error: 'requester_settings_withheld' },
    });
    const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'timeout').mockReturnValue(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, payload: { method: string; params: unknown }) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { ok: true };
            expect(payload.method).toBe(`${machineId}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`);
            return { ok: true, result: createExistingSessionDirectoryPreflightResult(payload.params) };
        });
    }, { serverUrl: captured.endpointUrl, token: captured.credentials.token });
    onTestFinished(() => socketBoundary.dispose());
    const result = await createDefaultActionExecutor().execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
        { artifactId, decision: 'approve' }, { surface: 'ui', authority: 'present_user', serverId });
    return result;
}

/** This person has not saved a default account for any Agent yet. */
function answerNoAgentDefaults() {
    homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'absent' } });
    homes.answer(serverId, 'POST /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'updated', revision: 1, cursor: 1 } });
}

beforeEach(async () => {
    await homes.reset();
    disclosureConsent.mockReset().mockResolvedValue(true);
    serverId = await homes.addHome({ name: 'Plugin transport', serverUrl: 'https://plugin-transport.test',
        serverIdentityId: binding.serverIdentityId, accountId: 'owner', currentAccount: true, active: false });
    answerNoAgentDefaults();
    account = await captureLazyActionAccountContext(serverId);
});
afterEach(async () => { account?.dispose(); account = null; vi.useRealTimers(); await homes.reset(); });

it.each([
    { startSettings: undefined, afterMinutes: null },
    { startSettings: { sessionMessageCollect: { afterMinutes: 5 } }, afterMinutes: 5 },
])('uploads a draft picture after encrypted Account consent with Collect $afterMinutes', async ({ startSettings, afterMinutes }) => {
    const { SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1');
    const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
    const { executeAccountHomeCloudAction } = await import('./externalActionAccountTransport');
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const secret = new Uint8Array(32).fill(41);
    const captured = await captureEncryptedActionHome(secret, 1);
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: binding.serverIdentityId },
    } });
    homes.answer(serverId, 'GET /v1/features', { body: features });
    homes.answer(serverId, 'GET /v1/features/authenticated', { body: features });
    deleteServerFeaturesSnapshot({ serverId });
    homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 7, content: {
        t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: 'account_settings', randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
            payload: { sessionMessageCollect: { afterMinutes: null } },
        }),
    } } });
    const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'cursor-profile' };
    const creationKey = SessionCreationKeyV1Schema.parse('picture-start');
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);
    const uploadId = 'staged-picture';
    const picturePath = '/v1/session-input-pictures';
    const consentPath = SHARED_SAVED_SECRET_ACTION_PATHS_V1[SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1];
    const startPath = '/v1/actions/' + SESSION_SPAWN_NEW_ACTION_ID_V1;
    let allowed = false;
    let receivedStartInput: unknown;
    homes.answer(serverId, consentPath, { select: input => {
        expect(input).toMatchObject({ purpose: 'cloud_session', ref });
        return { body: { resources: [], ...(allowed ? { cloudSelection: 'ready' } : {}) } };
    } });
    homes.answer(serverId, `POST ${picturePath}`, { select: (_input, request) => {
        expect(new URL(request.url).searchParams.get('creationKey')).toBe(creationKey);
        expect(request.init?.body).toEqual(bytes.buffer);
        return { body: { uploadId } };
    } });
    homes.answer(serverId, startPath, { select: body => {
        const { requestId, input } = ExternalActionRequestEnvelopeV1Schema.parse(body);
        expect(input).toMatchObject({ creationKey, homePictureUploadIds: [uploadId] });
        receivedStartInput = input;
        expect(input).not.toHaveProperty('startSettingsApplied.coordinationWorkAtOnce');
        return { body: { v: 1, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId, execution: { ok: true, result: {
            type: 'success', disposition: 'created', sessionId: 'new-cursor-session',
            executionTarget: { kind: 'home', homeId: binding.serverIdentityId }, organizationPlacement: { sectionId: null, tagIds: [] },
            initialInput: { status: 'accepted', localId: 'first-input' },
        } } } };
    } });
    const start = () => executeAccountHomeCloudAction({
        account: captured, requestId: 'cursor-start-picture', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        input: {
            agentTarget: { kind: 'agent', identity: { pluginId: ref.service.pluginId, localId: 'cursor' } },
            directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' }, creationKey,
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.cursor/cursor-account': { source: 'connected', selection: 'profile', profileId: ref.accountId },
            } },
            initialInput: { text: 'Start with this picture' },
            ...(startSettings && { startSettings }),
        },
        pictureSubmission: { drafts: [{ id: 'picked-picture', status: 'pending',
            source: { kind: 'memory', name: 'photo.png', mimeType: 'image/png', bytes } }] },
    });
    const startRequests = () => homes.requests.filter(({ path }) =>
        path === consentPath || path === startPath || path.startsWith(picturePath + '?')).map(({ path }) => path.split('?')[0]);
    await expect(start()).resolves.toMatchObject({ ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false });
    expect(startRequests()).toEqual([consentPath]);
    allowed = true;
    await expect(start()).resolves.toMatchObject({ ok: true, result: { initialInput: { status: 'accepted' } } });
    expect(startRequests()).toEqual([consentPath, consentPath, picturePath, startPath]);
    expect(receivedStartInput).toHaveProperty('sessionMessageCollect', { afterMinutes });
});

const encryptedHomeUrl = 'https://encrypted-action.test';
async function captureEncryptedActionHome(secret: Uint8Array, accountScopedWriteV2At: number | null = null,
    rotated?: Readonly<{
        contentRoot: Uint8Array;
        recoveryLocator: Uint8Array;
        signingKeyFingerprint: string;
        fingerprint: string;
    }>,
    predecessorKey?: Uint8Array) {
    if (!account) throw new Error('Expected captured Account');
    const token = account.credentials.token;
    const predecessor = predecessorKey ? { token, encryption: {
        machineKey: encodeBase64(predecessorKey),
        publicKey: encodeBase64(nacl.box.keyPair.fromSecretKey(predecessorKey).publicKey),
    } } : { token, secret: encodeBase64(secret, 'base64url') };
    const credentials = rotated ? { token: predecessor.token, rotatedContent: {
        contentRoot: encodeBase64(rotated.contentRoot), recoveryLocator: encodeBase64(rotated.recoveryLocator),
    } } : predecessor;
    account.dispose();
    serverId = await homes.addHome({ name: 'Encrypted Action Home', serverUrl: encryptedHomeUrl,
        serverIdentityId: binding.serverIdentityId, accountId: binding.accountId, currentAccount: true,
        accountEncryptionMode: 'e2ee', credentials });
    answerNoAgentDefaults();
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: {
        ...createAccountEncryptionCurrentnessFixtureForCredentials(predecessor), accountScopedWriteV2At,
        ...(rotated ? { signingKeyFingerprint: rotated.signingKeyFingerprint,
            rotatedContentKeyFingerprint: rotated.fingerprint } : {}),
    } });
    account = await captureLazyActionAccountContext(serverId);
    return account;
}

it.each(['matching', 'changed', 'unbound', 'failed', 'away'] as const)('waits for the cold Project Scripts installation pin (%s)', async outcome => {
    const { createProjectManifestActionClient } = await import('@/components/projects/projectSetup/projectManifestActionClient');
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    const { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } = await import('@happier-dev/protocol/machines/machineReadBatchV1');
    const { AccessibleMachineAccessV1Schema } = await import('@happier-dev/protocol/machines/machineAccessV1');
    const { ServerScopedTransportUnavailableError } = await import('@/sync/runtime/homeCarrier');
    await initializeRealAppRuntimeForTests();
    installHomeGovernanceBoundaries(homes);
    const { sync } = await import('@/sync/sync');
    const secret = new Uint8Array(32).fill(61);
    const captured = await captureEncryptedActionHome(secret, 1);
    const homeId = binding.serverIdentityId;
    const machineId = 'cold-scripts-machine';
    const installationId = 'cold-scripts-installation';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(63));
    const recipient = installationRecipientAnswerFixture(installation, installationId);
    const custodian = { accountId: 'scripts-custodian', displayName: 'Scripts custodian' };
    const ownerProof = await signGuestComputerFixture({ installation: recipient, homeId, machineId, custodianAccountId: custodian.accountId });
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const checkout = { id: 'cold-scripts-checkout', serverId: homeId, machineId, rootPath: '/repo', createdAtMs: 1 };
    const projectCipher = createProjectAccountRowCipherV1({ mode: 'e2ee', randomBytes: getRandomBytes,
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
    });
    const key = { kind: 'workspace-ref' as const, serverId: homeId, id: checkout.id };
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
        rows: [{ key, revision: 1, content: projectCipher.seal({ key, value: checkout }) }] } });
    const workspace = { serverId, workspaceId: checkout.id, machineId, rootPath: checkout.rootPath };
    const { encryption } = await captured.resolveAccountEncryption();
    if (!encryption) throw new Error('Expected encrypted Account material');
    const dataKey = new Uint8Array(32).fill(65);
    const dataEncryptionKey = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }));
    const pins = outcome === 'changed' ? installationKeyPairFixture(new Uint8Array(32).fill(67)) : installation;
    const machine = createMachineFixture({ id: machineId, installationId,
        metadata: createMachineMetadataFixture(outcome === 'unbound' ? {} : machineMetadataKeysFixture(pins.publicKey)) });
    const [metadata] = await (await encryption.openEncryption(dataKey)).encrypt([machine.metadata]);
    const row = {
        ...createPlainMachineRowFixture({ id: machineId, accountId: custodian.accountId, machine }),
        storageMode: 'e2ee' as const, metadata: encodeBase64(metadata!), dataEncryptionKey,
        keyBasis: { dataEncryptionKey, metadataVersion: machine.metadataVersion, daemonStateVersion: machine.daemonStateVersion },
        installationMlDsa65PublicKey: recipient.installationMlDsa65PublicKey,
        installationXWingPublicKey: recipient.installationXWingPublicKey,
        accessClass: 'restricted' as const,
        access: AccessibleMachineAccessV1Schema.parse({ custodian, role: 'use', resourceMode: 'e2ee', accessState: 'ready' }),
    };
    const inventoryEntered = createDeferred<void>();
    const releaseInventory = createDeferred<void>();
    let inventoryRequestCount = 0;
    const authorized = createDeferred<void>();
    const actionId = 'projects.inspect';
    const actionPath = `/v1/actions/${actionId}`;
    const authorizationPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const result = {
        definition: { basis: { kind: 'absent' }, document: null },
        detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
        importCandidates: [],
    };
    homes.answer(serverId, 'GET /v1/machines', { body: [] });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async (body, request) => {
        if (new Headers(request.init?.headers).get('accept') !== MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1) {
            inventoryRequestCount += 1;
            inventoryEntered.resolve();
            await releaseInventory.promise;
            if (outcome === 'away') throw new ServerScopedTransportUnavailableError();
            if (outcome === 'failed') return { status: 500, body: { error: 'internal_error' } };
        }
        return { body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? row : null).json() };
    } });
    homes.answer(serverId, authorizationPath, { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(envelope.target).toEqual({ kind: 'machine', machineId,
            project: { machineId, directory: '.', workspaceRefId: checkout.id } });
        authorized.resolve();
        return { body: { v: 1, token: 'cold-script-authorization', binding: {
            ...binding, actionId, requestId: envelope.requestId, target: envelope.target,
            machineId, installationId, admittedMachineRole: 'use', restrictedTarget: true,
            accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
        }, installationRecipient: { ...recipient, accessClass: 'restricted', ...ownerProof } } };
    } });
    homes.answer(serverId, actionPath, { select: body => {
        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the Home-admitted encrypted Project inspection');
        const opened = openManagedControllerActionCodecV1({ authorization: executionAuthorization, machineId, installationId,
            serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
        if (!opened) throw new Error('Expected the Project inspection to open on its Machine');
        const actionBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
        expect(openExternalActionRequestV2({ envelope, binding: actionBinding, material: opened.material,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })?.input).toEqual({
            workspace: { ...workspace, serverId: homeId }, read: { kind: 'scripts' },
        });
        return { body: prepareExternalActionResponseV2({ request: envelope, binding: actionBinding, executedMachineId: machineId,
            material: opened.material, randomBytes: getRandomBytes, execution: { ok: true, result } }).response };
    } });
    await setActiveServerId(serverId, { scope: 'device' });
    await restoreConnectionToActiveServer(captured.credentials);
    try {
        await sync.refreshMachines();
        expect(storage.getState().machines[machineId]).toBeUndefined();
        const inventory = sync.ensureMachineInventoryTarget({ serverId, machineId }).catch(error => error);
        await inventoryEntered.promise;
        const card = createProjectManifestActionClient({ workspace, expectedAccountId: captured.accountId });
        const inspection = card.inspect().then(value => ({ value }), error => ({ error }));
        await Promise.race([authorized.promise, inspection.then(settled => {
            throw new Error('Project inspection settled before Home authorization', { cause: settled });
        })]);
        // Let the authorized call run while the Machine content is still held at the Home.
        const whileLoading = await Promise.race([inspection, new Promise(resolve => setImmediate(() => resolve('pending')))]);
        expect(whileLoading).toBe('pending');
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        releaseInventory.resolve();
        const settled = await inspection;
        await inventory;
        expect(inventoryRequestCount).toBe(1);
        if (outcome === 'matching') {
            expect(settled).toEqual({ value: result });
            expect(homes.requestsFor(actionPath)).toHaveLength(1);
        } else {
            const code = {
                away: 'transport_unavailable',
                failed: 'machine_inventory_unavailable',
                changed: 'installation_key_mismatch',
                unbound: 'installation_key_unbound',
            }[outcome];
            expect(settled).toMatchObject({ error: { code, effectAttempted: false } });
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
        }
    } finally {
        releaseInventory.resolve();
        await disconnectActiveServerConnection();
    }
});

it.each(['plain', 'e2ee'] as const)('reads no Role changes for a new %s Account with no overrides row', async mode => {
    const { readUiAccountRoleOverrides } = await import('@/sync/ops/roles/roleSources');
    const captured = mode === 'e2ee' ? await captureEncryptedActionHome(new Uint8Array(32).fill(46), 1) : account;
    if (!captured) throw new Error('Expected captured Account');
    homes.answer(serverId, '/v2/account/settings', { body: { version: 0, content: null } });
    answerPromptLibraryRows([]);

    await expect(readUiAccountRoleOverrides(captured)).resolves.toEqual({ status: 'ready', overrides: {} });
    expect(homes.requestsFor(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`)).toEqual([
        expect.objectContaining({ method: 'GET' }),
    ]);
});

it.each(['plain', 'e2ee'] as const)('uses only the Send request for a direct Home on a %s Account', async mode => {
    const { executeAccountHomeCloudAction } = await import('./externalActionAccountTransport');
    const device = mode === 'e2ee' ? await captureEncryptedActionHome(new Uint8Array(32).fill(46)) : account!;
    const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const url = '/v1/actions/' + actionId;
    const requestId = 'direct-home-send';
    const input = { sessionId: 'running-direct-home', localId: 'direct-message', message: 'Keep this on my Home' };
    const accepted = { status: 'accepted', localId: input.localId };
    homes.answer(serverId, url, { body: { v: 1, actionId, requestId, execution: { ok: true, result: accepted } } });
    const first = homes.requests.length;
    await expect(executeAccountHomeCloudAction({
        account: device, actionId, requestId, input, sessionEncryptionMode: 'plain',
    })).resolves.toMatchObject({ ok: true, result: accepted });
    expect(homes.requests.slice(first).map(({ method, path, input: body }) => [method, path, body])).toEqual([
        ['POST', url, { v: 1, requestId, input }],
    ]);
});

it.each([
    { requestedLimit: 3, lockedLimit: 6 },
    { requestedLimit: undefined, lockedLimit: undefined },
])('uses current Broker consent at the App network boundary (choice: $requestedLimit)', async ({ requestedLimit, lockedLimit }) => {
    const { buildManagedSessionDefaultsContext } = await import('@happier-dev/protocol/teams/managedDefaults');
    const { computeActionInputApprovalDigestV1 } = await import('@happier-dev/protocol/actions/actionInputApprovalDigestV1');
    const { AGENT_MODELS_LIST_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { createBrokerPressSigningInputV1, verifyBrokerOwnerSignatureV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { createSessionOwnerMetadataV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
    const { prepareInstalledBrokerOAuthEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
    const { createUiConnectedAccountCredentialPersistence } = await import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence');
    const { bindUiBrokerAccount } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
    const { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1');
    const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
    const appConfig = await import('@/sync/runtime/appConfig');
    const { executeAccountHomeCloudAction, executeAccountHomeCloudModelsList } = await import('./externalActionAccountTransport');
    const secret = new Uint8Array(32).fill(41);
    const captured = await captureEncryptedActionHome(secret);
    const { accountId, credentials } = captured;
    const homeId = captured.serverIdentityId;
    if (!homeId) throw new Error('Expected the addressed Home identity');
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(22));
    const pin = { v: 1 as const, homeId, homeOrigin: new URL('/', captured.endpointUrl).href, brokerId: 'private-broker', proofLifetimeMs: 55_000,
        wrappingKey: { keyId: 'test-wrap', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
        callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
    };
    const installedPin = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
    onTestFinished(() => installedPin.mockRestore());
    const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'cursor-profile' };
    const selected = await prepareInstalledBrokerOAuthEntry({ homeId, accountId, credentials, isCurrent: () => true }, {
        ...pin, authorizeOrigin: 'https://cursor.test', configurationValues: {},
        entry: { entryId: 'a57eb631-7faa-40ec-92ba-75937e0dcaef', entryVersion: 1, authenticationModeId: 'subscription',
            ref, destination: null, settings: {} },
    });
    if (!selected) throw new Error('Expected the installed Account to sign its Broker enrollment');
    onTestFinished(selected.close);
    const { signedEntry, entryDigest } = selected;
    const kept = { v: 1, signedEntry, entryDigest, completion: { accountId: 'cursor-owner', displayName: null } };
    const persistence = createUiConnectedAccountCredentialPersistence(captured);
    const brokerCredentialRevision = 'csr_123456789ABCDEFGHJKMNPQRST';
    homes.answer(serverId, 'GET /v4/connect/qualified/credential', { body: { ref, authenticationModeId: 'subscription',
        revisionSemantics: 'revisioned', credentialRevision: brokerCredentialRevision, configurationRevision: null,
        metadata: { kind: 'oauth', secretLocation: 'broker' }, content: await persistence.content.seal('credential', undefined, kept),
    } });
    const custody = bindUiBrokerAccount(captured, undefined, pin);
    expect(custody.kind).toBe('bound');
    if (custody.kind !== 'bound') throw new Error('Expected the installed Broker pin to bind');
    expect(await custody.broker.persistence.readBrokerCredential(ref)).toMatchObject({ entryDigest });
    const selection = {
        agentTarget: { kind: 'agent' as const, identity: { pluginId: ref.service.pluginId, localId: 'cursor' } },
        connectedServices: { v: 2 as const, bindingsByServiceId: {
            'happier.agent.cursor/cursor-account': { source: 'connected' as const, selection: 'profile' as const, profileId: ref.accountId },
        } },
    };
    const start = SessionSpawnNewHomeActionInputV2Schema.parse({
        ...selection,
        directory: { kind: 'managed' },
        sessionPlacement: { kind: 'home' },
        configuration: {
            mode: { value: null, updatedAtMs: 0 },
            model: { value: null, updatedAtMs: 0 },
            permissionIntent: { value: null, updatedAtMs: 0 },
            options: {},
            providerEnvironment: { selection: { savedEnvironmentId: 'cursor-environment' } },
        },
        initialInput: { text: 'Start on the Broker' },
        creationKey: 'cloud-start-app-test',
        ...(requestedLimit === undefined ? {} : { startSettings: { coordinationWorkAtOnce: { limit: requestedLimit } } }),
    });
    const sessionId = 'running-cloud-session';
    const message = { sessionId, localId: 'message-cloud-app-test', message: 'Send on the Broker' };
    const owner = createSessionOwnerMetadataV1({ metadata: {
        runtimeDescriptorV1: { v: 1, agentId: 'cursor', agent: { source: 'cloud', savedEnvironmentId: 'cursor-environment' } },
        connectedServices: selection.connectedServices,
        cloudBrokerStartOperationId: 'cloud-start-operation',
    } });
    if (!owner.ok) throw new Error('Expected the Home Session owner metadata');
    const { runWithServerRequestAuthorityForServerAccountScope } = await import(
        '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
    const { readMachineControlTargetForSessionAuthority } = await import('@/sync/ops/sessionMachineTarget');
    const { projectSessionMessageTarget } = await import('@/sync/ops/actions/sessionMessageDelivery');
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session: {
        ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true }),
        ownerMetadata: { t: 'plain', v: owner.ownerMetadata }, runtimePlacement: { kind: 'home' },
    } } });
    const running = await runWithServerRequestAuthorityForServerAccountScope({
        scope: captured.accountLifetime.scope, activeRequest: captured.request,
    }, authority => readMachineControlTargetForSessionAuthority({ authority, sessionId }));
    const target = projectSessionMessageTarget(running);
    expect(target.stopped).toBe(false);
    expect(target.start?.ownerMetadata).toEqual(owner.ownerMetadata);
    const consentPath = SHARED_SAVED_SECRET_ACTION_PATHS_V1[SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1];
    const expectedConsentInput = { purpose: 'cloud_session', ref, brokerCredentialRevision };
    const resource = { resourceId: 'cloud-session-consent', revision: 1, source: 'qualified_connected_account', displayName: 'Cursor' };
    let grant: 'withdrawn' | 'stale' | 'current' = 'stale';
    homes.answer(serverId, consentPath, { select: () => ({ body: {
        resources: grant === 'withdrawn' ? [] : [resource],
        ...(grant === 'current' ? { cloudSelection: 'ready' } : {}),
    } }) });
    const person = { surface: 'ui', authority: 'present_user' } as const;
    for (const actionId of [AGENT_MODELS_LIST_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1]) {
        const path = '/v1/actions/' + actionId;
        homes.answer(serverId, path, { select: body => {
            const { requestId } = ExternalActionRequestEnvelopeV1Schema.parse(body);
            return { body: { v: 1, actionId, requestId,
                execution: { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' },
            } };
        } });
        const signal = new AbortController().signal;
        if (actionId === AGENT_MODELS_LIST_ACTION_ID_V1) {
            const listModels = () => executeAccountHomeCloudModelsList({ scope: captured.accountLifetime.scope, selection, signal });
            await expect(listModels()).resolves.toMatchObject({ ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false });
            expect(homes.requestsFor(path)).toHaveLength(0);
            grant = 'current';
            await expect(listModels()).resolves.toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            expect(homes.requestsFor(consentPath).map(request => request.input)).toEqual(Array(2).fill(expectedConsentInput));
            grant = 'stale';
        } else if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
            const send = { account: captured, requestId: 'cloud-send-app-test', actionId, input: message,
                sessionEncryptionMode: target.encryptionMode, ownerMetadata: target.start?.ownerMetadata, signal };
            await expect(executeAccountHomeCloudAction(send)).resolves.toMatchObject({
                ok: false, errorCode: 'broker_signer_unavailable', effectAttempted: false,
            });
            expect(homes.requestsFor(path)).toHaveLength(0);
            grant = 'current';
            await expect(executeAccountHomeCloudAction({
                ...send, personAuthoredInApp: true, context: person,
            })).resolves.toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            grant = 'withdrawn';
            const device = await captureLazyActionAccountContext(serverId);
            try {
                await expect(executeAccountHomeCloudAction({
                    ...send, account: device, personAuthoredInApp: true, context: person,
                })).resolves.toMatchObject({ ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false });
                expect(homes.requestsFor(path)).toHaveLength(1);
            } finally {
                device.dispose();
            }
        } else {
            const context = lockedLimit === undefined ? person : { ...person, sessionCreationDefaults: {
                context: buildManagedSessionDefaultsContext({ policy: { organization: 'Acme', locked: true,
                    values: { settings: { coordinationWorkAtOnce: { limit: lockedLimit } } } } }),
                authoredChoices: {},
            } };
            const launch = () => executeAccountHomeCloudAction({ account: captured, requestId: 'cloud-app-test', actionId, input: start,
                context, signal });
            await expect(launch()).resolves.toMatchObject({ ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false });
            expect(homes.requestsFor(path)).toHaveLength(0);
            grant = 'current';
            await expect(launch()).resolves.toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
        }
        const requests = homes.requestsFor(path);
        expect(requests).toHaveLength(1);
        const wire = ExternalActionRequestEnvelopeV1Schema.parse(requests[0]?.input);
        const press = wire.brokerPress;
        if (!press) throw new Error('Expected the App to send the Broker press');
        expect(press.request).toMatchObject({
            homeId, brokerId: pin.brokerId, actionId, requester: { accountId },
            inputDigest: computeActionInputApprovalDigestV1(actionId, wire.input), entries: [{ entryDigest }],
        });
        if (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
            expect(homes.requestsFor('/v2/sessions/lookup-by-tags')).toHaveLength(0);
            expect(homes.requestsFor('/v1/home/governance/get')).toHaveLength(0);
            if (lockedLimit !== undefined) expect(wire.input).toMatchObject({ startSettingsApplied: { coordinationWorkAtOnce: { value: { limit: lockedLimit }, source: 'policy', fixed: true } } });
            else expect(wire.input).not.toHaveProperty('startSettingsApplied.coordinationWorkAtOnce');
        }
        expect(Boolean(press.request.requester.sessionId)).toBe(actionId !== AGENT_MODELS_LIST_ACTION_ID_V1);
        if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) expect(press.request.requester.sessionId).toBe(sessionId);
        await expect(verifyBrokerOwnerSignatureV1(signedEntry.entry.ownerSigningPublicKey, press.signature,
            createBrokerPressSigningInputV1(press.request))).resolves.toBe(true);
    }
    expect(homes.requestsFor(consentPath).slice(2).map(request => request.input)).toEqual(Array(4).fill(expectedConsentInput));

    await import('@/sync/syncEngine');
    const [{ createUiPendingEditAction }, { createSessionFixture }, { SESSION_OWNER_METADATA_PROJECTION },
        { SignedBrokerPressV1Schema }] = await Promise.all([
        import('@/sync/ops/actions/pendingEdit'),
        import('@/dev/testkit/fixtures/sessionFixtures'),
        import('@/sync/domains/session/readSessionOwnerMetadataView'),
        import('@happier-dev/protocol/broker/brokerJobV1'),
    ]);
    const activeSession = createSessionFixture({
        id: sessionId, serverId: captured.serverId, encryptionMode: 'plain', active: true,
        runtimePlacement: { kind: 'home' },
        [SESSION_OWNER_METADATA_PROJECTION]: {
            kind: 'owner', ownerMetadataEnvelope: { t: 'plain', v: owner.ownerMetadata }, ownerMetadata: owner.ownerMetadata,
        },
    });
    const { localId } = message;
    storage.setState(state => ({ sessions: { ...state.sessions, [sessionId]: activeSession } }));
    storage.getState().upsertPendingMessage(sessionId, {
        id: localId, localId, text: message.message, source: 'server_pending', deliveryStatus: 'accepted',
        pendingOutboxScope: captured.accountLifetime.scope, createdAt: 1, updatedAt: 1,
        rawRecord: { role: 'user', content: { type: 'text', text: message.message }, meta: {} },
    });
    onTestFinished(() => storage.setState(state => {
        const { [sessionId]: _finishedSession, ...sessions } = state.sessions;
        const { [sessionId]: _finishedPending, ...sessionPending } = state.sessionPending;
        return { sessions, sessionPending };
    }));
    const pendingPath = `/v2/sessions/${sessionId}/pending/${localId}`;
    homes.answer(serverId, `PATCH ${pendingPath}`, { body: { ok: true, localId } });
    const editedText = 'Change the waiting Broker Send';
    const edit = () => createUiPendingEditAction(captured, () => true)({
        input: { sessionId, localId, text: editedText, structuredInput: { v: 1 } },
        context: { ...person, serverId: captured.serverId },
    });
    grant = 'withdrawn';
    await expect(edit()).resolves.toMatchObject({ ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false });
    expect(homes.requestsFor(pendingPath)).toHaveLength(0);
    grant = 'current';
    await expect(edit()).resolves.toMatchObject({ status: 'accepted', localId });
    const [patch] = homes.requestsFor(pendingPath);
    expect(homes.requestsFor(pendingPath)).toHaveLength(1);
    expect(patch?.input).toMatchObject({ content: { t: 'plain', v: { content: { type: 'text', text: editedText } } } });
    const patchInput = patch?.input;
    const editPress = SignedBrokerPressV1Schema.parse(patchInput && typeof patchInput === 'object' && Reflect.get(patchInput, 'brokerPress'));
    expect(editPress.request).toMatchObject({
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requester: { accountId, sessionId },
        inputDigest: computeActionInputApprovalDigestV1(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, localId, message: editedText }),
        entries: [{ entryDigest }],
    });
    await expect(verifyBrokerOwnerSignatureV1(signedEntry.entry.ownerSigningPublicKey, editPress.signature,
        createBrokerPressSigningInputV1(editPress.request))).resolves.toBe(true);
    expect(homes.requestsFor(consentPath).slice(-2).map(request => request.input)).toEqual(Array(2).fill(expectedConsentInput));
});

it('opens the latest, older, and catch-up pages of a stopped Session with its own key', async () => {
    const { EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID } =
        await import('@happier-dev/protocol/actions/actionIds');
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } =
        await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
    const secret = new Uint8Array(32).fill(61);
    const captured = await captureEncryptedActionHome(secret, 1);
    const contentRoot = deriveAccountContentRootV2(secret);
    const key = new Uint8Array(32).fill(62);
    const material = { type: 'dataKey' as const, machineKey: key };
    const sessionId = 'stopped-guest-session';
    const machineId = 'guest-machine';
    const installationId = 'guest-installation';
    const custodian = { accountId: 'host-owner' };
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(63));
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        suite: 'self', contentRoot, purpose: 'session', dataKey: key, randomBytes: getRandomBytes,
    }));
    const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
        material: { type: 'contentRoot', contentRoot }, randomBytes: getRandomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        ownerMetadata: { v: 1, ...nameSessionInOwnerMetadataV1(sessionId, key), workspace: { machineId, path: '/work' } },
    });
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session: {
        ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: false }),
        encryptionMode: 'e2ee', metadata: 'sealed', agentState: null, metadataLayoutVersion: 1, ownerMetadata, dataEncryptionKey,
    } } });
    for (const { actionId, requestId, cursor, content } of [
        { actionId: EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, requestId: 'latest', cursor: undefined, content: 'Latest reply' },
        { actionId: EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, requestId: 'older', cursor: 'older-cursor', content: 'Earlier reply' },
        { actionId: EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID, requestId: 'catch-up', cursor: 'tail-cursor', content: 'New reply' },
    ] as const) {
        const root = { ...binding, actionId, requestId, target: { kind: 'session' as const, sessionId } };
        const path = `/v1/actions/${actionId}`;
        const input = { machineId, agentId: 'claude', source: { kind: 'runningSession' }, remoteSessionId: sessionId,
            ...(actionId === EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID ? { direction: 'older' } : {}),
            ...(cursor ? { cursor } : {}) };
        homes.answer(serverId, `${path}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'transcript-admission', installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: {
                ...root, machineId, installationId, accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        const result = { ok: true, items: [{ content }] };
        homes.answer(serverId, path, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
            const opened = openExternalActionRequestV2({ envelope: request, binding: root, material,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            if (!opened?.input || !executionAuthorization || executionAuthorization.invocationTransportKey
                || executionAuthorization.requesterAccountContext || request.invocationKeys) {
                return { status: 400, body: { error: 'invalid_encrypted_envelope', requestId } };
            }
            expect(opened.input).toEqual(input);
            return { body: prepareExternalActionResponseV2({ request, binding: root, executedMachineId: machineId, material,
                randomBytes: getRandomBytes, execution: { ok: true, result } }).response };
        } });
        await expect(executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input, authority: 'present_user',
            machineCustody: { accountMode: 'e2ee', sessionReceiverMachineId: machineId,
                installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian, accessClass: 'full' },
        })).resolves.toEqual({ ok: true, result });
    }
});

it.each([
    { checkouts: 2, running: false, withdrawn: false, unchanged: true },
    { checkouts: 2, running: false, withdrawn: false },
    { checkouts: 20, running: false, withdrawn: false },
    { checkouts: 2, running: true, withdrawn: false },
    { checkouts: 2, running: true, withdrawn: true },
])('reads each checkout once and reports refused finding delivery only when enabled ($checkouts, $running, $withdrawn, $unchanged)', async ({ checkouts, running, withdrawn, unchanged }) => {
    const { refreshServiceDatabaseFinding } = await import('./automations/refreshServiceDatabaseFinding');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { projectAutomationDatabaseFindingSubjectV1 } = await import('@happier-dev/protocol/automations/automationSubjectV1');
    const secret = new Uint8Array(32).fill(59);
    const starter = await captureEncryptedActionHome(secret);
    if (!starter?.serverIdentityId) throw new Error('Expected an encrypted starter with a server identity');
    const home = starter.serverIdentityId;
    const machineId = 'machine-1';
    const installationId = 'installation-1';
    const workspaceId = 'workspace-0';
    const rootPath = '/repo-0';
    const serviceId = 'orders';
    const projectKey = 'project-1';
    const access = { custodian: { accountId: 'publisher', displayName: 'Machine owner' },
        role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const };
    const machine = { ...createPlainMachineRowFixture({ id: machineId, accountId: 'publisher' }), access,
        accessClass: 'full', installationId, installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? machine : null).json(),
    }) });
    const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
        material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) }, randomBytes: getRandomBytes });
    const rows = Array.from({ length: checkouts }, (_, i) => {
        const value = { id: `workspace-${i}`, serverId: home, machineId, rootPath: `/repo-${i}`, projectKey, createdAtMs: 1 };
        const key = { kind: 'workspace-ref' as const, serverId: home, id: value.id };
        return { key, revision: 0, content: cipher.seal({ key, value }) };
    });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows } });
    const workspace = { workspaceId, serverId: home, machineId, rootPath };
    const snapshot = vi.fn((_request: DaemonLocalServiceLauncherSnapshotRequestV1): DaemonLocalServiceLauncherSnapshotResponseV1 => ({
        protocolVersion: 1,
        snapshot: {
            v: 1, machineId, updatedAt: 1,
            targets: running ? [{ id: serviceId, machineId, workspace, source: 'managed_service', startedByAccountId: starter.accountId,
                sourceClass: { kind: 'managed_service', managedServiceId: 'running-1' }, serviceState: 'running',
                title: 'orders', confidence: 'high', state: 'available', actions: [], databaseFindingMembers: ['DATABASE_URL'] }] : [],
        },
    }));
    launcherRpc.snapshot = payload => snapshot(DaemonLocalServiceLauncherSnapshotRequestV1Schema.parse(payload));
    const subject = projectAutomationDatabaseFindingSubjectV1(home, {
        kind: 'worktree', installationId, accountId: starter.accountId, projectKey, workspace,
        source: { kind: 'service', serviceId, variable: 'DATABASE_URL' },
    });
    const source = { v: 1 as const, subject, sourceScope: { serverId: home, machineId } };
    const changes = unchanged ? [] : [
        { source, warnOnFailure: !withdrawn },
        { source: { v: 1 as const, sourceScope: source.sourceScope }, warnOnFailure: false },
    ];
    expect(await refreshServiceDatabaseFinding(starter, changes)).toBe(!running || withdrawn);
    expect(snapshot.mock.calls.map(([request]) => request.workspaceRoot).sort()).toEqual(
        unchanged ? [] : rows.map((_, i) => `/repo-${i}`).sort(),
    );
});

it.each(['reviewed start', 'project-scoped', 'pressed restart', 'pressed restart without trigger'] as const)('seals the requester’s matching Database triggers and keys for borrowed Service launch (%s)', async (selection) => {
    const pressedRestart = selection.startsWith('pressed restart');
    const withoutTrigger = selection === 'pressed restart without trigger';
    const { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, databaseFindingEventSourceInstanceId } =
        await import('@happier-dev/database-protocol');
    const { projectAutomationDatabaseFindingSubjectV1 } = await import('@happier-dev/protocol/automations/automationSubjectV1');
    const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventJsonBoundsV1');
    const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
    const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } =
        await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { createProjectServiceDeclarationTargetIdV1 } = await import('@happier-dev/protocol/local/services/actions/v1');
    const { LocalServiceStartApprovalReviewV1Schema } = await import('@happier-dev/protocol/local/services/launcher/v1');
    const { LOCAL_SERVICE_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1 } = await import('@happier-dev/protocol/local/services/actionIdsV1');
    const { deriveServiceDatabaseFindingReportKeyV1 } = await import('@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1');
    const secret = new Uint8Array(32).fill(59);
    const starter = await captureEncryptedActionHome(secret);
    if (!starter) throw new Error('Expected an encrypted starter');
    const contentRoot = deriveAccountContentRootV2(secret);
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 1, content: {
        t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', payload: {},
            randomBytes: getRandomBytes, writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
            material: { type: 'legacy', secret, contentRoot } }),
    } } });
    const workspace = { serverId: binding.serverIdentityId, machineId: 'borrowed-machine', workspaceId: 'workspace-1', rootPath: '/repo' };
    const folder = { id: workspace.workspaceId, serverId: workspace.serverId, machineId: workspace.machineId,
        rootPath: workspace.rootPath, projectKey: 'project-1', createdAtMs: 1 };
    const key = { kind: 'workspace-ref' as const, serverId: folder.serverId, id: folder.id };
    const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
        material: { type: 'legacy', secret, contentRoot }, randomBytes: getRandomBytes });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
        rows: selection === 'project-scoped' || pressedRestart ? [{ key, revision: 0, content: cipher.seal({ key, value: folder }) }] : [] } });

    const installationId = 'installation-1';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
    const custodian = { accountId: 'publisher' };
    const selectionRef = { kind: 'manifest', name: 'app' } as const;
    const targetId = createProjectServiceDeclarationTargetIdV1({ ...workspace, id: workspace.workspaceId }, selectionRef);
    const localWorkspace = { ...workspace, serverId: 'local-home-profile' };
    const request = { machineId: workspace.machineId, targetId, workspace: localWorkspace,
        declaration: { workspaceRefId: workspace.workspaceId, selection: selectionRef } };
    const reviewedEffect = { kind: 'projectService' };
    const reviewedEffectDigest = 'a'.repeat(64);
    const databaseMembers = ['DATABASE_URL', 'SECOND_DATABASE_URL'];
    const review = LocalServiceStartApprovalReviewV1Schema.parse({
        request, target: localWorkspace, reviewedEffect, reviewedEffectDigest,
        setup: { required: false, project: { serverId: workspace.serverId, projectId: 'project-1' },
            reviewedEffect, reviewedEffectDigest },
        databaseMembers,
    });
    const sourceScope = { serverId: workspace.serverId, machineId: workspace.machineId };
    const target = { kind: 'worktree' as const, workspace, projectKey: 'project-1', accountId: starter.accountId,
        installationId, source: { kind: 'service' as const, serviceId: targetId, variable: 'DATABASE_URL' } };
    const subject = projectAutomationDatabaseFindingSubjectV1(workspace.serverId, target);
    const otherSubject = projectAutomationDatabaseFindingSubjectV1(workspace.serverId, {
        ...target, source: { ...target.source, variable: 'OTHER_DATABASE_URL' },
    });
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('22222222-2222-4222-8222-222222222222');
    const firstPageId = 'editor-automation';
    const secondPageId = 'wildcard-and-attached-automation';
    const peerId = 'peer-automation';
    const triggers = [
        { automationId: firstPageId, source: subject },
        { automationId: firstPageId, source: otherSubject },
        { automationId: firstPageId, source: subject, disabled: true },
        { automationId: firstPageId, source: subject, disabledInDetail: true },
        { automationId: secondPageId },
        { automationId: secondPageId, source: subject },
        { automationId: 'disabled-automation', source: subject },
        { automationId: peerId, source: subject },
    ].map(({ automationId, source, disabled, disabledInDetail }, index) => {
        const id = AutomationTriggerIdSchema.parse(`11111111-1111-4111-8111-11111111111${index}`);
        const revision = 2;
        const envelopeBinding = { v: 1 as const, automationId, triggerId: id, triggerRevision: revision,
            triggerKind: 'pluginEvent' as const, eventRef: DATABASE_FINDING_EVENT_REF, sourceSelectorId };
        const sourceConfig = { v: 1 as const, sourceScope,
            ...(source === undefined ? {} : { subject: source }) };
        const sourceInstanceId = databaseFindingEventSourceInstanceId(sourceConfig);
        const filter = source === undefined ? { v: 1 as const, all: [{ op: 'eq' as const, field: '/observation/kind',
            value: 'duplicate_work' }] } : null;
        const triggerDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            binding: envelopeBinding, mode: 'e2ee', material: { type: 'legacy', secret, contentRoot },
            writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, randomBytes: getRandomBytes,
            definition: { v: 1, sourceInstanceId, sourceConfig, filter, displayLabel: 'Database', maximumObservationAgeMs: null },
        });
        return { disabledInDetail, triggerDefinitionEnvelope: JSON.stringify(triggerDefinitionEnvelope),
            row: { id, revision, enabled: !disabled, createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
            eventRef: DATABASE_FINDING_EVENT_REF, sourceSelectorId, sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
            observation: { kind: 'checkpointedPull', watcher: { machineId: 'runner', machineInstallationId: 'runner-installation',
                pluginId: DATABASE_FINDING_EVENT_REF.pluginId, materializationId: 'runner-workbench' } },
            sourceStatus: null, sourceCatalogStatus: null },
            transferred: { binding: envelopeBinding, sourceInstanceId, filter, maximumObservationAgeMs: null,
                reportKey: encodeBase64(deriveServiceDatabaseFindingReportKeyV1(contentRoot, {
                    triggerId: id, triggerRevision: revision, sourceInstanceId,
                }), 'base64url') } };
    });
    const [editorExact, , , , editorWildcard, attached, , peer] = triggers;
    const definition = (id: string, enabled = true) => ({
        id, name: 'Database alerts', enabled, description: null, targetType: 'existingSession',
        existingSessionId: 'session-1', templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
    });
    const triggersFor = (id: string) => triggers.filter(item => item.transferred.binding.automationId === id);
    const summary = (id: string, enabled = true) => ({ ...definition(id, enabled), triggers: triggersFor(id).map(item => item.row) });
    const executionRecipe = { v: 1, templateVersion: 1, template: { t: 'encrypted', c: 'unused' },
        triggerEvidence: null, target: { kind: 'existingSession', sessionId: 'session-1' } };
    const listCursors: Array<string | null> = [];
    const detailBatches: unknown[] = [];
    const subjectQueries: unknown[] = [];
    homes.answer(serverId, 'GET /v3/automations', { select: (_input, { url }) => {
        const cursor = new URL(url).searchParams.get('cursor');
        listCursors.push(cursor);
        if (withoutTrigger) return { body: { automations: [], nextCursor: null } };
        return cursor === 'next-page'
            ? { body: { automations: [summary(secondPageId)], nextCursor: null } }
            : { body: { automations: [summary(firstPageId), summary('disabled-automation', false), summary('manual-automation')],
                nextCursor: 'next-page' } };
    } });
    homes.answer(serverId, 'POST /v3/automations/query', { select: query => {
        if (query && typeof query === 'object' && 'details' in query && 'automationIds' in query) {
            detailBatches.push(query.automationIds);
            return { body: { automations: [firstPageId, secondPageId, 'disabled-automation', 'manual-automation', peerId]
                .filter(id => Array.isArray(query.automationIds) && query.automationIds.includes(id))
                .map(id => ({
                    ...definition(id, id !== 'disabled-automation'), executionRecipe,
                    triggers: triggersFor(id).map(({ row, triggerDefinitionEnvelope, disabledInDetail }) => ({
                        ...row, enabled: row.enabled && !disabledInDetail, triggerDefinitionEnvelope,
                    })),
                })), nextCursor: null } };
        }
        const requestedSubject = query && typeof query === 'object' && 'subject' in query ? query.subject : undefined;
        subjectQueries.push(requestedSubject);
        if (withoutTrigger || JSON.stringify(requestedSubject) !== JSON.stringify(subject)) {
            return { body: { automations: [], attached: [], skippedNotSharedCount: 0, nextCursor: null } };
        }
        const attachment = (item: typeof attached, accountId: string) => ({
            automationId: item.transferred.binding.automationId, triggerId: item.row.id,
            workflowDefinitionId: null, revision: item.row.revision, enabled: true, relation: 'direct',
            summary: { kind: 'pluginEvent', eventRef: DATABASE_FINDING_EVENT_REF },
            setUpBy: { accountId, displayName: null },
        });
        return { body: { automations: [], attached: [attachment(attached, starter.accountId), attachment(peer, 'peer-account')],
            skippedNotSharedCount: 0, nextCursor: null } };
    } });
    const route = { ...binding, actionId: pressedRestart ? LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1 : LOCAL_SERVICE_START_ACTION_ID_V1, requestId: 'start-borrowed-service',
        target: { kind: 'machine' as const, machineId: workspace.machineId } };
    const endpoint = `/v1/actions/${route.actionId}`;
    const sentRequest: import('./externalActionAccountTransport').UiActionSentRequest = {};
    let offeredEnvelope: unknown;
    homes.answer(serverId, `${endpoint}/execution-authorization`, { select: body => {
        offeredEnvelope = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope;
        return { status: 503, body: { error: 'target_unavailable', requestId: route.requestId } };
    } });
    if (selection === 'project-scoped' || pressedRestart) launcherRpc.snapshot = payload => {
        if (payload && typeof payload === 'object' && 'startReview' in payload) throw new Error('requester_credentials_unavailable');
        expect(payload).toEqual({ machineId: workspace.machineId, projection: 'database_finding_sources',
            workspaceRoot: workspace.rootPath,
            workspaceRef: { id: workspace.workspaceId, serverId: pressedRestart ? workspace.serverId : localWorkspace.serverId } });
        return { protocolVersion: 1, snapshot: { v: 1, machineId: workspace.machineId, updatedAt: 1,
            targets: [{ id: targetId, source: pressedRestart ? 'managed_service' : 'package_script', machineId: workspace.machineId, workspace: localWorkspace,
                ...(pressedRestart && { sourceClass: { kind: 'managed_service', managedServiceId: 'running-1' },
                    startedByAccountId: starter.accountId, serviceState: 'running' }),
                declaration: request.declaration, title: 'app', confidence: 'high', state: 'available', actions: ['start'],
                databaseFindingMembers: databaseMembers }] } };
    };
    await executeOriginalAccountActionTransport({ account: starter, accountMode: 'e2ee', binding: route,
        input: pressedRestart ? { requestId: route.requestId, action: 'restart_managed', force: false,
            target: { kind: 'managed_service', managedServiceId: 'running-1', machineId: workspace.machineId, workspaceId: workspace.workspaceId } } : request,
        ...(!pressedRestart && selection !== 'project-scoped' ? { nativeServiceStartApproval: review } : {}), authority: 'present_user', sentRequest,
        machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            custodian, accessClass: 'full' },
    });
    const envelope = ExternalActionRequestEnvelopeV2Schema.parse(offeredEnvelope);
    if (!sentRequest.sent?.requestKey) throw new Error('Expected the one-request key');
    const start = openExternalActionRequestV2({ envelope, binding: route, material: sentRequest.sent.requestKey,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
    expect(start).toMatchObject({ serviceDatabaseFinding: {
        publicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot)),
        triggers: withoutTrigger ? [] : [editorExact.transferred, editorWildcard.transferred, attached.transferred],
    } });
    expect(subjectQueries).toEqual([]);
    expect(listCursors).toEqual(withoutTrigger ? [null] : [null, 'next-page']);
    expect(detailBatches).toEqual(withoutTrigger ? [] : [[firstPageId], [secondPageId]]);
});

it('sends an ordinary sealed approval request without database finding material', async () => {
    const captured = await captureEncryptedActionHome(new Uint8Array(32).fill(39));
    const { encryption } = await captured.resolveAccountEncryption();
    if (!encryption || !captured.serverIdentityId) throw new Error('Expected encrypted Account material');
    const material = { type: 'dataKey' as const, machineKey: encryption.getContentPrivateKey() };
    const route = { ...binding, serverIdentityId: captured.serverIdentityId, accountId: captured.accountId,
        actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, requestId: 'ordinary-protected-approval' };
    const input = { artifactId: 'existing-approval', decision: 'approve' };
    const execution = { ok: true as const, result: { status: 'executed' } };
    const endpoint = `/v1/actions/${route.actionId}`;
    let opened: ReturnType<typeof openExternalActionRequestV2>;
    homes.answer(serverId, endpoint, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV2Schema.parse(body);
        opened = openExternalActionRequestV2({ envelope, binding: route, material,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
        return { body: prepareExternalActionResponseV2({ binding: route, request: envelope, material,
            randomBytes: getRandomBytes, executedMachineId: 'machine-1', execution }).response };
    } });
    await expect(executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding: route, input,
        authority: 'present_user' })).resolves.toEqual(execution);
    expect(opened!).toMatchObject({ input });
    expect(opened!).not.toHaveProperty('serviceDatabaseFinding');
});

it('approves a hosted-plugin handoff through the encrypted App transport and delivers once', async () => {
    const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    const { createAccountKeyProofRequiredFailure } = await import('@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission');
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    const target = { serverId: binding.serverIdentityId, sessionId: 'receiving-session' } as const;
    const actionArgs = {
        v: 1 as const,
        sessionChoice: { kind: 'existing' as const, session: { selector: 'sessions' as const, addresses: [target] } },
        delivery: 'send' as const,
        input: { text: 'Design handoff from the hosted plugin' },
        idempotencyKey: 'app-design-handoff-1',
    };
    let stored: ApprovalRequest | null = null;
    let computerHasAccountKey = false;
    const deliveries: unknown[] = [];
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.input.handoff': { approvalRequiredSurfaces: ['plugin'] } } });
    const sharedDeps = {
        approvalsCreate: async ({ request }: { request: ApprovalRequest }) => {
            stored = ApprovalRequestV2Schema.parse(request);
            return { artifactId: 'app-design-handoff-approval' };
        },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }: { request: ApprovalRequest }) => {
            stored = ApprovalRequestV2Schema.parse(request);
            return { ok: true as const };
        },
        isApprovalExecutionOriginCurrent: async () => true,
        resolveSessionReference: async () => ({ kind: 'unique' as const, address: target }),
        sessionSendMessage: async (input: unknown) => {
            if (!computerHasAccountKey) throw createActionExecuteFailureError(createAccountKeyProofRequiredFailure());
            deliveries.push(input);
            return { status: 'accepted' as const, localId: (input as { localId: string }).localId };
        },
    } satisfies Partial<ActionExecutorDeps>;
    const computer = createActionExecutor(sharedDeps);
    const created = await computer.execute('session.input.handoff', actionArgs, {
        surface: 'plugin', authority: 'account_automation', serverId: binding.serverIdentityId,
        serverIdentityId: binding.serverIdentityId, runtimeAccountId: binding.accountId,
        expectedAccountId: binding.accountId, defaultSessionId: 'origin-session',
        actionRequestId: 'app-design-handoff-request', actionsSettings: settings,
        actionCaller: { kind: 'plugin', pluginId: 'happier.design', contributionLocalId: 'mix/handoff',
            occurrenceId: 'app-design-mix-handoff', sourceCustody: { kind: 'development', registeredRootId: 'design-root' } },
    });
    expect(created).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });

    const captured = await captureEncryptedActionHome(new Uint8Array(32).fill(91));
    if (!captured.serverIdentityId) throw new Error('Expected encrypted Account Home identity');
    await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine-1', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, tokenEpoch: 0,
        requesterInvocation: 'optional',
        execute: async (input, transport) => {
            const settled = await computer.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, input, {
                surface: 'ui', authority: 'present_user', serverId: captured.serverIdentityId,
                serverIdentityId: captured.serverIdentityId, runtimeAccountId: captured.accountId,
                ...(transport.requestId ? { actionRequestId: transport.requestId } : {}),
                ...(transport.authorization ? { externalActionExecutionAuthorization: transport.authorization } : {}),
                externalActionTarget: transport.target,
            });
            return settled.ok ? settled.result : settled;
        },
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
    });
    const route = { ...binding, serverIdentityId: captured.serverIdentityId, accountId: captured.accountId,
        actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, requestId: 'app-design-approval-1',
        target: { kind: 'machine' as const, machineId: 'machine-1' } };
    const input = { artifactId: 'app-design-handoff-approval', decision: 'approve' as const };
    const first = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding: route, input, authority: 'present_user' });
    expect(first).toMatchObject({ ok: false, errorCode: 'account_key_proof_required', effectAttempted: false });
    expect(stored).toMatchObject({ status: 'open' });
    expect(deliveries).toHaveLength(0);

    computerHasAccountKey = true;
    const second = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
        binding: { ...route, requestId: 'app-design-approval-2' }, input, authority: 'present_user' });
    expect(second).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(stored).toMatchObject({ status: 'executed' });
    expect(deliveries).toHaveLength(1);
});

function answerOwnedMachine() {
    const machine = { ...createPlainMachineRowFixture({ id: 'machine-1', accountId: 'owner' }), installationId: 'installation-1' };
    homes.answer(serverId, '/v1/machines/machine-1', { body: { machine } });
}

it.each([
    { name: 'broad chooser', contribution: undefined },
    { name: 'Hetzner Configure', contribution: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' } },
])('carries the requester to the owned controller for the $name provisioner list', async ({ contribution }) => {
    const { executeManagedMachineNativeAction } = await import('./machines/managedMachineOrigination');
    const homeId = binding.serverIdentityId;
    const controller = { machineId: 'machine-1', installationId: 'installation-1' };
    const actionId = MACHINE_PROVISIONERS_LIST_ACTION_ID_V1;
    const requestId = 'owned-controller-provisioner-list';
    const input = { homeId, controller, ...(contribution ? { contribution } : {}) };
    const result = { controller, provisioners: [] };
    const execute = vi.fn(() => result);
    await answerExternalActionAccountForHome(homes, serverId, {
        ...controller, actionId, tokenEpoch: 0, requesterInvocation: 'optional', execute,
    });

    await expect(executeManagedMachineNativeAction({ account: account!, actionId, input,
        context: { surface: 'ui', authority: 'present_user', actionRequestId: requestId },
    })).resolves.toEqual({ ok: true, result });

    expect(execute).toHaveBeenCalledExactlyOnceWith(input, expect.objectContaining({
        authorization: expect.objectContaining({ binding: expect.objectContaining({
            ...controller, accountId: binding.accountId, custodianAccountId: binding.accountId, actionId, requestId,
        }) }),
        invocation: expect.objectContaining({ caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' }),
    }));
    expect(homes.requestsFor(`/v1/actions/${actionId}/execution-authorization`)).toHaveLength(1);
});

it.each(['renewed', 'switched during mint', 'retired during renewal', 'captured Home effect'] as const)(
    'binds a Session Send to its original requester through renewal (%s)', async scenario => {
        const accountId = 'sender';
        const expiringToken = createAccountTokenForTests(accountId, { signInId: 'signin', currentAccount: true,
            ...(scenario === 'switched during mint' ? {} : { expiresAtSeconds: Math.floor(Date.now() / 1000) + 60 }) });
        const renewedToken = createAccountTokenForTests(accountId, { signInId: 'signin', currentAccount: true });
        const renewingHome = await homes.addHome({ name: 'Renewing Send', serverUrl: 'https://renewing-send.test',
            serverIdentityId: 'srv_renewing_send', accountId, active: false,
            credentials: { token: expiringToken, refreshCredential: 'hpr1.signin.secret' } });
        let retiredDuringRenewal = false;
        homes.answer(renewingHome, `POST ${ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1}`, {
            select: async () => {
                if (scenario === 'retired during renewal') {
                    await TokenStorage.removeCredentialsForServerUrl('https://renewing-send.test', { serverId: renewingHome });
                    await homes.switchAccount(renewingHome, accountId, { token: renewedToken, refreshCredential: 'hpr1.signin.next' });
                    retiredDuringRenewal = true;
                }
                return { body: { token: renewedToken, refreshCredential: 'hpr1.signin.next' } };
            },
        });
        const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
        const machineId = 'send-machine';
        const sessionId = 'send-session';
        const daemonOpenedRenewedCredential: boolean[] = [];
        await answerExternalActionAccountForHome(homes, renewingHome, {
            actionId, machineId, sessionId, installationId: 'send-installation', tokenEpoch: 0,
            execute(_input, { requesterAccountContext, requestId }) {
                daemonOpenedRenewedCredential.push(requesterAccountContext.token === renewedToken);
                return { status: 'accepted', localId: requestId };
            },
        });
        const captured = await captureLazyActionAccountContext(renewingHome);
        try {
            expect(captured.credentials.token === expiringToken, 'Send starts with an expiring sign-in').toBe(true);
            const assertRetainedHomeEffectUsesOriginalBearer = async () => {
                const path = '/v1/teams/update';
                const team = teamSummaryFixture({ id: 'send-team', name: 'Updated team' });
                homes.answer(renewingHome, `POST ${path}`, { body: team });
                if (!captured.requestHomeAction) throw new Error('Expected the Home effect transport');
                const status = await captured.requestHomeAction(path, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ v: 1, teamId: team.id, name: team.name }),
                }, { includeAuth: true, retry: 'none' }, async response => response.status);
                expect(status).toBe(200);
                expect(homes.requestsFor(path).map(request => request.token === expiringToken),
                    'The retained Home effect uses the original bearer').toEqual([true]);
            };
            if (scenario === 'captured Home effect') {
                await assertRetainedHomeEffectUsesOriginalBearer();
                expect(homes.requestsFor(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1)).toHaveLength(0);
                return;
            }
            const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
            if (scenario === 'switched during mint') {
                homes.answer(renewingHome, `POST ${mintPath}`, { select: async () => {
                    await homes.switchAccount(renewingHome, 'other-sender', { currentAccount: true });
                    return { status: 401, body: {} };
                } });
            }
            const send = (localId: string) => executeOriginalAccountMachineAction({
                account: captured, actionId, requestId: localId, machineId, sessionTarget: { kind: 'session', sessionId },
                input: { sessionId, message: 'Send after renewal', localId, reply: 'none' }, authority: 'present_user',
                invocation: { caller: { kind: 'host' }, authority: 'present_user', surface: 'ui' },
            });
            const firstSendId = 'send-message';
            if (scenario !== 'renewed') {
                await expect(send(firstSendId)).rejects.toMatchObject({ code: 'action_account_scope_changed' });
                expect(retiredDuringRenewal).toBe(scenario === 'retired during renewal');
                expect(homes.requestsFor(mintPath).map(request => request.token === expiringToken))
                    .toEqual(scenario === 'switched during mint' ? [true] : []);
                expect(homes.requestsFor('/v1/actions/session.message.send')).toHaveLength(0);
                expect(captured.credentials.token === expiringToken).toBe(true);
                return;
            }
            await expect(send(firstSendId)).resolves.toEqual({ ok: true, result: { status: 'accepted', localId: firstSendId } });
            expect(homes.requestsFor(mintPath).map(request => request.token === renewedToken),
                'Home admits the Send under the renewed sign-in').toEqual([true]);
            expect(daemonOpenedRenewedCredential, 'The daemon opens the same renewed sign-in for that Send').toEqual([true]);
            expect(homes.requestsFor(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1)).toHaveLength(1);

            await assertRetainedHomeEffectUsesOriginalBearer();

            const nextSendId = 'next-send-message';
            await expect(send(nextSendId)).resolves.toEqual({ ok: true, result: { status: 'accepted', localId: nextSendId } });
            expect(homes.requestsFor(mintPath).map(request => request.token === renewedToken),
                'The next Send still mints with the renewed bearer').toEqual([true, true]);
            expect(daemonOpenedRenewedCredential, 'Both Sends reach the daemon with the renewed bearer').toEqual([true, true]);
            expect(homes.requestsFor(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1)).toHaveLength(1);
        } finally { captured.dispose(); }
    },
);

async function answerRequesterOperationWithAsk(machineId: string, operationId: string) {
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    const { TEAM_SETUP_RUN_CHILD_ACTION_IDS_V1: child } = await import('@happier-dev/protocol/teams/actionIdsV1');
    const homeId = binding.serverIdentityId;
    const policy = ActionsSettingsV1Schema.parse({ v: 1, actions: { [child.operation]: { approvalRequiredSurfaces: ['ui'] } } });
    const receive = createActionExecutor({ actionOperationAction: async ({ input }) => {
        expect(input).toMatchObject({ machineId, operationId, waitForTerminal: true });
        return { kind: 'found', operation: { version: 1, revision: 1, operationId, actionId: child.machine,
            scope: { accountId: binding.accountId, machineId }, state: 'succeeded', title: 'Machine setup',
            createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'unsupported' } };
    } });
    await answerExternalActionAccountForHome(homes, serverId, { machineId, actionId: child.operation, tokenEpoch: 0,
        requesterInvocation: 'optional',
        execute: async (input, received) => {
            const settled = await receive.execute(child.operation, input, {
                surface: received.invocation?.surface ?? 'ui', authority: 'present_user',
                actionCaller: received.invocation?.caller ?? { kind: 'host' }, actionsSettings: policy,
                serverId: homeId, serverIdentityId: homeId, runtimeAccountId: binding.accountId,
                actionRequestId: received.requestId, externalActionTarget: received.target,
                externalActionExecutionAuthorization: received.authorization,
                presentUserConfirmation: received.invocation?.presentUserConfirmation,
            });
            return settled.ok ? settled.result : settled;
        },
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null });
}

it.each(['authorization', 'delivery'] as const)('resumes the accepted requester operation after a Home connection drop during %s', async (phase) => {
    const captured = account!;
    const actionId = ACTION_OPERATION_GET_ACTION_ID_V1;
    const machineId = 'machine-1';
    const operationId = 'accepted-start';
    const terminal = { kind: 'found', operation: { operationId, state: 'succeeded' } };
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const interruptedPath = phase === 'authorization' ? mintPath : `/v1/actions/${actionId}`;
    const execute = vi.fn((input: unknown) => {
        expect(input).toMatchObject({ serverId: binding.serverIdentityId, machineId, operationId, waitForTerminal: true });
        return terminal;
    });
    await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId, tokenEpoch: 0,
        requesterInvocation: 'none', execute });
    let interrupted = false;
    setRuntimeFetch((input, init) => {
        if (!interrupted && String(input) === `${captured.endpointUrl}${interruptedPath}`) {
            interrupted = true;
            return Promise.reject(new TypeError('Failed to fetch'));
        }
        return homes.request(input, init);
    });

    await expect(executeOriginalAccountRequesterOperation({ account: captured, actionId, requestId: 'await-start',
        input: { serverId, machineId, operationId, waitForTerminal: true } })).resolves.toEqual({ ok: true, result: terminal });
    expect(interrupted).toBe(true);
    expect(homes.requestsFor(mintPath)).toHaveLength(phase === 'authorization' ? 1 : 2);
    expect(execute).toHaveBeenCalledTimes(1);
});

it('reads the requester handoff terminal result on its controller after Home reconnects', async () => {
    const { observeActionOperationByRequestId } = await import('@/sync/domains/actionOperations/observeActionOperationByRequestId');
    const { ACTION_OPERATION_LIST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/operations/actionIdsV1');
    const machineId = 'handoff-controller';
    const requestId = 'move-with-workspace-sync';
    const operationId = 'admitted-handoff';
    const requestIdentity = { actionId: 'session.handoff', requestId };
    const accepted = { version: 1, revision: 1, operationId, ...requestIdentity,
        scope: { accountId: binding.accountId, machineId }, state: 'running', title: 'Move Session',
        createdAt: 1, startedAt: 2, cancellation: 'unsupported' };
    const terminal = { ...accepted, revision: 2, state: 'failed', settledAt: 3,
        error: { errorCode: 'workspace_ref_not_ready', error: 'Workspace endpoint unavailable' } };
    const list = vi.fn((input: unknown) => {
        expect(input).toMatchObject({ machineId, requestIdentity });
        return { items: [accepted], nextCursor: null };
    });
    await answerExternalActionAccountForHome(homes, serverId, { actionId: ACTION_OPERATION_LIST_ACTION_ID_V1,
        machineId, tokenEpoch: 0, requesterInvocation: 'none', execute: list });
    const execute = vi.fn((input: unknown) => {
        expect(input).toMatchObject({ machineId, operationId, waitForTerminal: true });
        return { kind: 'found', operation: terminal };
    });
    await answerExternalActionAccountForHome(homes, serverId, { actionId: ACTION_OPERATION_GET_ACTION_ID_V1,
        machineId, tokenEpoch: 0, requesterInvocation: 'none', execute });
    let interrupted = false;
    setRuntimeFetch((input, init) => {
        if (!interrupted && String(input) === `${account!.endpointUrl}/v1/actions/${ACTION_OPERATION_GET_ACTION_ID_V1}`) {
            interrupted = true;
            return Promise.reject(new TypeError('Failed to fetch'));
        }
        return homes.request(input, init);
    });
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const pending = observeActionOperationByRequestId({ serverId, accountId: binding.accountId, machineId, requestIdentity,
        requesterScopedLookup: true, waitForPublication: false, signal: controller.signal });
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    await expect(pending).resolves.toMatchObject(terminal);
    expect(interrupted).toBe(true);
});

it('settles an accepted operation wait when its Account retires before Home reconnects', async () => {
    const captured = account!;
    const actionId = ACTION_OPERATION_GET_ACTION_ID_V1;
    const machineId = 'machine-1';
    const operationId = 'accepted-start';
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const execute = vi.fn();
    await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId, tokenEpoch: 0,
        requesterInvocation: 'none', execute });
    const probeStarted = createDeferred<'probing'>();
    const probeResponse = createDeferred<Response>();
    let deliveryInterrupted = false;
    const requestCountBeforeWait = homes.requestsFor(mintPath).length;
    setRuntimeFetch((input, init) => {
        if (String(input) === `${captured.endpointUrl}/v1/actions/${actionId}`) {
            deliveryInterrupted = true;
            return Promise.reject(new TypeError('Failed to fetch'));
        }
        if (deliveryInterrupted && String(input) === `${captured.endpointUrl}/v1/auth/ping`) {
            probeStarted.resolve('probing');
            return probeResponse.promise;
        }
        return homes.request(input, init);
    });
    const result = executeOriginalAccountRequesterOperation({ account: captured, actionId, requestId: 'await-start',
        input: { serverId, machineId, operationId, waitForTerminal: true } });
    try {
        await expect(Promise.race([probeStarted.promise, result])).resolves.toBe('probing');
        await TokenStorage.removeCredentialsForServerUrl(captured.endpointUrl, { serverId });
        await expect(result).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        expect(homes.requestsFor(mintPath)).toHaveLength(requestCountBeforeWait + 1);
        expect(execute).not.toHaveBeenCalled();
    } finally {
        probeResponse.resolve(Response.json({ ok: true }));
    }
});

it('goes on waiting for a computer another machine makes after a Home connection drop', async () => {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { ManagedMachineFullV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const captured = account!;
    const actionId = ACTION_OPERATION_GET_ACTION_ID_V1;
    const homeId = binding.serverIdentityId;
    const controller = { machineId: 'team-controller', installationId: 'team-installation' };
    const operationId = 'accepted-creation';
    const provider = { pluginId: 'custom.compute', localId: 'vm' };
    const machine = ManagedMachineFullV1Schema.parse({ id: 'being-made', homeId, custodianAccountId: captured.accountId, controller,
        launch: { provider, schemaVersion: 1, name: 'E2B', choices: {} },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        resource: { contributionRef: provider, schemaVersion: 1, value: { resourceId: 'native-guest' } },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    homes.answer(serverId, 'POST /v1/machines/managed/actions/get', { body: machine });
    const settled = { kind: 'found', operation: { version: 1, revision: 1, operationId, actionId: 'machines.managed.acquire',
        scope: { accountId: captured.accountId, machineId: controller.machineId }, state: 'succeeded', title: 'E2B',
        createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'unsupported' } };
    const execute = vi.fn(() => settled);
    await answerExternalActionAccountForHome(homes, serverId, { ...controller, actionId, tokenEpoch: 0,
        requesterInvocation: 'optional', execute });
    let interrupted = false;
    setRuntimeFetch((input, init) => {
        if (!interrupted && String(input) === `${captured.endpointUrl}/v1/actions/${actionId}`) {
            interrupted = true;
            return Promise.reject(new TypeError('Failed to fetch'));
        }
        return homes.request(input, init);
    });

    const result = await createDefaultActionExecutor().execute(actionId,
        { serverId: homeId, machineId: controller.machineId, operationId, managed: { homeId, managedId: machine.id }, waitForTerminal: true },
        { serverId, expectedAccountId: captured.accountId, surface: 'ui', authority: 'present_user' });

    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'found', operation: { operationId, state: 'succeeded' } } });
    expect(interrupted).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
});

it('settles the Team Setup wait with the parent review under installed Ask policy', async () => {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { TEAM_SETUP_RUN_ACTION_ID_V1, TEAM_SETUP_RUN_CHILD_ACTION_IDS_V1: child } =
        await import('@happier-dev/protocol/teams/actionIdsV1');
    const machineId = 'machine-1';
    const homeId = binding.serverIdentityId;
    const operationId = 'accepted-setup';
    const machine = { homeId, machineId, targets: [{ homeId, machineId, desiredRevision: 0,
        sources: [{ kind: 'direct', setup: {} }], recipePlans: [] }] };
    await answerExternalActionAccountForHome(homes, serverId, { machineId, actionId: child.machine, tokenEpoch: 0,
        requesterInvocation: 'optional', execute: () => ({ operationId }) });
    await answerRequesterOperationWithAsk(machineId, operationId);
    const executor = createDefaultActionExecutor();
    const context = { serverId, expectedAccountId: binding.accountId, surface: 'ui' as const, authority: 'present_user' as const };
    const result = await executor.executeConfirmed(TEAM_SETUP_RUN_ACTION_ID_V1,
        { serverId: homeId, homeId, machineId, machine, repositories: [] }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { completed: true, machineSettlement: null } });
    const direct = await executor.execute(child.operation, { serverId: homeId, machineId, operationId, waitForTerminal: true },
        { ...context, interactivePresentation: 'unavailable' });
    expect(direct).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
});

it('carries the confirmation for a standalone operation wait under installed Ask policy', async () => {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { ACTION_OPERATION_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/operations/actionIdsV1');
    const machineId = 'machine-1';
    const operationId = 'accepted-setup';
    await answerRequesterOperationWithAsk(machineId, operationId);

    const result = await createDefaultActionExecutor().executeConfirmed(ACTION_OPERATION_GET_ACTION_ID_V1,
        { serverId: binding.serverIdentityId, machineId, operationId, waitForTerminal: true },
        { serverId, expectedAccountId: binding.accountId, surface: 'ui', authority: 'present_user' });

    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'found', operation: { operationId } } });
});

it.each(['project', 'child refusal', 'connection lost'] as const)(
    'settles a read-only Railway options Action through the Account bridge: %s', async outcome => {
        if (!account) throw new Error('Expected captured Account');
        const { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
        const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
        const { createDeploymentTargetOptionsResource } = await import('@happier-dev/plugin-sdk/resources');
        const { isPluginError } = await import('@happier-dev/plugin-sdk/errors');
        const { createTestResourceInvocationContext } = await import('@happier-dev/plugin-sdk/testing');
        const child = { pluginId: 'happier.deploy.railway', localId: 'target-options-read' };
        const option = { value: 'railway-project', label: 'Selected Railway project' };
        const childFailure = { ok: false as const, errorCode: 'missing_option_dependency', error: 'missing_option_dependency',
            details: { requiredDraftPath: 'providerAccountId' } };
        const credentialRef = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'selected' };
        const optionInput = { actionId: formatQualifiedPluginActionId({ ...child, localId: 'targets-inspect-v1' }),
            fieldPath: outcome === 'child refusal' ? 'railwayEnvironmentId' : 'providerAccountId',
            draftInput: { credentialRef,
                credentialPrincipal: { kind: 'account', accountId: 'owner', target: { kind: 'account', account: credentialRef } } } };
        const optionsBinding = { ...binding, actionId, requestId: 'railway-options' };
        const optionsPath = '/v1/actions/' + actionId;
        const resource = createDeploymentTargetOptionsResource(child, 'deployment.railway.options', () => ({}));
        homes.answer(serverId, optionsPath, { select: async body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            const query = getActionSpec(actionId).inputSchema.parse(envelope.input);
            let execution;
            try {
                const bytes = await resource.read(createTestResourceInvocationContext({ query,
                    async readAction(ref, input) {
                        expect(ref).toEqual(child);
                        expect(input).toMatchObject({ credentialRef, fieldPath: optionInput.fieldPath });
                        return outcome === 'child refusal' ? childFailure : { ok: true, result: { options: [option] } };
                    },
                }));
                const page = JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes));
                execution = { ok: true, result: getActionSpec(actionId).outputSchema!.parse({
                    actionId: query.actionId, fieldPath: query.fieldPath, optionsSourceId: null, ...page,
                }) };
            } catch (error) {
                if (!isPluginError(error)) throw error;
                execution = { ok: false, errorCode: error.code, error: error.code, details: error.details };
            }
            return outcome === 'connection lost' ? { dispatchThenFail: true }
                : { body: { v: 1, actionId, requestId: envelope.requestId, execution } };
        } });
        const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: optionsBinding, input: optionInput });
        if (outcome === 'project') {
            expect(result).toEqual({ ok: true, result: { actionId: optionInput.actionId, fieldPath: optionInput.fieldPath,
                optionsSourceId: null, options: [option] } });
        } else if (outcome === 'child refusal') {
            expect(result).toEqual({ ...childFailure, requestId: optionsBinding.requestId });
        } else {
            expect(result).toMatchObject({ ok: false, errorCode: 'server_unreachable',
                failureCause: { phase: 'external_action.http.execute' } });
        }
    },
);

it('routes a Team Environment capture read to Home admission without a Machine grant', async () => {
    if (!account) throw new Error('Expected captured Account');
    const admissionPath = '/v1/actions/action.invoke/execution-authorization';
    const refusal = projectExternalActionHttpError('credential_scope_denied');
    homes.answer(serverId, admissionPath, { status: refusal.statusCode, body: refusal.payload });

    const result = await executeOriginalAccountMachineAction({ account, actionId: 'action.invoke',
        input: { action: parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1)!,
            input: { source: { kind: 'environment', serverId: binding.serverIdentityId, environmentId: 'environment' } } },
        machineId: 'collector', requestId: 'team-capture-read', authority: 'present_user' });

    expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
    expect(homes.requestsFor(admissionPath)).toHaveLength(1);
    expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
    expect(homes.requestsFor('/v1/machines/collector')).toHaveLength(0);
});

it.each(['plain', 'e2ee'] as const)("checks a shared Full computer before sealing a %s requester's deployment health sign-in", async mode => {
    const captured = mode === 'e2ee' ? await captureEncryptedActionHome(new Uint8Array(32).fill(91)) : account;
    if (!captured) throw new Error('Expected captured Account');
    const actionId = 'deployments.health.current';
    const machineId = 'machine-1';
    const input = { serverId: binding.serverIdentityId, environmentId: 'environment', targetLinkId: 'link', machineId };
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        actionId, machineId, installationId: 'shared-installation', tokenEpoch: 0, accessClass: 'full', sharedMachineRole: 'use',
        custodian: { accountId: 'custodian', displayName: 'Custodian' }, requesterInvocation: 'credentials',
        execute: (received, context) => {
            expect(received).toMatchObject(input);
            expect(context.requesterAccountContext).toBeTruthy();
            return { freshness: 'current' };
        },
    });
    let wrongBinding = false;
    homes.answer(serverId, 'POST /v1/actions/deployments.health.current/execution-authorization', {
        select: async (_body, request) => {
            const response = await boundary.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected deployment read authorization');
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(await response.json());
            const installation = authorization.installationRecipient;
            if (!installation) throw new Error('Expected the Home’s installation');
            const scope = { installation, homeId: binding.serverIdentityId, machineId, custodianAccountId: 'custodian' };
            const { custodianRecipient } = await signGuestComputerFixture(scope);
            return { status: response.status, body: { ...authorization, installationRecipient: {
                ...installation, accessClass: 'full', custodianRecipient,
                ...(wrongBinding ? { installationBinding: (await signGuestComputerFixture(scope)).installationBinding } : {}),
            } } };
        },
    });
    const read = (requestId: string) => executeOriginalAccountMachineAction({ account: captured, requestId, actionId, machineId, input,
        authority: mode === 'e2ee' ? 'present_user' : 'account_automation' });
    const first = await read('automation-health');
    expect.soft(first, JSON.stringify(first)).toEqual({ ok: true, result: { freshness: 'current' } });

    wrongBinding = true;
    const signInRequests = homes.requestsFor(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1).length;
    expect.soft(await read('automation-health-wrong-key')).toMatchObject({ ok: false, errorCode: 'target_unavailable',
        failureCause: { errorCode: 'machine_key_changed' } });
    expect(homes.requestsFor('/v1/actions/deployments.health.current')).toHaveLength(1);
    expect(homes.requestsFor(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1)).toHaveLength(signInRequests);
});

it('admits each native stage-log read with the installation key from its Home authorization', async () => {
    if (!account) throw new Error('Expected captured Account');
    const captured = account;
    const actionId = 'deployments.logs.read';
    const machineId = 'machine-1';
    const installationId = 'stage-log-installation';
    const place = { environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'link',
        machineId, installationId, kind: 'build' as const };
    const logPage = { ok: true, ...place, logs: { kind: 'page', page: {
        sourceRevision: 'stage-log', text: 'stage output', nextCursor: null, truncated: false,
    } } };
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        actionId, machineId, installationId, tokenEpoch: 0, requesterInvocation: 'optional',
        execute: (input, received) => {
            expect(input).toMatchObject(place);
            expect(Boolean(received.invocation)).toBe(received.requestId !== 'stage-log-unreviewed');
            if (received.invocation) {
                expect(received.authorization?.binding).toMatchObject({ machineId, installationId, custodianAccountId: 'owner' });
            }
            return logPage;
        },
    });
    const mintPath = '/v1/actions/deployments.logs.read/execution-authorization';
    let returnInstallationKey = true;
    let substituteInstallation = false;
    homes.answer(serverId, `POST ${mintPath}`, { select: async (_body, request) => {
        const response = await boundary.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected stage-log mint response');
        const { installationRecipient, ...minted } = ExternalActionExecutionAuthorizationV1Schema.parse(await response.json());
        return { status: response.status, body: { ...minted, ...(substituteInstallation
            ? { binding: { ...minted.binding, installationId: 'another-installation' } } : {}),
            ...(returnInstallationKey ? { installationRecipient } : {}) } };
    } });
    const read = (requestId: string, reviewed = true) => executeOriginalAccountMachineAction({
        account: captured, requestId, actionId, machineId, input: { serverId: binding.serverIdentityId, ...place, tail: true },
        authority: 'present_user',
        ...(reviewed ? { invocation: { caller: { kind: 'host' }, authority: 'present_user', surface: 'ui' } } : {}),
    });
    expect(await read('stage-log-first')).toMatchObject({ ok: true, result: logPage });
    expect(await read('stage-log-next')).toMatchObject({ ok: true, result: logPage });
    expect(homes.requestsFor(mintPath)).toHaveLength(2);
    expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);

    returnInstallationKey = false;
    expect(await read('stage-log-missing-key')).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(homes.requestsFor('/v1/actions/deployments.logs.read')).toHaveLength(2);

    returnInstallationKey = true;
    expect(await read('stage-log-unreviewed', false)).toMatchObject({ ok: true, result: logPage });
    expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);

    substituteInstallation = true;
    expect(await read('stage-log-substituted-installation')).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(homes.requestsFor('/v1/actions/deployments.logs.read')).toHaveLength(3);
});

it.each(['plain', 'e2ee'] as const)('seals the mounted selection and operands while Home admits only the database read (%s Account)', async accountMode => {
    if (!account) throw new Error('Expected captured Account');
    const { deriveAccountMachineKeyFromRecoverySecret } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const secret = new Uint8Array(32).fill(23);
    const captured = accountMode === 'e2ee' ? await captureEncryptedActionHome(secret) : account;
    const action = parseQualifiedPluginActionId(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1)!;
    const target = { kind: 'managed_deployment' as const, environment: { serverId: binding.serverIdentityId,
        projectSourceId: 'source', environmentId: 'environment' }, targetLinkId: 'link',
        contribution: { pluginId: 'happier.neon', contributionId: 'database' },
        platformProjectId: 'project', branchId: 'branch', database: 'selected' };
    const sourceCustody = { kind: 'development' as const, registeredRootId: 'workbench-root' };
    const source = { pluginId: 'acme.insight-source', contributionId: 'source',
        sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' } };
    const point = { pointId: 'insight-sources', protocol: { id: 'insights-source', version: 1 } };
    const detail = { pluginId: source.pluginId, localId: 'detail' };
    const sourceSelection = { target: { pluginId: action.pluginId, sourceCustody }, point, contributor: source };
    const carrier = PluginUiSelectedActionInputCarrierV1Schema.parse({
        operation: { point, contributor: { ...source, occurrenceId: 'private-source-occurrence' },
            role: 'detail', action: detail },
        result: { kind: 'submitted', action: detail, input: { target, recordKey: 'private-record' },
            selection: sourceSelection, connectedAccount: { kind: 'none' },
            presentation: { connectedAccountLabel: null, machineDisplayName: null } },
    });
    const input = { action, input: { target, recordKey: 'private-record', sourceSelection } };
    const route = { ...binding, actionId: 'action.invoke' as const, requestId: 'protected-read' };
    const actionPath = '/v1/actions/action.invoke';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(19));
    const mountedBinding = { pluginId: action.pluginId, contributionLocalId: 'database-workbench',
        occurrenceId: 'mounted-occurrence', sourceCustody };
    const selection = { carrier, input };
    homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, token: 'signed-home-read', installationRecipient: installationRecipientAnswerFixture(installation, 'installation-1'), binding: { ...route, machineId: 'machine-1',
            contributedActionId: formatQualifiedPluginActionId(action),
            installationId: 'installation-1', custodianAccountId: route.accountId, accountEncryptionMode: accountMode,
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(route.actionId, { action, input: { target } }),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } } };
    } });
    let forwarded: unknown;
    const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
    homes.answer(serverId, actionPath, { select: body => {
        forwarded = body;
        const execution = { ok: true, result: 'accepted' };
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: envelope.v === 2
            ? prepareExternalActionResponseV2({ binding: route, request: envelope, executedMachineId: 'machine-1', execution,
                material, randomBytes: nacl.randomBytes }).response
            : { v: 1, actionId: route.actionId, requestId: route.requestId, execution } };
    } });
    expect(await executeOriginalAccountActionTransport({ account: captured, accountMode, binding: route, input, authority: 'account_automation',
        pluginInvocation: { kind: 'mountedPluginSurface', mountedBinding },
        invocation: { caller: { kind: 'plugin', ...mountedBinding }, surface: 'ui',
            authority: 'account_automation', selectedActionInput: selection },
        machineCustody: { accountMode, installationId: 'installation-1',
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian: { accountId: route.accountId } } }))
        .toEqual({ ok: true, result: 'accepted' });
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(forwarded);
    expect(JSON.stringify(request.envelope)).not.toMatch(/private-record|private-source-occurrence/u);
    const content = accountMode === 'e2ee' ? openExternalActionRequestV2({ envelope: request.envelope, binding: route, material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 }) : null;
    expect(content ?? request.envelope).toMatchObject({ input: { action, input: { target } } });
    const box = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
        purpose: { kind: 'external_action' }, machineId: 'machine-1', installationId: 'installation-1',
        serverIdentityId: binding.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
    // The computer's published key gets the facts of an own encrypted call; its content stays under the Account key.
    if (accountMode === 'plain') expect(box).toMatchObject({ invocation: { selectedActionInput: selection } });
    else {
        expect(box?.invocation).toMatchObject({ caller: { kind: 'plugin' } });
        expect(JSON.stringify(box)).not.toMatch(/private-record|private-source-occurrence/u);
        expect(content?.invocationContent).toEqual({ selectedActionInput: selection });
    }
});

async function execute() {
    if (!account) throw new Error('Expected captured Account');
    const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding,
        input: { machineId: 'machine-1', pluginId: 'example.plugin' }, authority: 'present_user' });
    expect(homes.requestsFor(path)).toHaveLength(1);
    expect(ActionExecuteFailureSchema.safeParse(result).success).toBe(true);
    return result;
}

async function answerProjectServicePlacement(secret: Uint8Array, value: 'saved' | 'none' | 'unavailable') {
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { buildWorkspaceExecutionConfigRowIdV1, WORKSPACE_EXECUTION_CONFIG_ROUTE_V1 } =
        await import('@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1');
    const { sealWorkspaceExecutionConfigContentV1 } = await import('@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1');
    const { createDefaultWorkspaceExecutionSettingsV1 } = await import('@happier-dev/protocol/workspaces/projectWorkerPreferencesV1');
    const settings = { ...createDefaultWorkspaceExecutionSettingsV1(), services: { web: { runsOn: { kind: 'primary' as const }, unavailable: 'fail' as const } } };
    const rowId = buildWorkspaceExecutionConfigRowIdV1({ serverId: binding.serverIdentityId, refId: 'own-folder' });
    homes.answer(serverId, `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`, value === 'unavailable'
        ? { status: 503, body: { error: 'unavailable' } }
        : { body: value === 'none' ? { status: 'absent' } : { status: 'present', revision: 1,
            content: sealWorkspaceExecutionConfigContentV1({ mode: 'e2ee', material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), rowId, value: settings, randomBytes: getRandomBytes }) } });
    return { 'own-folder': value === 'none' ? null : settings };
}

const changedReviewer = { roleId: 'reviewer', instructionsOverride: [{ kind: 'inline' as const, id: 'inline', scope: 'session' as const, text: 'My review rules' }] };
/** This person's Home holds their Role changes, sealed to their Account; readable without a secret. */
async function answerChangedReviewer(secret?: Uint8Array, overrides: Record<string,
    import('@happier-dev/protocol/prompts/roles/rolesV1').RoleInstructionsOverrideV1> = { reviewer: changedReviewer }) {
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
    const { sealPromptLibraryContentV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    answerPromptLibraryRows(PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
        content: sealPromptLibraryContentV1({ mode: secret ? 'e2ee' : 'plain', material: secret ? { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) } : null,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), record: key === 'role-overrides'
                ? { key, value: { v: 1, overrides } } : emptyPromptLibraryRecordV1(key) }) })));
}
const projectSecretId = '7ca9503c-838a-4a46-9228-000000000001';
/** This person's Project in one folder of a computer: its secrets by variable, each their own, with its value. */
async function answerOwnProject(machineId: string, rootPath: string, secrets: Readonly<Record<string, string>>, encryptedWith?: Uint8Array,
    relationship: 'owner' | 'recipient' = 'owner') {
    const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const cipher = createProjectAccountRowCipherV1(encryptedWith ? { mode: 'e2ee', randomBytes: getRandomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(encryptedWith) } } : { mode: 'plain' });
    const home = binding.serverIdentityId;
    const own = Object.entries(secrets).map(([name, value], index) => ({ name, value, resourceId: projectSecretId.slice(0, -1) + String(index + 1) }));
    const folder = { id: 'own-folder', serverId: home, machineId, rootPath, projectKey: 'own-project', createdAtMs: 1 };
    const project = { kind: 'project-organization' as const, serverId: home, projectKey: 'own-project' };
    const rows = [
        { key: { kind: 'workspace-ref' as const, serverId: home, id: folder.id }, value: folder },
        { key: project, value: { environmentBindings: { v: 1 as const, bindings: Object.fromEntries(own.map(({ name, resourceId }) =>
            [name, { ref: formatSharedSavedSecretRefV1(resourceId), revision: 1 }])) } } }];
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
        rows: rows.map(row => ({ key: row.key, revision: 0, content: cipher.seal(row) })) } });
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: SavedSecretResourceMaterialsResponseV1Schema.parse({
        resources: own.map(({ resourceId, name, value }) => ({ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
            entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship, ownerAccountId: relationship === 'owner' ? binding.accountId : 'colleague', name,
                kind: 'token', revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            storedContent: { t: 'plain', v: { v: 1, name, kind: 'token', value } } })) }) });
    if (!encryptedWith) {
        const { WORKSPACE_EXECUTION_CONFIG_ROUTE_V1 } = await import('@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1');
        homes.answer(serverId, `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`, { body: { status: 'absent' } });
    }
    const setupValue: NonNullable<ProjectRequestRowsV1['setups']>[number]['value'] =
        encryptedWith ? {} : { executionSettings: { [folder.id]: null } };
    return { rows: { workspaceRefs: [folder], setups: [{ key: project, value: setupValue }] }, secrets };
}

/** This person's own Agents on the Home, one of them with somebody else's secret. Returns how `mine` goes to another person's computer. */
async function answerOwnAgents(sealing: Omit<Parameters<typeof sealAcpCatalogContentV1>[0], 'record' | 'mode'>, lender = 'other-owner',
    includeReplayAgent = false) {
    const borrowed = formatSharedSavedSecretRefV1('somebody-elses');
    const agents = [['mine', { t: 'literal', v: 'mine-key' }], ['borrowed', { t: 'savedSecret', secretId: borrowed }]];
    if (includeReplayAgent) agents.push(['replay-agent', { t: 'literal', v: 'replay-key' }]);
    const record = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: agents.map(([id, key]) => ({
        id, name: id, title: id, launch: { kind: 'command', command: `/guest/${String(id)}` }, env: { MODE: { t: 'literal', v: 'quiet' }, API_KEY: key }, createdAt: 1, updatedAt: 1 })) });
    homes.answer(serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1, content: sealAcpCatalogContentV1({ mode: 'e2ee', ...sealing, record }) } });
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [{ resourceId: 'somebody-elses', encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: { t: 'plain', v: { v: 1, name: 'Lent', kind: 'token', value: 'somebody-elses-key' } },
        entry: { ref: borrowed, source: 'shared_resource', relationship: 'recipient', ownerAccountId: lender, name: 'Lent', kind: 'token', revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } } }] } });
    return ['mine-key', 'somebody-elses-key', ...(includeReplayAgent ? ['replay-key'] : [])].map((key, index) => ({ definition: { ...record.definitions[index]!, env: { MODE: { t: 'literal', v: 'quiet' } } },
        secretEnvironment: { API_KEY: key } }));
}

async function answerDirectlyLentModel(accountSecret: Uint8Array | null, requestId: string, withdrawn = false,
    choice: Readonly<{ teamId?: string; resourceId?: string; expectedResourceRevision?: number; modelId?: string }> = {}) {
    const { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialOtherV1, createTeamCredentialDirectMaterialStoredV1, TeamCredentialDirectMaterialPayloadV1Schema } =
        await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
    const { deriveExecutionRunIdFromActionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
    const model = { kind: 'team_credential_provider_model' as const, teamId: 'lending-team', resourceId: 'lent-model', expectedResourceRevision: 5,
        deliveryMode: 'direct' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model', ...choice };
    const sourceMember = { kind: 'provider_credential_slot' as const, connectionId: ProviderConnectionIdSchema.parse('lender-connection'), credentialSlotId: 'apiKey' };
    const payload = TeamCredentialDirectMaterialPayloadV1Schema.parse({ v: 1, domain: 'happier.team-credential-direct-material',
        homeServerIdentityId: binding.serverIdentityId, teamId: model.teamId, resourceId: model.resourceId,
        resourceRevision: model.expectedResourceRevision, recipientAccountId: binding.accountId, sourceMember, sourceVersion: 'lender-source',
        material: { kind: 'provider_api_key', value: 'fixture-lent-model-key', runtimeBinding: {
            provider: { identity: { pluginId: 'acme.models', localId: 'models' }, definitionRevision: 1 },
            endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://provider.test/v1', protocol: 'openai-responses', publicHeaders: {},
                credentialTransport: { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
                    destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } }] } } });
    const recipientMode = accountSecret ? 'e2ee' as const : 'plain' as const;
    const stored = !accountSecret ? createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode: 'plain' }) : createTeamCredentialDirectMaterialOtherV1({ payload, kem: await loadXWingDraft11(), randomBytes: getRandomBytes,
        recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(accountSecret)))).publicKey });
    const path = `/v2/teams/${model.teamId}/credential-resources/${model.resourceId}/direct-material`;
    const directAdmission = { reasoningEffort: { allowedValues: ['low', 'high'], value: 'low' } };
    homes.answer(serverId, `POST ${path}`, { select: body => {
        expect(body).toMatchObject({ resourceId: model.resourceId, slot: { kind: 'provider_model' },
            consumer: { kind: 'execution_run', executionRunId: deriveExecutionRunIdFromActionRequestId(requestId), workerMachineId: 'machine-1' },
            requesterRunStart: { installationId: expect.any(String), token: expect.any(String) } });
        return { body: withdrawn ? { status: 'unavailable', reason: 'access_removed' } : { status: 'ready', recipientMode, stored,
            admittedResource: { teamId: model.teamId, directAdmission },
            expected: { homeServerIdentityId: binding.serverIdentityId, teamId: model.teamId, resourceId: model.resourceId,
                resourceRevision: model.expectedResourceRevision, recipientAccountId: binding.accountId, sourceVersion: payload.sourceVersion,
                sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(sourceMember) } } };
    } });
    return { model, payload, directAdmission, path };
}

describe('captured Account Action response decoding', () => {
    it('keeps an older encrypted Session on its current computer when a plain Account cannot move it to a friend', async () => {
        if (!account) throw new Error('Expected captured Account');
        const machineId = 'machine-1';
        const custodian = { accountId: 'custodian', displayName: 'Custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }),
                accessClass: 'full', installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' },
            } : null).json(),
        }) });
        const leave = vi.fn(async () => 0);
        const requestId = 'older-encrypted-move';
        const result = await executeOriginalAccountMachineAction({
            account, actionId: 'session.spawn_new', requestId, authority: 'present_user', machineId,
            movesSession: { sessionId: 'older-session', sourceMachineId: 'machine-own', dataKey: new Uint8Array(32).fill(19), recap: { maxSeedChars: 9000 }, leave },
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey: requestId, executionTarget: { serverId, machineId },
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            })),
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'account_encryption_mode_mismatch' });
        expect(leave).not.toHaveBeenCalled();
    });

    it('records requester disclosure on the first Full spawn after scoped plain starts on the same Machine', async () => {
        if (!account) throw new Error('Expected captured Account');
        const machineId = 'machine-1';
        const installationId = 'installation-1';
        const custodian = { accountId: 'custodian', displayName: 'Custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const xWing = installationXWingFixture(installation.secretKey).recipient;
        const installationMlDsa65PublicKey = encodeBase64(installation.publicKey, 'base64url');
        const actionId = 'session.spawn_new';
        const actionPath = `/v1/actions/${actionId}`;
        let accessClass: 'restricted' | 'full' = 'restricted';
        const noticeWrites: unknown[] = [];
        let scopedCollect: unknown;
        const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        deleteServerFeaturesSnapshot({ serverId });
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: binding.serverIdentityId },
        } });
        homes.answer(serverId, 'GET /v1/features', { body: features });
        homes.answer(serverId, 'GET /v1/features/authenticated', { body: features });
        homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 7, content: {
            t: 'plain', v: { sessionMessageCollect: { afterMinutes: 7 } },
        } } });
        retirePresentationNotice();
        onTestFinished(() => retirePresentationNotice());
        homes.answer(serverId, 'POST /v1/kv', { select: body => {
            noticeWrites.push(body);
            return { body: { success: true, results: [{ key: requesterMachineNoticeKey(machineId), version: 0 }] } };
        } });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }),
                accessClass, installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', ...(accessClass === 'restricted' ? { sessionStart: 'scoped' as const } : {}) },
            } : null).json(),
        }) });
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const { envelope, movesSessionId, startsWithoutSignIn } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (movesSessionId) expect(startsWithoutSignIn).toBe(true);
            return { body: { v: 1, token: 'home-spawn-proof', binding: { ...binding, actionId,
                requestId: envelope.requestId, target: envelope.target, machineId, installationId,
                custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain', machineRuntimeDemand: 'required',
                ...(accessClass === 'restricted' || startsWithoutSignIn ? { restrictedTarget: true } : {}),
                ...(movesSessionId ? { movesSession: { sessionId: movesSessionId, fromMachineId: 'old', fromInstallationId: 'old-installation', atSeq: 1 } } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
                installationRecipient: { installationId, installationMlDsa65PublicKey,
                    installationXWingPublicKey: encodeBase64(xWing.publicKey, 'base64url') } } };
        } });
        homes.answer(serverId, actionPath, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const opened = openExternalActionRequesterAccountContextV1({ authorization: executionAuthorization,
                purpose: { kind: 'external_action' }, machineId, installationId, serverIdentityId: binding.serverIdentityId,
                installationXWing: installationXWingFixture(installation.secretKey) });
            const moved = executionAuthorization?.binding.movesSession;
            if (envelope.requestId === 'restricted-spawn') scopedCollect = (envelope.v === 1 ? envelope.startValues : undefined)?.sessionMessageCollect;
            if (moved) {
                expect(envelope).not.toHaveProperty('startValues.recap');
                expect(envelope).not.toHaveProperty('startValues.sessionMessageCollect');
            }
            if (executionAuthorization?.binding.restrictedTarget) expect(opened).toBeNull();
            else expect(opened).toMatchObject({ token: createOtherComputerSignInTokenForTests(account!.accountId, machineId) });
            return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: executionAuthorization?.binding.restrictedTarget
                ? { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId: moved?.sessionId ?? 'restricted-session' }
                : projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId: 'full-session',
                    executionTarget: { serverId: binding.serverIdentityId, machineId }, organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'notRequested' } }) } } };
        } });
        homes.answer(serverId, `POST /v1/access-keys/restricted-session/${machineId}`, { body: { success: true } });
        homes.answer(serverId, 'POST /v1/sessions/restricted-session/machine-secret-grants', { body: { ok: true, grants: [] } });
        const recapId = 'moved-session';
        homes.answer(serverId, `POST /v1/access-keys/${recapId}/${machineId}`, { body: { success: true } });
        homes.answer(serverId, `POST /v1/sessions/${recapId}/machine-secret-grants`, { body: { ok: true, grants: [] } });
        const leave = vi.fn(async () => 0);
        const run = (requestId: string, movesSessionId?: string) => executeOriginalAccountMachineAction({
            account: account!, actionId, requestId, authority: 'present_user', machineId,
            ...(movesSessionId ? { movesSession: { sessionId: movesSessionId, sourceMachineId: 'old', dataKey: null, recap: { maxSeedChars: 9000 }, leave } } : {}),
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey: requestId, executionTarget: { serverId, machineId },
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            })),
        });

        await expect(run('restricted-spawn')).resolves.toMatchObject({ ok: true, result: { sessionId: 'restricted-session' } });
        expect(scopedCollect).toEqual({ afterMinutes: 7 });
        expect(noticeWrites).toEqual([]);
        expect(readPresentationNotice()).toBeNull();

        accessClass = 'full';
        await expect(run('recap-move', recapId)).resolves.toMatchObject({ ok: true, result: { sessionId: recapId } });
        expect(leave).toHaveBeenCalledOnce();
        expect(noticeWrites).toEqual([]);
        expect(readPresentationNotice()).toBeNull();
        const full = await run('full-spawn');
        expect(full, JSON.stringify(full)).toMatchObject({ ok: true, result: { sessionId: 'full-session' } });
        await vi.waitFor(() => expect(readPresentationNotice()?.key)
            .toBe(`machine-requester-use:${binding.serverIdentityId}:${machineId}`));
        expect(noticeWrites).toEqual([{ mutations: [{ key: requesterMachineNoticeKey(machineId), version: -1, value: expect.any(String) }] }]);
    });

    it('asks the Home for no sign-in when a Restricted Machine takes none, as when its page lists terminals', async () => {
        const machineId = 'machine-1';
        const custodian = { accountId: 'custodian', displayName: 'Custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }),
                accessClass: 'restricted', installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' as const },
            } : null).json(),
        }) });
        const path = '/v1/actions/machines.terminal.list';
        homes.answer(serverId, `${path}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-read-proof',
                installationRecipient: installationRecipientAnswerFixture(installation, 'installation-1'), binding: { ...binding, actionId: 'machines.terminal.list',
                requestId: envelope.requestId, target: envelope.target, machineId, installationId: 'installation-1',
                custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain', restrictedTarget: true,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
        } });
        const result = await executeOriginalAccountMachineAction({ account: account!, actionId: 'machines.terminal.list',
            requestId: 'terminals-of-a-restricted-machine', authority: 'present_user', machineId, input: { machineId } });
        expect(homes.requestsFor(`${path}/execution-authorization`)).toHaveLength(1);
        expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false });
        expect(homes.requestsFor(path)).toEqual([]);
        expect(homes.requestsFor('/v1/account/sign-ins/other-computer')).toEqual([]);
    });

    it.each([
        ['refuses before relay on the owner’s Restricted computer', 'restricted'],
        ['relays exactly once to the owner’s Full computer', 'full'],
    ] as const)('confirmed plain kept-file Open %s', async (_contract, accessClass) => {
        if (!account?.serverIdentityId) throw new Error('Expected captured Account and Home identity');
        const { ExternalActionExecutionAuthorizationAnswerV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
        const { computeActionInputApprovalDigestV1 } = await import('@happier-dev/protocol/actions/decisionAuthority');
        const { OFFICE_EDITOR_OPEN } = await import('@happier-dev/plugins-office-editor');
        const machineId = 'machine-1';
        const target = { kind: 'machine', machineId } as const;
        const installationId = 'installation-1';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const custodian = { accountId: account.accountId, displayName: 'Owner' };
        const actionId = 'action.invoke';
        const requestId = `plain-kept-open-${accessClass}`;
        const actionPath = '/v1/actions/action.invoke';
        const admissionPath = `${actionPath}/execution-authorization`;
        const input = {
            action: OFFICE_EDITOR_OPEN,
            input: {
                source: { kind: 'artifact', artifactId: 'kept-deck', revision: '1' },
                edition: { revision: '1', sha256: '0'.repeat(64) },
                parentOrigin: 'https://plugin-transport.test',
                selection: { service: { pluginId: OFFICE_EDITOR_OPEN.pluginId, localId: 'collabora' }, accountId: 'https://collabora.test/' },
            },
        };
        const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: custodian.accountId }),
            installationId, accessClass, ...machineRowKeysFixture(installation, installationId),
            access: { custodian, role: 'manage' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? row : null).json(),
        }) });
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        homes.answer(serverId, admissionPath, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(envelope.target).toEqual(target);
            const authorization = ExternalActionExecutionAuthorizationAnswerV1Schema.parse({
                v: 1,
                token: 'home-office-open-proof',
                installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass },
                binding: {
                    ...binding, actionId, requestId, target, machineId, installationId, admittedMachineRole: 'manage',
                    contributedActionId: formatQualifiedPluginActionId(OFFICE_EDITOR_OPEN),
                    custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain',
                    ...(accessClass === 'restricted' ? { restrictedTarget: true } : {}),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                },
            });
            expect(isExternalActionAuthorizationBoundToEnvelope(authorization.binding, { actionId, machineId, envelope })).toBe(true);
            return { body: authorization };
        } });
        homes.answer(serverId, actionPath, { body: { v: 1, actionId, requestId, execution: { ok: true, result: { received: true } } } });

        const result = await executeOriginalAccountMachineAction({ account, actionId, requestId, machineId,
            authority: 'present_user',
            invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
                presentUserConfirmation: { actionId, requestId, target, accountId: custodian.accountId, serverId: account.serverIdentityId,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, input) },
            },
            input,
        });
        expect(homes.requestsFor(admissionPath)).toHaveLength(1);
        if (accessClass === 'restricted') {
            expect(result).toMatchObject({
                ok: false,
                errorCode: 'requester_account_material_unavailable',
                effectAttempted: false,
                failureCause: { nativeErrorReason: 'restricted_machine' },
            });
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
        } else {
            expect(result).toMatchObject({ ok: true, result: { received: true } });
            expect(homes.requestsFor(actionPath)).toHaveLength(1);
        }
    });

    it.each(['Office Inspect', 'Connected Editor Open', 'Connected Editor Inspect', 'Connected Editor Discard'] as const)(
        'reports why a Restricted guest cannot run %s before sending the Action',
        async label => {
            if (!account) throw new Error('Expected captured Account');
            const { DOCUMENT_PREVIEWS_PLUGIN_ID, OFFICE_ACTION_IDS } = await import('@happier-dev/protocol/actions/documentPreviewsActionMetadata');
            const { OFFICE_EDITOR_OPEN, OFFICE_EDITOR_RECOVERY_ACTIONS } = await import('@happier-dev/plugins-office-editor');
            const actions = {
                'Office Inspect': { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.inspect },
                'Connected Editor Open': OFFICE_EDITOR_OPEN,
                'Connected Editor Inspect': OFFICE_EDITOR_RECOVERY_ACTIONS.inspect,
                'Connected Editor Discard': OFFICE_EDITOR_RECOVERY_ACTIONS.discard,
            };
            const action = actions[label];
            const machineId = 'machine-1';
            const target = { kind: 'machine', machineId } as const;
            const installationId = 'installation-1';
            const custodian = { accountId: 'custodian' };
            const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
            const actionId = 'action.invoke';
            const root = { ...binding, actionId, requestId: 'restricted-office-inspect', target };
            const path = '/v1/actions/action.invoke';
            const admissionPath = `${path}/execution-authorization`;
            await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
            homes.answer(serverId, admissionPath, { select: body => {
                const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(envelope.target).toEqual(target);
                return { body: { v: 1, token: 'home-restricted-proof',
                    installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: { ...root,
                        machineId, installationId, admittedMachineRole: 'use', contributedActionId: formatQualifiedPluginActionId(action),
                        custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain', restrictedTarget: true,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    } } };
            } });
            const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: root,
                input: { action, input: { source: { kind: 'workspaceFile', machineId, workspaceId: 'guest-checkout', path: 'report.docx' } } },
                authority: 'present_user',
                machineCustody: { accountMode: 'plain', accessClass: 'restricted', installationId,
                    installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
            });
            expect(homes.requestsFor(admissionPath)).toHaveLength(1);
            const { RESTRICTED_MACHINE_MESSAGE } = await import('@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1');
            expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
                error: RESTRICTED_MACHINE_MESSAGE,
                failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'requester_account_material_unavailable',
                    nativeErrorReason: 'restricted_machine', httpStatus: null },
            });
            if (label === 'Office Inspect' && !result.ok) {
                const { createPluginSurfaceActionFailureError, projectPluginActionFailure } =
                    await import('@/components/plugins/surfaces/actionFailure');
                const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
                const { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } = await import('@/text');
                const previousLanguage = getPreferredLanguage();
                try {
                    await preloadTranslations('fr');
                    setPreferredLanguageFromSettings('fr');
                    const sentence = t('errors.restrictedMachineOperationUnsupported');
                    expect(sentence).not.toBe(RESTRICTED_MACHINE_MESSAGE);
                    const failure = projectPluginActionFailure({ ...result, code: result.errorCode, message: result.error });
                    expect(createPluginSurfaceActionFailureError(failure)).toMatchObject({ message: sentence });
                    const presentation = presentActionExecutionFailure({ ...result, message: result.error });
                    expect(presentation.reason).toBe(sentence);
                    expect(presentation.technicalDetails).not.toContainEqual(expect.objectContaining({ value: RESTRICTED_MACHINE_MESSAGE }));
                } finally {
                    setPreferredLanguageFromSettings(previousLanguage);
                }
            }
            expect(homes.requestsFor(path)).toEqual([]);
            expect(homes.requestsFor('/v1/account/sign-ins/other-computer')).toEqual([]);
        },
    );

    it.each([[2, 1], [400, 3]])('pins %i restricted Start Profile defaults in %i selected Home reads and names a withdrawn default', async (count, readsPerStart) => {
        if (!account) throw new Error('Expected captured Account');
        const machineId = 'machine-1';
        let custodian = { accountId: 'distinct-custodian', displayName: 'Custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }),
                accessClass: 'restricted', installationId: 'installation-1',
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
            } : null).json(),
        }) });
        const profileId = 'restricted-defaults';
        const defaults = Array.from({ length: count }, (_, index) => {
            const resourceId = `7ca9503c-838a-4a46-9228-${String(index).padStart(12, '0')}`;
            return { name: `PROFILE_TOKEN_${index}`, resourceId, revision: index + 3,
                ref: formatSharedSavedSecretRefV1(resourceId) };
        });
        const profile = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [],
            secretBindings: Object.fromEntries(defaults.map(({ name, ref }) => [name, ref])),
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId,
                name: 'Restricted fixture', createdAt: 1, updatedAt: 2,
                envVarRequirements: defaults.map(({ name }) => ({ name, required: true })),
                extraEnvironmentVariables: [{ name: 'TYPED_TOKEN', value: 'typed-into-the-preset', isSecret: true }] } },
        });
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        homes.answer(serverId, 'GET /v4/connect/qualified/group', { body: { group: { v: 1, ref: { service, groupId: 'pool-1' },
            incarnation: 'pool-incarnation', displayName: 'Pool', policy: { v: 2 }, activeConnectedAccountId: 'account-now',
            generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1, members: [] } } });
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: {
            row: { status: 'present', revision: 4, content: { t: 'plain', v: profile } },
            transferControl: { status: 'present', revision: 1, content: { t: 'plain', v: {
                v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [],
            } } },
        } });
        const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: defaults.map(({ resourceId, ref, revision }) => ({
            resourceId, encryptionMode: 'plain', recipientEnvelope: null,
            entry: { ref, source: 'shared_resource', relationship: 'recipient', ownerAccountId: 'other-owner', name: resourceId,
                kind: 'token', revision, materialStatus: 'ready',
                capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
            storedContent: { t: 'plain', v: { v: 1, name: resourceId, kind: 'token', value: `synthetic-value:${resourceId}` } },
        })) });
        let withdrawn: string | null = null;
        let failResource: string | null = null;
        const reads: string[][] = [];
        homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { select: (_body, { url }) => {
            const target = new URL(url);
            const selected = [...target.searchParams.getAll('resourceId'), ...target.searchParams.getAll('resourceIds')];
            expect(selected.length).toBeGreaterThan(0);
            reads.push(selected);
            if (`GET ${target.pathname}${target.search} HTTP/1.1`.length > 8190) return { status: 431 };
            if (failResource && selected.includes(failResource)) return { status: 503 };
            return { body: { resources: materials.resources.filter(row => 'resourceId' in row
                && selected.includes(row.resourceId) && row.resourceId !== withdrawn) } };
        } });
        const actionId = 'session.spawn_new';
        const authorizationPath = `/v1/actions/${actionId}/execution-authorization`;
        homes.answer(serverId, authorizationPath, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(envelope).toMatchObject({ input: { secretReferenceOverlay: { v: 1,
                bindings: Object.fromEntries(defaults.map(({ name, ref, revision }) => [name, { ref, revision }])),
            }, connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
                source: 'connected', selection: 'profile', profileId: 'account-now' } } } } });
            expect(JSON.stringify(envelope)).not.toMatch(/synthetic-value:|typed-into-the-preset/u);
            return { status: 403, body: { error: 'credential_scope_denied' } };
        } });
        const start = (requestId: string) => executeOriginalAccountMachineAction({
            account: account!, actionId, requestId, authority: 'present_user', machineId,
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey: requestId, executionTarget: { serverId, machineId }, profileId,
                connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
                    source: 'connected', selection: 'group', groupId: 'pool-1' } } },
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            })),
        });

        await expect(start('profile-start')).resolves.toMatchObject({ ok: false,
            errorCode: 'credential_scope_denied', effectAttempted: false });
        const last = defaults.at(-1)!;
        withdrawn = last.resourceId;
        await expect(start('profile-withdrawn')).resolves.toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable',
            effectAttempted: false, details: { name: last.name, reason: 'unavailable' } });
        const selected = defaults.map(({ resourceId }) => resourceId);
        expect(reads).toHaveLength(2 * readsPerStart);
        expect(reads.slice(0, readsPerStart).flat()).toEqual(selected);
        expect(reads.slice(readsPerStart).flat()).toEqual(selected);

        if (count > 2) {
            withdrawn = null;
            failResource = last.resourceId;
            await expect(start('profile-late-read-failed')).resolves.toMatchObject({ ok: false,
                errorCode: 'saved_secret_unavailable', effectAttempted: false });
            expect(reads.slice(2 * readsPerStart).flat()).toEqual(selected);
        }
        expect(homes.requestsFor(authorizationPath)).toHaveLength(1);

        // An Agent that writes a secret into a longer value sends the value itself, so only this person's own goes along.
        withdrawn = failResource = null;
        homes.answer(serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [{
            id: 'review', name: 'review', title: 'Review', launch: { kind: 'command', command: 'review-agent', args: [] }, createdAt: 1, updatedAt: 1,
            env: { AGENT_HEADER: { t: 'template', template: 'Bearer {token}', vars: { token: { t: 'savedSecret', secretId: defaults[0]!.ref } } } },
            capabilities: { supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'no' } }] } } } });
        const startAgent = (requestId: string) => executeOriginalAccountMachineAction({ account: account!, actionId, requestId, authority: 'present_user', machineId,
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey: requestId, executionTarget: { serverId, machineId },
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'review' } })) });
        await expect(startAgent('shared-with-me')).resolves.toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', effectAttempted: false,
            details: { name: 'AGENT_HEADER', reason: 'not_shareable' } });
        expect(homes.requestsFor(authorizationPath)).toHaveLength(1);
        // Their own Restricted computer shows it to nobody else, so there the start goes on to the Home.
        custodian = { accountId: binding.accountId, displayName: 'Me' };
        homes.answer(serverId, authorizationPath, { status: 403, body: { error: 'credential_scope_denied' } });
        await expect(startAgent('on-my-own-computer')).resolves.toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
        expect(homes.requestsFor(authorizationPath)).toHaveLength(2);
    });

    // The same journey against a real Home and daemon: machines.restrictedAppStart.
    it('asks the Home for nothing that would carry the sign-in to a Machine that runs the person\'s Sessions without it', async () => {
        if (!account) throw new Error('Expected captured Account');
        const machineId = 'machine-1';
        let runsWithoutSignIn = true;
        let accessClass: 'full' | 'restricted' = 'restricted';
        // Like the Home, name the access class and the start only to a request that asks for them.
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async (body, { init }) => {
            const asks = new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1';
            return { body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: 'custodian' }), ...(asks ? { accessClass } : {}),
                installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(17)).publicKey, 'base64url'),
                access: { custodian: { accountId: 'custodian', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
                    ...(asks && runsWithoutSignIn ? { sessionStart: 'scoped' as const } : {}) },
            } : null).json() };
        } });
        const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const answerFeatures = (accessClassRead: boolean) => {
            const features = createRootLayoutFeaturesResponse({
                features: { machines: { enabled: true, accessClassRead: { enabled: accessClassRead } } },
                capabilities: { serverIdentity: { serverIdentityId: binding.serverIdentityId } },
            });
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
            deleteServerFeaturesSnapshot({ serverId });
        };
        const sessionId = 'session-1';
        const reviewInput = {
            cwd: '/repo', scope: 'repository', instructions: 'Review the repository.',
            reviewers: [{ kind: 'engine', engineId: 'claude' }],
        } as const;
        const attachedReview = [REVIEW_START_ACTION_ID_V1, { ...reviewInput, sessionId }] as const;
        const detachedReview = [REVIEW_START_ACTION_ID_V1, { ...reviewInput, target: { kind: 'detached' } }] as const;
        const detachedRun = [EXECUTION_RUN_START_ACTION_ID_V1, {
            intent: 'delegate', sessionId: null, instructions: 'Summarize.',
            backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        }] as const;
        const aboutSession = [
            ['session.message.send', { sessionId, message: 'hello', reply: 'wait', timeoutSeconds: 30 }],
            ['session.history.get', { sessionId }],
            ['session.goal.set', { sessionId, objective: 'Ship it' }], ['session.permission_mode.set', { sessionId, permissionMode: 'read-only' }],
            ['session.fork', { sessionId }], ['session.open', { sessionId, intent: 'resume' }], ['session.stop', { sessionId }],
            ['session.delete', { sessionId }],
            [EXECUTION_RUN_START_ACTION_ID_V1, { ...detachedRun[1], sessionId }],
        ] as const;
        const onMachine = ['agents.models.list', { agentId: 'codex', machineId }] as const;
        // An Ask is decided on the Machine that asked: Home decides whether the sign-in may travel there.
        const decide = [APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: 'approval-1', decision: 'approve' }] as const;
        // Reading their own kept Runs needs no sign-in on that Machine.
        const listRuns = ['execution.run.list', { sessionId }] as const;
        const deleteSession = ['session.delete', { sessionId }] as const;
        for (const [actionId] of [...aboutSession, onMachine, decide, listRuns, attachedReview]) {
            homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { status: 403, body: { error: 'credential_scope_denied' } });
        }
        const run = ([actionId, input]: (typeof aboutSession)[number] | typeof onMachine | typeof decide | typeof listRuns | typeof attachedReview | typeof detachedReview | typeof detachedRun,
            sessionTarget?: { kind: 'session'; sessionId: string }) => executeOriginalAccountMachineAction({
            account: account!, actionId, requestId: `request-${actionId}`, authority: 'present_user', machineId, input, sessionTarget });
        const asked = () => homes.requests.filter(request => request.path.startsWith('/v1/actions/')).map(request => request.path);

        for (const action of aboutSession) {
            // Each is the first Action after a cold start: the app has not loaded what this Home offers yet.
            answerFeatures(true);
            expect(await run(action), action[0]).toMatchObject({ ok: false, effectAttempted: false,
                failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
        }
        // A Home that cannot say how the Machine starts Sessions gets no sign-in either.
        answerFeatures(false);
        expect(await run(aboutSession[2])).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false });
        expect(await run(detachedReview, { kind: 'session', sessionId })).toMatchObject({
            ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
        });
        expect(await run(detachedRun, { kind: 'session', sessionId })).toMatchObject({
            ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
        });
        expect(asked()).toEqual([]);
        accessClass = 'full';
        answerFeatures(true);
        // Full access lets the guest ask the Home to authorize cleanup on this installation.
        expect(await run(deleteSession)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
        // A detached Review and detached Run still go through to Home for the Machine.
        expect(await run(detachedReview)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
        expect(await run(detachedRun)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
        answerFeatures(true);
        // Work on the Machine itself, and the same Session Action on any other Machine, still ask the Home.
        await run(onMachine);
        await run(decide);
        await run(listRuns);
        runsWithoutSignIn = false;
        await run(aboutSession[2]);
        expect(asked()).toEqual([
            '/v1/actions/session.delete/execution-authorization',
            bindExternalActionExecutionAuthorizationHttpPathV1(REVIEW_START_ACTION_ID_V1),
            bindExternalActionExecutionAuthorizationHttpPathV1(EXECUTION_RUN_START_ACTION_ID_V1),
            `/v1/actions/${onMachine[0]}/execution-authorization`,
            `/v1/actions/${decide[0]}/execution-authorization`,
            `/v1/actions/${listRuns[0]}/execution-authorization`,
            '/v1/actions/session.goal.set/execution-authorization',
        ]);

        accessClass = 'restricted';
        runsWithoutSignIn = true;
        answerFeatures(true);
        await expect(run(attachedReview)).resolves.toMatchObject({
            ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
        });
        const reviewPath = bindExternalActionExecutionAuthorizationHttpPathV1(REVIEW_START_ACTION_ID_V1);
        const attachedRequest = ExternalActionExecutionAuthorizationRequestV1Schema.parse(homes.requestsFor(reviewPath).at(-1)?.input);
        expect(attachedRequest).toMatchObject({
            machineId, startsWithoutSignIn: true, envelope: { v: 1, input: { sessionId } },
        });
    });

    /** The person's own Codex sign-in right after a page load: the app has listed the plugin and not opened it yet. */
    const ownCodex = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, revision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        expiry: String(Date.now() + 3_600_000), selection: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
            source: 'connected' as const, selection: 'profile' as const, profileId: 'own-account' } } } };
    const ownCodexPool = (groupId: string) => ({ v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
        source: 'connected' as const, selection: 'group' as const, groupId } } });
    /** The Home knows one Pool, "pool", which uses the person's own account now. */
    const ownCodexPoolAnswer = (_body: unknown, request: Readonly<{ url: string }>) => {
        const ref = JSON.parse(new URL(request.url).searchParams.get('group')!) as { groupId: string };
        return ref.groupId === 'pool' ? { body: { group: { v: 1, ref, incarnation: 'pool-incarnation', displayName: 'Pool', policy: { v: 2 },
            activeConnectedAccountId: 'own-account', generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1, members: [] } } }
            : { status: 404, body: { error: 'not_found' } };
    };
    function answerBorrowedCodexPool(teamCredential: { teamId: string; resourceId: string }, deliveryMode: 'brokered' | 'direct' = 'brokered', poolName = 'Pool', options?: { personalMember: boolean; withdrawn: boolean }) {
        homes.answer(serverId, 'GET /v4/connect/qualified/group', { select: (body, request) => {
            const answer = ownCodexPoolAnswer(body, request);
            if (!answer.body.group) return answer;
            const { teamId, resourceId } = teamCredential;
            return { body: { group: { ...answer.body.group, displayName: poolName, activeConnectedAccountId: null,
                activeTeamCredentialMemberKey: 'borrowed-member',
                members: [
                    ...(options?.personalMember ? [{ v: 1, enabled: true, connectedAccountId: 'own-account',
                        state: { v: 1 }, createdAt: 1, updatedAt: 1 }] : []),
                    { v: 1, enabled: true, memberKey: 'borrowed-member', teamCredential: { teamId, resourceId },
                        state: { v: 1 }, createdAt: 1, updatedAt: 1 },
                ],
            } } };
        } });
        const model = { kind: 'team_credential_provider_model', ...teamCredential, expectedResourceRevision: 5,
            deliveryMode, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' };
        homes.answer(serverId, `POST ${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`, { select: body => {
            const input = TeamCredentialResourceDiscoverInputV1Schema.parse(body);
            expect(input).toMatchObject({ teamIds: [teamCredential.teamId], resourceIds: [teamCredential.resourceId], executionMachineId: 'machine-1' });
            const applications = (input.applications ?? []).filter(application => 'implementationIdentity' in application);
            expect(applications.length).toBeGreaterThan(0);
            const resource = { id: teamCredential.resourceId, teamId: teamCredential.teamId, displayName: null,
                sourceOwnerDisplayName: null, resourceRevision: 5, readiness: { kind: 'available' }, recoveryAction: null,
                mayBroker: deliveryMode === 'brokered', mayReceiveDirect: deliveryMode === 'direct',
                directMaterialState: 'never_delivered', sessionUsePolicy: null, sourcePresentation: null };
            const applicationPages = (input.applications ?? []).map(application => ({ nextCursor: null,
                resources: !options?.withdrawn && 'implementationIdentity' in application ? [{ ...resource, providerModels: [{ selection: model,
                    application, descriptor: { id: model.modelId, name: 'Team model' }, sourceRevision: 'lent-revision', availability: 'available' }] }] : [] }));
            return { body: { resources: applicationPages.flatMap(page => page.resources).slice(0, 1),
                applicationPages, nextCursor: null, failures: [] } };
        } });
        return model;
    }
    async function answerSavedCodexDefaultPool(sealing: Omit<Parameters<typeof import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1').sealConnectedAccountCatalogContentV1>[0], 'mode' | 'record'>) {
        const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
        const { getBundledAgentDeclaration } = await import('@/agents/catalog/catalog');
        const codex = getBundledAgentDeclaration('codex')!;
        homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'present', revision: 1,
            content: sealConnectedAccountCatalogContentV1({ mode: 'e2ee', ...sealing,
                record: { key: 'purposes', value: { v: 1, bindings: [{
                    target: { kind: 'group', service: ownCodex.service, groupId: 'pool' },
                    purpose: { consumer: codex.identity, purpose: codex.connectedAccounts![0]!.purpose },
                }] } },
            }) } });
    }
    async function installOwnCodexAccount(captured: Awaited<ReturnType<typeof captureEncryptedActionHome>>, mode: 'plain' | 'e2ee' = 'e2ee', settings?: unknown) {
        if (!captured) throw new Error('Expected captured Account');
        const { service, revision: ownCredentialRevision, expiry: ownExpiry } = ownCodex;
        const { replacePluginAccountAvailabilityProjection } = await loadPackagedPlugins();
        const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
        const { scope } = captured.accountLifetime;
        replacePluginAccountAvailabilityProjection({ scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        homes.answer(serverId, 'GET /v4/connect/qualified/credential', { body: {
            ref: { service, accountId: 'own-account' }, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: ownCredentialRevision, configurationRevision: settings ? 'own-settings' : null, metadata: { kind: 'oauth', scopes: [] },
            content: await createUiConnectedAccountContent(captured).seal('credential', mode, { v: 1, values: {
                accessToken: 'own-access', refreshToken: 'own-refresh', expiresAtMs: ownExpiry } }),
        } });
        if (settings) homes.answer(serverId, 'GET /v4/connect/qualified/configuration', { body: {
            target: { kind: 'account', ref: { service, accountId: 'own-account' } }, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: ownCredentialRevision, configurationRevision: 'own-settings',
            configurationContent: await createUiConnectedAccountContent(captured).seal('configuration', mode, settings),
        } });
    }

    it('refuses a shared Pool immediately for an encrypted restricted Workflow on another computer', async () => {
        const captured = await captureEncryptedActionHome(new Uint8Array(32).fill(47), 1);
        const { readWorkflowRunSignInNeedsV1 } = await import('@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1');
        const { readWorkflowRunSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
        const pooled = ownCodexPool('pool');
        answerBorrowedCodexPool({ teamId: 'lending-team', resourceId: 'lent-sign-in' }, 'brokered', 'Main');
        const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'step' as const, id: 'work', input: [],
            result: { kind: 'text' as const }, document: { text: 'Work', references: [], attachments: [] },
            execution: { connectedServices: pooled, conversation: { kind: 'fresh' as const } } }] };
        const needs = readWorkflowRunSignInNeedsV1({ request: { source: definition }, savedSources: [] });
        await expect(readWorkflowRunSignInsInContext(captured, needs,
            { machineId: 'machine-1', custodianAccountId: 'other-person' }, undefined, 'restricted')).rejects.toMatchObject({
            errorCode: 'hosted_worker_use_not_allowed', error: 'Choose your own computer with Full access to use this sign-in.',
            effectAttempted: false,
        });
    });

    it.each(['named', 'saved', 'withdrawn'] as const)('uses the active shared Pool model for a plain Full Run (%s)', async choice => {
        if (!account) throw new Error('Expected captured Account');
        const captured = account;
        const { getBundledAgentDeclaration } = await import('@/agents/catalog/catalog');
        const codex = getBundledAgentDeclaration('codex')!;
        const machineId = 'machine-1';
        const installationId = 'installation';
        const custodian = { accountId: 'other-person', displayName: 'Machine custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const { answerMachineProjectionDescribeAtRpcBoundary } = await import('@/dev/testkit/mocks/machineProjectionRpc');
        const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        machineProjectionRpc.describe = answerMachineProjectionDescribeAtRpcBoundary(() => ({ supported: false, reason: 'not-supported' }));
        clearDaemonMergedProjectionCacheForTests();
        onTestFinished(() => {
            machineProjectionRpc.describe = undefined;
            clearDaemonMergedProjectionCacheForTests();
        });
        const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: `plain-guest-run-${choice}`, target: { kind: 'machine' as const, machineId } };
        expect(root.accountId).not.toBe(custodian.accountId);
        const authorization = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        const actionPath = `/v1/actions/${actionId}`;
        const execution = { ok: true, result: { runId: 'plain-run', callId: 'call', sidechainId: 'sidechain' } };
        await installOwnCodexAccount(captured, 'plain');
        const model = answerBorrowedCodexPool({ teamId: 'lending-team', resourceId: 'lent-sign-in' }, 'brokered', 'Main',
            { personalMember: true, withdrawn: choice === 'withdrawn' });
        homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{
                target: { kind: 'group', service: ownCodex.service, groupId: 'pool' },
                purpose: { consumer: codex.identity, purpose: codex.connectedAccounts![0]!.purpose },
            }] } } } },
        });
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'plain', v: {} } } });
        homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }),
                installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), accessClass: 'full',
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' },
            } : null).json(),
        }) });
        homes.answer(serverId, authorization, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-run-proof', binding: { ...root, machineId, installationId,
                admittedMachineRole: 'use', accountEncryptionMode: 'plain', custodianAccountId: custodian.accountId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
                installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full' } } };
        } });
        homes.answer(serverId, actionPath, { body: { v: 1, actionId, requestId: root.requestId, execution } });
        const result = await executeOriginalAccountMachineAction({ account: captured, actionId, requestId: root.requestId,
            machineId, authority: 'present_user', foreignTargetOnly: true,
            input: { machineId, sessionId: null, intent: 'agent', cwd: '/repo', instructions: 'Summarize.',
                backendTarget: { kind: 'backend', backendId: 'codex' }, permissionMode: 'read_only',
                retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
                ...(choice === 'named' ? { connectedServices: ownCodexPool('pool') } : {}) },
        });
        if (choice === 'withdrawn') {
            expect(result).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed',
                details: { poolName: 'Main' }, effectAttempted: false });
            expect(homes.requestsFor(authorization)).toHaveLength(0);
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
        } else {
            expect(result, homes.requests.map(({ path }) => path).join(', ')).toEqual(execution);
            const { envelope, executionAuthorization } =
                ExternalActionExecutionAuthorizationRequestV1Schema.parse(homes.requestsFor(actionPath)[0]?.input);
            expect(executionAuthorization?.binding).toMatchObject({ accountId: captured.accountId, custodianAccountId: custodian.accountId });
            expect(envelope).toMatchObject({ v: 1, input: { teamCredentialModel: model, connectedServicesDefaultServiceIds: [] } });
            if (envelope.v !== 1) throw new Error('Expected a plain start');
            const choices = readRunConnectedServiceSelectionV1(envelope.input);
            expect(choices.ok && Object.values(choices.bindings?.bindingsByServiceId ?? {}).every(binding => binding.source === 'native'))
                .toBe(true);
        }
        expect(homes.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(1);
        expect(homes.requests.some(({ path }) => path.startsWith('/v4/connect/qualified/credential?'))).toBe(false);
    });

    it.each([...[EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1].flatMap(actionId => ([
        { recipient: 'no installation', mode: 'api-key' },
        { recipient: 'an unsigned Full installation', mode: 'api-key' },
        { recipient: 'an unsigned Restricted installation', mode: 'api-key' },
        { recipient: 'a signed installation', mode: 'api-key' },
        { recipient: 'an installation with another binding', mode: 'api-key' },
        { recipient: 'a signed installation', mode: 'setup-token' },
    ] as const).map(scenario => ({ actionId, ...scenario }))),
        ...[EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1].map(actionId => ({
            actionId, recipient: 'no installation', mode: 'native',
        } as const)),
        { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, recipient: 'a signed installation', mode: 'shared Pool' } as const,
        { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, recipient: 'a signed installation', mode: 'direct Team model' } as const,
        { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, recipient: 'a signed installation', mode: 'withdrawn direct Team model' } as const,
        { actionId: EXECUTION_RUN_START_ACTION_ID_V1, recipient: 'no installation', mode: 'native', defaultPrompt: true } as const,
    ].map(scenario => ({ defaultPrompt: false, ...scenario })))(
        'handles a Plain guest $actionId using $mode when the Home names $recipient (default guidance: $defaultPrompt)',
        async ({ actionId, recipient, mode, defaultPrompt }) => {
        if (!account) throw new Error('Expected the plain Account');
        const { replacePluginAccountAvailabilityProjection } = await loadPackagedPlugins();
        const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
        replacePluginAccountAvailabilityProjection({ scope: account.accountLifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const localId = mode === 'setup-token' ? 'claude-subscription' : 'anthropic';
        const model = mode === 'shared Pool'
            ? answerBorrowedCodexPool({ teamId: 'lending-team', resourceId: 'lent-sign-in' }, 'brokered', 'Main')
            : undefined;
        if (mode === 'api-key' || mode === 'setup-token') homes.answer(serverId, 'GET /v4/connect/qualified/credential', { body: {
            ref: { service: { pluginId: 'happier.agent.claude', localId }, accountId: 'guest-api-key' },
            authenticationModeId: mode, revisionSemantics: 'revisioned', credentialRevision: 'csr_guest-workflow-fixture-1234567', configurationRevision: null,
            metadata: { kind: 'token' }, content: await createUiConnectedAccountContent(account).seal('credential', 'plain', { v: 1, values: { token: 'synthetic-guest-api-key' } }),
        } });

        const workflow = actionId === WORKFLOW_RUN_START_ACTION_ID_V1;
        const machineId = 'machine-1';
        const installationId = 'guest-workflow-installation';
        const runId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
        const root = { ...binding, actionId, requestId: runId };
        const custodian = { accountId: 'other-account' };
        const lent = mode === 'direct Team model' || mode === 'withdrawn direct Team model'
            ? await answerDirectlyLentModel(null, runId, mode !== 'direct Team model', { modelId: 'workflow-model' }) : undefined;
        const installedEd = installationKeyPairFixture(getRandomBytes(32));
        const installation = installationRecipientAnswerFixture(installedEd, installationId);
        const homeId = binding.serverIdentityId;
        let installationRecipient: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>['installationRecipient'];
        if (recipient === 'an unsigned Full installation' || recipient === 'an unsigned Restricted installation') {
            installationRecipient = { ...installation, accessClass: recipient === 'an unsigned Full installation' ? 'full' : 'restricted' };
        }
        if (recipient === 'a signed installation' || recipient === 'an installation with another binding') {
            const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
            const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
            const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
            const recoverySecret = getRandomBytes(32);
            const pqSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
            const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
                homeId, accountId: custodian.accountId, recoverySecret, incumbentSigningSeed: recoverySecret, pqSigningSeed,
            });
            const installationBinding = await signMachineInstallationBindingV1({
                recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(pqSigningSeed), 'base64url'),
                payload: { v: 1, homeId, accountId: custodian.accountId, machineId,
                    installationId: recipient === 'a signed installation' ? installationId : 'another-installation',
                    installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey },
            });
            if (!installationBinding) throw new Error('Expected the signed installation fixture');
            installationRecipient = { ...installation, accessClass: 'restricted', installationBinding, custodianRecipient };
        }
        const codingPromptBehaviorV1 = { v: 1, visualSuggestions: false, decisionRequests: false };
        homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        const settings = await account.readRawSettingsSnapshot();
        const raw = { ...settings.raw };
        if (defaultPrompt) delete raw.codingPromptBehaviorV1;
        else raw.codingPromptBehaviorV1 = codingPromptBehaviorV1;
        homes.answer(serverId, 'GET /v2/account/settings', { body: { version: settings.version + 1, content: { t: 'plain', v: raw } } });
        const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
        retainAccountSettingsRawSnapshot(account.accountLifetime.scope, settings.version + 1, raw);
        expect((await account.readRawSettingsSnapshot()).raw.codingPromptBehaviorV1).toEqual(defaultPrompt ? undefined : codingPromptBehaviorV1);
        const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        const actionPath = `/v1/actions/${actionId}`;
        const runResult = { ok: true, result: { runId, callId: 'call', sidechainId: 'sidechain' } };
        homes.answer(serverId, actionPath, { body: defaultPrompt
            ? { v: 1, actionId, requestId: root.requestId, execution: runResult } : {} });
        homes.answer(serverId, mintPath, { select: body => {
            const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(JSON.stringify(envelope)).not.toContain('synthetic-guest-api-key');
            if (model) {
                const { expectedResourceRevision: _revision, ...reference } = model;
                expect(workflowRequesterConfirmation?.lentTeamModels).toEqual([reference]);
            }
            if (lent) expect(workflowRequesterConfirmation?.lentTeamModels).toEqual([lent.model]);
            return { body: { v: 1, token: 'home-plain-workflow-proof', installationRecipient, binding: { ...root, machineId, installationId,
                custodianAccountId: custodian.accountId, admittedMachineRole: 'use', accountEncryptionMode: 'plain',
                restrictedTarget: true, ...(workflow ? { restrictedWorkflowStart: true, workflowRequesterConfirmation } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
        } });
        const agentTarget = { kind: 'agent', identity: model || mode === 'native' || lent
            ? { pluginId: 'happier.agent.codex', localId: 'codex' }
            : { pluginId: 'happier.agent.claude', localId: 'claude' } };
        const connectedServices = mode === 'native' || lent ? undefined : model ? ownCodexPool('pool') : { v: 2, bindingsByServiceId: {
            [`happier.agent.claude/${localId}`]: { source: 'connected', selection: 'profile', profileId: 'guest-api-key' },
        } };
        const withPreset = workflow && recipient === 'a signed installation' && mode === 'api-key';
        const presetId = 'guest-plain-preset';
        const presetValue = 'fixture-plain-preset-value';
        const ruleName = 'Confirm the plain guest Session start';
        if (withPreset) {
            const { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, AutomationActionTriggerSchema } =
                await import('@happier-dev/protocol/automations/automationActionTriggerV1');
            const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
            const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
            const { SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
            const automationId = 'guest-plain-start-check';
            const triggerId = AutomationTriggerIdSchema.parse('before-session');
            const definition = AutomationActionTriggerSchema.parse({ kind: 'action', phase: 'before', mode: 'wait',
                onFailure: 'refuse', actionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1] });
            const fields = { actionIds: definition.actionIds, phase: definition.phase, mode: definition.mode, onFailure: definition.onFailure };
            const ownDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'action' }, definition });
            homes.answer(serverId, '/v3/automations/guest-plain-start-check?hostedWorkflowSite=1', { body: {
                id: automationId, name: ruleName, description: null, enabled: true, targetType: null, existingSessionId: null,
                templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], templateCiphertext: 'fixture',
                triggers: [{ id: triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'action',
                    ...fields, triggerDefinitionEnvelope: JSON.stringify(ownDefinitionEnvelope) }],
            } });
            homes.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: { v: 1, rows: [{
                automationId, triggerId, triggerRevision: 1, workflowId: 'guest-plain-start-workflow',
                workflowRevision: 1, ownerAccountId: account.accountId, ...fields, ownDefinitionEnvelope,
            }] } });
            const { sealProfileRecordContentV1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
            const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
            const ref = formatSharedSavedSecretRefV1('guest-preset-key');
            const writePolicy = admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null });
            const profile = ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true, promptStack: [], secretBindings: { RUN_TOKEN: ref },
                definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Guest Preset',
                    createdAt: 1, updatedAt: 2, envVarRequirements: [{ name: 'RUN_TOKEN', kind: 'secret', required: true }] } },
            });
            homes.answer(serverId, 'POST ' + PROFILE_RECORD_READ_ROUTE_V1, { body: {
                row: { status: 'present', revision: 4, content: sealProfileRecordContentV1({ mode: 'plain', material: null, writePolicy, record: profile }) },
                transferControl: { status: 'present', revision: 1, content: sealProfileTransferContentV1({ mode: 'plain', material: null, writePolicy,
                    record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0,
                        inventory: [{ kind: 'account_row', id: presetId, revision: 4 }] } }) },
            } });
            homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [{
                resourceId: 'guest-preset-key', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Fixture key', kind: 'apiKey', value: presetValue } },
                entry: { ref, source: 'shared_resource', relationship: 'owner', ownerAccountId: account.accountId,
                    name: 'Fixture key', kind: 'apiKey', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            }] } });
        }
        const input = workflow ? { runId, source: { kind: 'inline', definition: {
                version: 1, defaults: { agentTarget }, blocks: [{ kind: 'step', id: 'ask', document: { text: 'Answer' }, execution: {
                    connectedServices,
                    ...(withPreset ? { profileId: presetId } : {}),
                    ...(lent ? { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: lent.model.teamId,
                        resourceId: lent.model.resourceId, expectedResourceRevision: lent.model.expectedResourceRevision,
                        deliveryMode: 'direct', agentTargetKey: lent.model.agentTargetKey, modelId: lent.model.modelId } } } : {}),
                } }],
            } } } : actionId === REVIEW_START_ACTION_ID_V1
                ? { target: { kind: 'detached' }, instructions: 'Review', reviewers: [{
                    kind: 'engine', engineId: mode === 'native' ? 'codex' : 'claude', connectedServices,
                }] }
                : { machineId, intent: 'agent', instructions: 'Check the working tree', connectedServices,
                    backendTarget: { kind: 'builtInAgent', agentId: mode === 'native' ? 'codex' : 'claude' }, permissionMode: 'read_only',
                    retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' };
        const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: root,
            authority: 'present_user', input,
            machineCustody: { accountMode: 'plain', installationId, custodian, accessClass: 'restricted', sessionStart: 'scoped' },
        });
        const dispatched = homes.requestsFor(actionPath);
        if (mode === 'setup-token') {
            expect(result).toMatchObject({ ok: false, errorCode: 'connected_account_own_machine_required', effectAttempted: false,
                error: expect.stringMatching(/API key.*another Agent.*your own computer/) });
            expect(dispatched).toHaveLength(0);
            return;
        }
        if (mode === 'withdrawn direct Team model') {
            expect(result).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed' });
            expect(dispatched).toHaveLength(0);
            return;
        }
        if (mode === 'native') {
            // A saved prompt choice alone never keeps work from starting on a computer without a recipient key.
            expect(dispatched).toHaveLength(1);
            if (defaultPrompt) expect(result).toEqual(runResult);
            return;
        }
        if (recipient === 'no installation' || recipient === 'an installation with another binding') {
            expect(result).toMatchObject({ ok: false,
                ...(recipient === 'no installation' ? { errorCode: 'recipient_key_unavailable', effectAttempted: false }
                    : { errorCode: 'admission_unavailable' }) });
            expect(dispatched).toHaveLength(0);
            return;
        }
        expect(dispatched, JSON.stringify(result)).toHaveLength(1);
        expect(JSON.stringify(dispatched[0]?.input)).not.toContain('synthetic-guest-api-key');
        const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(dispatched[0]?.input);
        if (!executionAuthorization) throw new Error('Expected the delivered start authorization');
        const opened = await openManagedControllerActionCodecV1({ authorization: executionAuthorization, includeInvocation: true,
            installationXWing: installationXWingFixture(installedEd.secretKey), machineId, installationId, serverIdentityId: homeId });
        expect(opened?.runSignIns?.codingPromptBehaviorV1).toMatchObject(codingPromptBehaviorV1);
        if (lent) {
            expect(opened?.runSignIns?.teamModels).toEqual([{ selection: lent.model, payload: lent.payload }]);
            expect(JSON.stringify([dispatched, homes.requestsFor(mintPath)])).not.toContain('fixture-lent-model-key');
            return;
        }
        if (model) {
            expect(opened?.runSignIns?.pools).toMatchObject([{
                groupId: 'pool', poolName: 'Main', models: [{ agentTargetKey: model.agentTargetKey, selection: model }],
            }]);
            expect(homes.requests.filter(request => request.path.startsWith('/v4/connect/qualified/group'))).toHaveLength(1);
            return;
        }
        const accounts = opened?.runSignIns?.accounts;
        expect(accounts?.map(({ account }) => account.accountId)).toEqual(['guest-api-key']);
        expect(JSON.stringify(accounts)).toContain('synthetic-guest-api-key');
        if (withPreset) {
            expect(opened?.backgroundStartMode).toBe('plain');
            expect(opened?.runSignIns?.startEnvironments).toMatchObject([{ selection: { profileId: presetId },
                launchProfile: { id: presetId }, values: { RUN_TOKEN: presetValue } }]);
            expect(opened?.runSignIns?.sessionStartRules).toMatchObject([{ name: ruleName }]);
            expect(JSON.stringify(dispatched[0]?.input)).not.toContain(presetValue);
            expect(JSON.stringify(dispatched[0]?.input)).not.toContain(ruleName);
        }
    });

    // The own connected account case must observe the cold bundled declaration before the helper case loads it.
    it.each(['approval, Restricted access', 'approval, Full access', 'caller', 'named guest Agent', 'caller with an opened Project', 'composer', 'composer, Full access', 'caller, Full access without a custodian signature', 'unfinished Account upgrade', 'Account retirement', 'caller cancellation', 'a Discussion', 'a Discussion with a Team account', 'a Discussion with the key of another one', 'a Discussion from before its id was sealed', 'Team pick', 'Team pick whose source needs a new sign-in', 'refused Team pick', 'lost Team pick reply', 'Team model', 'Team model, unfinished Account upgrade', 'Team model whose key can\'t be opened', 'brokered Team model', 'own connected account', 'own connected account, Restricted access', 'Broker sign-in on a rented computer', 'own-computer-only Broker sign-in on a rented computer', 'changed Role, Restricted access', 'borrowed Pool Session', 'borrowed default Pool Session', 'borrowed Pool Session, own Restricted computer', 'borrowed default Pool Session, own Restricted computer', 'Direct-only Pool Session', 'personal Pool Session', 'unchanged Role, Restricted access', 'own connected account that needs a new sign-in', 'refused sign-in for the Machine', 'moved Session', 'Full managed move', 'Full managed move with a lost reply', 'another Session than the moved one', 'foreground Cloud Computer Setup', 'foreground Cloud Computer Setup with a changed secret', 'sign-out before lost Start reply', 'lost Start reply for a different window’s birth', 'confirmed-miss resend for a different window’s birth', 'first start with a helper account', 'first start without a helper account', 'first start forbidding an alternate helper', 'first start with Ask First for helpers', 'start with no directory', 'requester leveled Agent setting fixed by Team', 'requester leveled Agent setting chosen in Preset', 'requester leveled Agent setting with cold Me', 'requester leveled Agent setting in a single-Agent multi-provider Pool with a Team lock', 'requester leveled Agent setting in a single-Agent multi-provider Pool with a Preset', 'requester leveled Agent setting in a mixed-Agent multi-provider Pool'] as const)('publishes the accepted Restricted E2EE birth with only invocation and Session material at the installed host (%s)', async caller => {
        const reviewer = caller.startsWith('a Discussion') ? { discussionId: 'their-discussion', participantSlotId: 'reviewer-slot' } : undefined;
        const refusedReviewer = caller === 'a Discussion with the key of another one' || caller === 'a Discussion from before its id was sealed';
        const guestAgent = caller === 'named guest Agent' ? AcpCatalogDefinitionV1Schema.parse({
            id: 'mine', name: 'mine', title: 'Guest ACP Agent', launch: { kind: 'command', command: '/guest/mine' },
            env: {}, createdAt: 1, updatedAt: 2,
        }) : undefined;
        const helperLoan = caller === 'first start with a helper account';
        const helperForbidden = caller === 'first start forbidding an alternate helper';
        const helperAskFirst = caller === 'first start with Ask First for helpers';
        const helperStart = helperLoan || helperForbidden || helperAskFirst || caller === 'first start without a helper account';
        const offerHelperLoan = helperLoan || helperAskFirst;
        const missingDirectory = caller === 'start with no directory';
        const leveledAgentSetting = caller.startsWith('requester leveled Agent setting');
        const multiProviderPoolStart = caller.includes('multi-provider Pool');
        const mixedAgentPool = caller.includes('mixed-Agent multi-provider Pool');
        const fixedAgentSetting = caller === 'requester leveled Agent setting fixed by Team' || caller.includes('Pool with a Team lock') || mixedAgentPool;
        const presetAgentSetting = caller === 'requester leveled Agent setting chosen in Preset' || caller.includes('Pool with a Preset') || mixedAgentPool;
        const reasoningSummariesField = 'codexReasoningSummaries';
        const qualifiedSetting = 'happier.agent.codex/settings/account/agent-settings/fields/codexReasoningSummaries';
        const privateSetting = 'happier.agent.codex/settings/account/agent-settings/fields/unrelatedPrivateChoice';
        const unrelatedPrivateChoice = 'PRIVATE-UNRELATED-REQUESTER-CHOICE';
        const helperLabel = 'Guest Codex Work';
        const helperRef = { service: ownCodex.service, accountId: 'own-account' };
        const { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES: agents } = await import('@happier-dev/agents/agent-ids');
        const changedSecret = caller === 'foreground Cloud Computer Setup with a changed secret';
        const foreground = caller === 'foreground Cloud Computer Setup' || changedSecret;
        const unfinishedUpgrade = caller === 'unfinished Account upgrade' || caller === 'Team model, unfinished Account upgrade';
        const unopenedModel = caller === 'Team model whose key can\'t be opened';
        const withoutCustodianSignature = caller === 'caller, Full access without a custodian signature';
        const approved = caller === 'approval, Restricted access' || caller === 'approval, Full access';
        const automaticUsageLimitWait = caller === 'composer' || caller === 'composer, Full access';
        const fullAccess = caller === 'composer, Full access' || caller === 'approval, Full access' || withoutCustodianSignature;
        const composer = caller === 'composer' || caller === 'composer, Full access' || approved;
        const directOnlyPool = caller === 'Direct-only Pool Session';
        const borrowedPool = caller.startsWith('borrowed ') || directOnlyPool;
        let borrowedPoolInput: unknown;
        const defaultPool = caller.startsWith('borrowed default ');
        const ownPoolComputer = caller.endsWith('own Restricted computer');
        const personalPool = caller === 'personal Pool Session';
        const teamModel = caller === 'Team model' || caller === 'Team model, unfinished Account upgrade' || unopenedModel || directOnlyPool ? 'direct' as const : caller === 'brokered Team model' || borrowedPool ? 'brokered' as const : null;
        const teamSourceNeedsSignIn = caller === 'Team pick whose source needs a new sign-in';
        const reviewerTeam = caller === 'a Discussion with a Team account';
        const teamPick = caller === 'Team pick' || reviewerTeam || teamSourceNeedsSignIn || caller === 'refused Team pick' || caller === 'lost Team pick reply' || teamModel !== null;
        const refusedSignIn = caller === 'refused sign-in for the Machine';
        const movedPoolChoice = caller === 'moved Session' ? { v: 1, agent: agents.codex, decisions: {
            [reasoningSummariesField]: { value: 'disabled', decision: {
                status: 'available', value: 'disabled', source: 'team', lock: { organization: 'Lending Team' }, groupConflict: false,
            } },
        } } as const : undefined;
        const otherMoved = caller === 'another Session than the moved one';
        const lostMoveReply = caller === 'Full managed move with a lost reply';
        const fullMove = caller === 'Full managed move' || lostMoveReply;
        const moves = caller === 'moved Session' || fullMove || otherMoved;
        const ownRefused = caller === 'own connected account that needs a new sign-in';
        // A Crew the person's own app opened; its members are shown from the Session's private facts.
        const { snapshotSessionRolesAtSpawnV1 } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const crewStart = fullAccess && composer && !approved ? snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' },
            rows: [{ rowId: 'builder', label: 'Builder', as: 'session', job: 'Fix blockers' }] } }) : undefined;
        const startRole = caller === 'changed Role, Restricted access' ? 'reviewer' : caller === 'unchanged Role, Restricted access' ? 'planner' : undefined;
        const rentalOwnOnly = caller === 'own-computer-only Broker sign-in on a rented computer';
        const brokerRental = caller === 'Broker sign-in on a rented computer' || rentalOwnOnly;
        const ownAccount = brokerRental || caller === 'own connected account' || caller === 'own connected account, Restricted access' || startRole !== undefined || ownRefused || personalPool;
        const { composeConnectedServiceTeamCredentialBindingIntents } = await import('@/components/sessions/new/modules/connectedServicesNewSessionBindings');
        const { deriveAccountXWingSeedV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialOtherV1 } = await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
        const { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } = await import('@happier-dev/protocol/crypto/accountPqEnrollment');
        const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
        const { openMachineInstallationDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1');
        const { openEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { computeSessionKeyDigestV1, openSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const requesterSecret = new Uint8Array(32).fill(71);
        const captured = await captureEncryptedActionHome(requesterSecret, unfinishedUpgrade ? null : 1);
        if (guestAgent) {
            homes.answer(serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1,
                content: sealAcpCatalogContentV1({
                    mode: 'e2ee', record: { v: 1, definitions: [guestAgent] },
                    material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(requesterSecret) },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                }),
            } });
        }
        const custodianSecret = foreground || ownPoolComputer ? requesterSecret : new Uint8Array(32).fill(72);
        const custodianEd = nacl.sign.keyPair.fromSeed(custodianSecret);
        const installedEd = installationKeyPairFixture(new Uint8Array(32).fill(73));
        const installedXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(74));
        const custodianXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(75));
        const installedKem = await loadXWingDraft11();
        const signingSeed = deriveAccountSigningSeedV2(custodianSecret);
        const accountMlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const installationId = 'restricted-installation';
        const homeId = binding.serverIdentityId;
        const managedCreation = { homeId, managedId: brokerRental ? 'ac65d270-0da8-4734-a083-42598d4bdf73' : 'managed-cloud' };
        const { deriveManagedRestrictedMachineIdV1 } = await import('@happier-dev/protocol/machines/enrollmentV1');
        const custodianAccountId = foreground || ownPoolComputer ? captured.accountId : 'custodian';
        const machineId = brokerRental
            ? deriveManagedRestrictedMachineIdV1({ ...managedCreation, accountId: custodianAccountId, installationId }) : 'machine-1';
        const recipient = { homeId, accountId: custodianAccountId, machineId, installationId };
        const setupSecret = { ref: 'happier:shared-secret:v1:own-tool-key', revision: changedSecret ? 1 : 2 };
        // Typed in New Session and saved before the start names it; this computer can't read the person's library.
        const typedInstructionsId = 'typed-instructions';
        const creationSetup = { preset: { id: 'authored-cloud-preset', revision: 8, setupRevision: 7 },
            setup: { scripts: [{ body: 'test -n "$SETUP_LOGIN"' }], secretRefs: { v: 1 as const, bindings: { SETUP_LOGIN: setupSecret } } } };
        const foregroundCreationSetup = { ...managedCreation, creationSetup };
        const installationMlDsa65PublicKey = encodeBase64(installedEd.publicKey, 'base64url');
        const installationXWingPublicKey = encodeBase64(installedXWing.publicKey, 'base64url');
        const sentSecrets = { machineId, installationId, installationXWingPublicKey, resourceIds: ['own-tool-key'] };
        const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: custodianSecret,
            accountMlDsa65Pk, randomBytes: getRandomBytes, payload: { v: 1, ...recipient,
                installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk: installationXWingPublicKey } });
        if (!installationBinding) throw new Error('Expected the direct installation binding');
        const current = { v: 1 as const, homeId, accountId: recipient.accountId,
            ed25519Pk: encodeBase64(custodianEd.publicKey, 'base64url'), mlDsa65Pk: accountMlDsa65Pk,
            xWingDraft11Pk: encodeBase64(custodianXWing.publicKey, 'base64url'), predecessorInstallations: [] };
        const custodianRecipient = { recipientEd25519Pk: current.ed25519Pk, signedXWingRecipient: { binding: current,
            incumbentSignature: encodeBase64(nacl.sign.detached(createAccountPqEnrollmentSigningInput(current), custodianEd.secretKey), 'base64url'),
            possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(current), signingSeed, getRandomBytes), 'base64url'),
        } };
        const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: recipient.accountId }), accessClass: fullAccess || fullMove ? 'full' as const : 'restricted' as const,
            installationId, installationMlDsa65PublicKey: encodeBase64(installedEd.publicKey, 'base64url'), access: { custodian: { accountId: recipient.accountId, displayName: 'Custodian' },
                role: fullMove ? 'manage' : 'use', resourceMode: foreground || ownPoolComputer || brokerRental ? 'e2ee' : 'plain', accessState: 'ready', sessionStart: 'scoped' as const },
            ...(foreground || brokerRental ? { managedMachineRef: managedCreation } : {}),
            ...(helperStart ? { operationProtocolCapabilities: { sessionHelperAccountLoans: { protocolVersions: [1] } } } : {}) };
        // The composer's start would use one of this person's tool servers; that Machine can't read their list.
        const pickedSkillId = 'picked-skill';
        const pickedSkillFiles = [{ path: 'SKILL.md', contentKind: 'utf8',
            contentBase64: encodeBase64(new TextEncoder().encode('---\nname: guest-check\ndescription: Check the release\n---\nThe exact picked Skill')) }];
        const toolServer = { id: 'tools', name: 'team-tools' };
        const toolServerEntry = { ...toolServer, transport: 'stdio' as const, stdio: { command: 'private-command', args: [] }, env: {}, createdAt: 1, updatedAt: 1 };
        if (composer) homes.answer(serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1,
            content: sealMcpServerCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode: 'e2ee',
                material: { type: 'legacy', secret: requesterSecret, contentRoot: deriveAccountContentRootV2(requesterSecret) },
                catalog: { v: 1, servers: [toolServerEntry],
                    bindings: approved ? [] : [{ id: 'everywhere', serverId: toolServer.id, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] } }) } });
        const root = { ...binding, target: { kind: 'machine' as const, machineId }, actionId: 'session.spawn_new' as const, requestId: lostMoveReply ? 'restricted-move-receipt-lost' : 'restricted-encrypted-birth' };
        const beforeRules = RestrictedSpawnBeforeActionSelectionV1Schema.parse(moves || approved ? [] : [
            { automationId: 'automation-1', triggerId: 'trigger-1', triggerRevision: 3 },
        ]);
        const actionPath = `/v1/actions/${root.actionId}`;
        const operationId = 'installed-move-start';
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const { envelope, restrictedSpawnBeforeActionSelection, movesSessionId, startsWithoutSignIn } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(movesSessionId).toBe(moves ? sessionId : undefined);
            if (approved && !fullAccess) expect(startsWithoutSignIn).toBe(true);
            expect(envelope.v).toBe(2);
            // The Home refuses this start when the requester's evaluated Before rules are absent.
            if (!restrictedSpawnBeforeActionSelection) return { status: 403, body: { error: 'credential_scope_denied' } };
            const projectSessionDefaultsAdmission = projectExternalActionProjectSessionDefaultsEnvelopeAdmissionV1({ actionId: root.actionId, envelope });
            return { body: { v: 1, token: 'home-restricted-birth', binding: { ...root, machineId, installationId,
                custodianAccountId: recipient.accountId, accountEncryptionMode: 'e2ee', restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection,
                ...(projectSessionDefaultsAdmission ? { projectSessionDefaultsAdmission } : {}),
                ...(foreground || ownPoolComputer || brokerRental ? { restrictedTarget: true as const } : {}),
                ...(teamPick && !reviewer || refusedSignIn || fullAccess || caller === 'own connected account' ? { sealsRequesterSignIn: true as const } : {}),
                ...(moves ? { movesSession: { sessionId: otherMoved ? 'another-session' : sessionId, fromMachineId: 'machine-own', fromInstallationId: 'installation-own', atSeq: 7 } } : {}),
                machineRuntimeDemand: 'required', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
                installationRecipient: { installationId, installationMlDsa65PublicKey, installationXWingPublicKey,
                    ...(withoutCustodianSignature ? { accessClass: 'full' } : { installationBinding, custodianRecipient,
                        ...(foreground || ownPoolComputer || brokerRental ? { accessClass: 'restricted' } : {}) }),
                    ...(fullMove ? { accessClass: 'full' } : {}) } } };
        } });
        const signedOutBeforeReply = caller === 'sign-out before lost Start reply';
        const birthInAnotherWindow = caller === 'lost Start reply for a different window’s birth';
        const resendAfterMiss = caller === 'confirmed-miss resend for a different window’s birth';
        const recoveringStart = signedOutBeforeReply || birthInAnotherWindow || resendAfterMiss;
        const { deriveScopedStartSessionIdV1 } = await import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1');
        const sessionId = recoveringStart || helperStart || brokerRental ? deriveScopedStartSessionIdV1({ homeId, accountId: root.accountId, machineId,
            requestId: root.requestId }) : 'accepted-encrypted-birth';
        if (lostMoveReply) {
            const requestIdentity = { actionId: root.actionId, requestId: root.requestId };
            const running = {
                version: 1, title: 'Create session', cancellation: 'unsupported', state: 'running',
                operationId, revision: 1, ...requestIdentity, scope: { accountId: captured.accountId, machineId },
                createdAt: 100, startedAt: 101, domainRef: { kind: 'spawnAttempt', id: root.requestId },
            };
            await answerExternalActionAccountForHome(homes, serverId, {
                actionId: ACTION_OPERATION_LIST_ACTION_ID_V1, machineId, tokenEpoch: 0, requesterInvocation: 'none',
                execute: input => {
                    expect(input).toMatchObject({ machineId, requestIdentity });
                    return { items: [running], nextCursor: null };
                },
            });
            await answerExternalActionAccountForHome(homes, serverId, {
                actionId: ACTION_OPERATION_GET_ACTION_ID_V1, machineId, tokenEpoch: 0, requesterInvocation: 'none',
                execute: input => {
                    expect(input).toMatchObject({ machineId, operationId, waitForTerminal: true, sinceRevision: 1 });
                    return { kind: 'found', operation: { ...running, revision: 2,
                        domainRef: { ...running.domainRef, destinationSessionId: sessionId } } };
                },
            });
        }
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? row : null).json(),
        }) });
        let rolesInBox: unknown;
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        const project = caller === 'caller with an opened Project' ? await answerOwnProject(machineId, '/tmp', { PROJECT_TOKEN: 'own-project-value' }, requesterSecret) : undefined;
        const projectContext = project ? { projectRef: {
            serverId: homeId, projectKey: project.rows.workspaceRefs[0]!.projectKey,
        } } : undefined;
        if (project) project.rows.setups[0]!.value = { executionSettings: await answerProjectServicePlacement(requesterSecret, 'saved') };
        const ownGitName = { name: 'Guest Person', email: 'guest@example.test' };
        const movedKey = new Uint8Array(32).fill(77);
        const discussionKey = new Uint8Array(32).fill(78);
        if (reviewer) {
            const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
            const { DiscussionMessageV1Schema, DiscussionSummaryV1Schema } = await import('@happier-dev/protocol/discussions/models');
            const { createDiscussionStoredContentCodec } = await import('./discussions/discussionActions');
            const dataEncryptionKey = encodeBase64(await sealOwnResourceDataKeyEnvelopeV1({ purpose: 'discussion',
                contentRoot: deriveAccountContentRootV2(requesterSecret), dataKey: discussionKey, randomBytes: getRandomBytes }), 'base64');
            const codec = createDiscussionStoredContentCodec({ mode: 'e2ee', dataKey: discussionKey, dataEncryptionKey });
            const { discussionId: _discussionId, content: _content, mentionedAccountIds: _mentions, ...latestMessage } = DiscussionMessageV1Schema.parse({
                id: 'question', discussionId: reviewer.discussionId, localId: 'question', seq: 1, authorAccountId: captured.accountId,
                accountActor: { v: 1, accountId: captured.accountId, profile: null }, producerV1: null,
                content: await codec.seal({ v: 1, parts: [{ t: 'text', text: 'Please review.' }] }), mentionedAccountIds: [], createdAt: 1 });
            homes.answer(serverId, `/v1/discussions/${reviewer.discussionId}`, { body: { discussion: DiscussionSummaryV1Schema.parse({
                id: reviewer.discussionId, ownerAccountId: captured.accountId, encryptionMode: 'e2ee', anchor: null, access: 'owner', keyReadiness: true,
                dataEncryptionKey, creationLocalId: 'create',
                titleContent: await codec.seal({ v: 1, title: 'Review', ...(caller === 'a Discussion from before its id was sealed' ? {}
                    : { discussionId: refusedReviewer ? 'another-discussion' : reviewer.discussionId }) }),
                latestMessage, messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [captured.accountId], archivedAt: null,
                capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            }) } });
        }
        let reviewedFirstInput: unknown;
        let foregroundPayload: { serialized: string; setup: unknown; prompts: unknown; input: unknown } | undefined;
        let sessionDataKey: Uint8Array | undefined;
        let receivedHelperAdmission: import('@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1').RestrictedSessionStartValuesV1['sessionHelperAdmissionV1'];
        let receivedLeveledDefaults: unknown;
        let recordedAgentAccountSettings: unknown;
        let leveledWireBody: string | undefined;
        let receivedHelperDefaults: unknown;
        let receivedHelperRefs: unknown;
        let noticeAtGrant: ReturnType<typeof readPresentationNotice> = null;
        let modelDispositions: ReturnType<typeof resolveSessionModelSelectionDisposition>[] = [];
        let recordedGuestAgent: unknown;
        let recordedProjectContext: unknown;
        let recordedInstallation: unknown;
        // What the started Session's own key opens; the installation's key alone is not enough.
        const sessionCipher = () => {
            const key = sessionDataKey;
            if (!key) throw new Error('Expected the started Session key');
            return { seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
                open: async (sealed: string) => await openSessionDataKeyBundleV0(decodeBase64(sealed), key) };
        };
        let dropMoveReceipt: (() => void) | undefined;
        const bodyAfter = lostMoveReply ? new Promise<void>((_resolve, reject) => {
            dropMoveReceipt = () => reject(new TypeError('Failed to read the move receipt'));
        }) : undefined;
        const { BrokerJobV1Schema, HOME_BROKER_JOBS_PATH_V1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
        const { BrokerRentalSessionSignInRequestV1Schema, createBrokerRentalSessionSignInSignatureInputV1,
            sealBrokerRentalSessionSignInV1 } = await import('@happier-dev/protocol/broker/brokerRentalReceiptV1');
        let brokerAccess = { v: 1 as const, values: { accessToken: 'rented-access' } };
        let brokerWithdrawn = false;
        let brokerUnavailable = false;
        const rentalOpens: string[] = [];
        const rentalStart: { view?: NonNullable<Parameters<typeof import('@/sync/ops/connectedAccounts/renewLentConnectedAccounts').renewLentConnectedAccountsInContext>[1]['start']> } = {};
        let rentalSubject: { v: 1; kind: 'session'; sessionId: string; machineId: string; installationId: string;
            credential: { kind: 'connectedService'; service: typeof ownCodex.service; accountId: string } } | undefined;
        homes.answer(serverId, actionPath, { select: async body => {
            const { envelope, executionAuthorization: authorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!authorization || envelope.v !== 2) throw new Error('Expected the exact encrypted invocation');
            expect(authorization.binding).toMatchObject({ restrictedSpawnBeforeActionSelection: beforeRules });
            const forInstallation = { authorization, machineId, installationId, serverIdentityId: homeId,
                installationXWing: { recipient: installedXWing, kem: installedKem } };
            expect(openExternalActionRequesterAccountContextV1({ ...forInstallation, purpose: { kind: 'external_action' } })).toBeNull();
            const opened = openManagedControllerActionCodecV1({ ...forInstallation, includeInvocation: true });
            if (!opened?.restrictedSessionBirth) throw new Error('Expected the requester-prepared birth');
            if (brokerRental) {
                expect(JSON.stringify(opened)).not.toContain('sealedCredential');
                expect(JSON.stringify(opened)).not.toContain('rented-access');
            }
            if (leveledAgentSetting) {
                leveledWireBody = JSON.stringify(body);
                receivedLeveledDefaults = opened.invocation?.sessionCreationDefaults;
            }
            if (approved && fullAccess) expect(opened.invocation?.presentUserConfirmation).toMatchObject({
                actionId: root.actionId, requestId: root.requestId, target: { kind: 'machine', machineId }, inputDigest: expect.any(String),
            });
            if (approved && !fullAccess) expect(opened.invocation?.presentUserConfirmation).toBeUndefined();
            if (helperStart) {
                receivedHelperAdmission = opened.startValues?.sessionHelperAdmissionV1;
                receivedHelperDefaults = opened.startValues?.defaultsByAgentTargetKey;
            }
            if (project) expect(opened.startValues?.project).toBe(true);
            if (caller === 'composer' || caller === 'composer, Full access') {
                expect.soft(JSON.stringify(body)).not.toContain('Choose a short title');
                expect.soft(opened.startValues?.codingPromptBehaviorV1).toMatchObject({
                    planStepsGuidance: false, responseOptions: 'disabled', sessionTitleInstructions: 'Choose a short title',
                });
                expect(opened.startValues?.automaticUsageLimitWait).toBe(true);
            } else if (caller === 'approval, Full access') {
                expect(opened.startValues?.automaticUsageLimitWait).toBe(false);
            } else {
                expect(opened.startValues?.automaticUsageLimitWait ?? false).toBe(false);
            }
            expect(JSON.stringify(opened)).not.toContain('Private quota resume instruction');
            sessionDataKey = decodeBase64(opened.restrictedSessionBirth.sessionDataKey);
            if (moves) {
                // The Session keeps its id and its key, and the computer learns how to write the Agent's recap.
                expect(opened.restrictedSessionBirth.sessionId).toBe(sessionId);
                expect(sessionDataKey).toEqual(movedKey);
                expect(opened.startValues?.recap).toEqual({ maxSeedChars: 9000 });
                if (movedPoolChoice) {
                    receivedLeveledDefaults = opened.invocation?.sessionCreationDefaults;
                    leveledWireBody = JSON.stringify(body);
                }
            }
            expect(opened.startValues?.gitIdentity).toEqual(ownAccount ? ownGitName : undefined);
            // That computer gets the key of the Discussion the Session answers in. The Home sees neither.
            expect(opened.startValues?.discussion).toEqual(reviewer ? { discussionId: reviewer.discussionId, dataKey: encodeBase64(discussionKey, 'base64') } : undefined);
            expect(JSON.stringify(body)).not.toContain(encodeBase64(discussionKey, 'base64'));
            // Their Agent there follows their own Off and Ask choices from its first turn. Unread ones don't stop the start.
            if (ownAccount) expect(opened.invocation).toMatchObject({ requesterPolicy: { actionChoices: { settingsVersion: 7, settings: { actions: {
                'session.archive': { disabledSurfaces: ['agent'] }, 'session.message.send': { approvalRequiredSurfaces: ['agent'] } } } } } });
            // With Full access the server starts there. Otherwise names only: the Session says that they weren't started there.
            // A list this device couldn't read is named as unread.
            if (multiProviderPoolStart) expect(opened.startValues?.mcp).toBeUndefined();
            else expect(opened.startValues?.mcp).toEqual(composer
                ? { servers: [fullAccess ? { ...toolServer, entry: toolServerEntry } : toolServer] }
                : { servers: [], unreadable: true });
            // Full access on both sides brings the sign-in made for that Machine in the same box; any other start says nothing of it.
            expect(opened.restrictedSessionBirth.credentials).toEqual(teamPick && !reviewer || fullAccess || caller === 'own connected account'
                ? { token: createOtherComputerSignInTokenForTests(binding.accountId, machineId), accountXWingPublicKey: expect.any(String) } : undefined);
            expect(JSON.stringify(opened)).not.toContain(captured!.credentials.token);
            rolesInBox = opened.startValues?.roles;
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(opened.restrictedSessionBirth.dataEncryptionKey),
                contentRoot: deriveAccountContentRootV2(requesterSecret), purpose: 'session' })).toEqual(sessionDataKey);
            // The other person's Machine can't add to these later, and the person's app finds the Session by them.
            const owner = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: opened.restrictedSessionBirth.ownerMetadata,
                material: { type: 'legacy', secret: requesterSecret,
                    ...(unfinishedUpgrade ? {} : { contentRoot: deriveAccountContentRootV2(requesterSecret) }) } });
            if (brokerRental && owner.ok) {
                const { ownerMetadata: ownerMetadataEnvelope, dataEncryptionKey } = opened.restrictedSessionBirth;
                rentalStart.view = { kind: 'owner', ownerMetadata: owner.ownerMetadata, ownerMetadataEnvelope };
                homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session: {
                    ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: false }),
                    encryptionMode: 'e2ee', metadata: 'sealed', agentState: null, metadataLayoutVersion: 1,
                    ownerMetadata: ownerMetadataEnvelope, dataEncryptionKey, computerMachineBinding: { homeId, machineId },
                } } });
            }
            if (owner.ok && teamModel && !unopenedModel) {
                const sharedMetadata = projectSessionSharedMetadataV1({ metadata: {}, agentState: { controlledByUser: false } });
                const ownerMetadataView = projectAdmittedSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
                modelDispositions = [null, { pid: 3, processStartTimeMs: 200 }, { pid: 4, processStartTimeMs: 400 }].map(currentRunnerProcessIdentity => resolveSessionModelSelectionDisposition({
                    metadata: readSessionOwnerMetadataView({ metadataLayoutVersion: 1, ownerMetadataView }),
                    agentId: 'codex', agentTargetKey: modelRef.agentTargetKey,
                    sessionActive: true, currentRunnerProcessIdentity,
                }));
            }
            if (guestAgent) {
                recordedGuestAgent = owner.ok ? owner.ownerMetadata.runtime?.acpConfiguredBackendV1 : undefined;
                expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: opened.restrictedSessionBirth.ownerMetadata,
                    material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(custodianSecret) } })).toMatchObject({ ok: false });
                expect(JSON.stringify(body)).not.toContain(guestAgent.title);
            }
            recordedInstallation = owner.ok ? owner.ownerMetadata.scopedInstallation : undefined;
            if (leveledAgentSetting && owner.ok) recordedAgentAccountSettings = readAgentAccountStartSettingsV1(owner.ownerMetadata.work, {
                pluginId: 'happier.agent.codex', localId: 'codex',
            });
            expect(owner).toMatchObject({ ok: true, ownerMetadata: { sessionId: opened.restrictedSessionBirth.sessionId,
                    sessionKeyDigest: computeSessionKeyDigestV1(opened.restrictedSessionBirth.sessionId, sessionDataKey),
                    workspace: { machineId, path: '/tmp' },
                    runtime: { sessionConfigOptionOverridesV1: { overrides: { not_an_option_of_this_agent: { value: true } } } },
                    ...(composer ? { work: { memoryEnabled: fullAccess, ...(crewStart ? { sessionRolesV1: crewStart } : {}) } } : {}),
                    // The accounts this start lends, as single accounts, so the person's own devices can lend them again.
                    ...(ownAccount ? { connectedServices: { connectedServices: ownCodex.selection } } : {}),
                    // So does each Saved Secret it sends, and the computer it sent them to.
                    ...(moves ? { sentSecrets } : {}) } });
            recordedProjectContext = owner.ok ? owner.ownerMetadata.work?.sessionStartProjectContextV1 : undefined;
            const openedRequest = openExternalActionRequestV2({ envelope, binding: root, material: opened.material,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            if (foreground) foregroundPayload = { serialized: JSON.stringify(body), setup: opened.startValues?.creationSetup,
                prompts: opened.startValues?.prompts, input: openedRequest?.input };
            expect(openedRequest)
                // The person publishes on the Machine's accepted receipt, so every scoped start asks for it.
                .toMatchObject({ input: { creationKey: root.requestId, observeSessionCommit: true } });
            if (borrowedPool) borrowedPoolInput = openedRequest?.input;
            if (approved || caller === 'composer, Full access') {
                reviewedFirstInput = { request: openedRequest, invocation: opened.invocation,
                    creationTag: envelope.sessionSpawnFirstInputCreationTag };
            }
            if (recoveringStart && (!resendAfterMiss || homes.requestsFor(actionPath).length === 1)) return { status: 502 };
            return { bodyAfter, body: prepareExternalActionResponseV2({ request: envelope, binding: root, executedMachineId: machineId,
                material: opened.material, randomBytes: getRandomBytes, execution: { ok: true,
                    result: { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId,
                        ...(fullMove ? { operation: { serverId: homeId, machineId, operationId } } : {}) } } }).response };
        } });
        const accessPath = `/v1/access-keys/${sessionId}/${machineId}`;
        homes.answer(serverId, `POST ${accessPath}`, { select: async body => {
            const { machineEnvelope } = body as { machineEnvelope: string };
            await expect(openMachineInstallationDataKeyEnvelopeV1({ envelope: decodeBase64(machineEnvelope), recipient,
                installationXWing: installedXWing, scope: { purpose: 'session', sessionId } })).resolves.toEqual(sessionDataKey);
            return { body: { success: true } };
        } });
        const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
        // A Team account shared with this person directly, picked in New Session through the app's own pick owner.
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const disclosedMember = { service, accountId: 'team-account' };
        const selection = { source: 'team_resource' as const, resourceId: 'team-resource', deliveryMode: 'direct' as const, disclosedMember };
        const connectedServices = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': selection } };
        const teamCredentialBindings = composeConnectedServiceTeamCredentialBindingIntents({ consumer: agent,
            declarations: [{ purpose: 'model-inference', service }], bindings: connectedServices, resources: [{
                id: 'team-resource', teamId: 'team', displayName: { content: { t: 'plain', v: 'Team' }, recipientEnvelope: null, legacyPlaintext: true },
                sourceOwnerDisplayName: null, resourceRevision: 5, readiness: { kind: 'available' }, accessLevel: 'use_direct',
                connectedServiceSelections: [selection] } as never] });
        const modelRef = { teamId: 'team', resourceId: 'team-resource', expectedResourceRevision: 5, deliveryMode: teamModel ?? 'direct',
            agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' };
        if (borrowedPool) {
            const { RPC_ERROR_CODES } = await import('@happier-dev/protocol/rpc');
            const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
                configureConnectedServerSocketBoundary(socket);
                vi.spyOn(socket, 'timeout').mockReturnValue(socket);
                vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => event === SOCKET_RPC_EVENTS.CALL
                    ? { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }
                    : { ok: true });
            }, { serverUrl: captured.endpointUrl, token: captured.credentials.token });
            onTestFinished(() => socketBoundary.dispose());
            await installOwnCodexAccount(captured);
            answerBorrowedCodexPool({ teamId: modelRef.teamId, resourceId: modelRef.resourceId }, teamModel ?? 'brokered');
        }
        if (personalPool) homes.answer(serverId, 'GET /v4/connect/qualified/group', { select: ownCodexPoolAnswer });
        if (defaultPool) {
            const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
            const { getBundledAgentDeclaration } = await import('@/agents/catalog/catalog');
            const codex = getBundledAgentDeclaration('codex')!;
            homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', {
                body: { status: 'present', revision: 1, content: sealConnectedAccountCatalogContentV1({
                    mode: 'e2ee', material: { type: 'legacy', secret: requesterSecret, contentRoot: deriveAccountContentRootV2(requesterSecret) },
                    writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record: { key: 'purposes', value: { v: 1, bindings: [{
                        target: { kind: 'group', service, groupId: 'pool' },
                        purpose: { consumer: codex.identity, purpose: codex.connectedAccounts![0]!.purpose },
                    }] } },
                }) },
            });
        }
        const recordedPicks = teamModel === null ? teamCredentialBindings : [{ v: 1, slot: { kind: 'provider_model' }, teamId: 'team',
            resourceId: 'team-resource', expectedResourceRevision: 5, deliveryMode: teamModel,
            providerModelSelection: { agentTargetKey: modelRef.agentTargetKey, modelId: modelRef.modelId } }];
        const payload = { v: 1 as const, domain: 'happier.team-credential-direct-material' as const, homeServerIdentityId: homeId, teamId: 'team',
            resourceId: 'team-resource', resourceRevision: 5, recipientAccountId: binding.accountId,
            sourceMember: { kind: 'connected_account' as const, service, connectedAccountId: 'team-account' }, sourceVersion: 'source-version',
            material: { kind: 'qualified_connected_account' as const, credential: { v: 1 as const, values: { accessToken: 'team-value' } },
                configuration: null, authenticationModeId: 'chatgpt' } };
        const requester = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(requesterSecret)));
        const published: string[] = [];
        const materialPath = '/v2/teams/team/credential-resources/team-resource/direct-material';
        homes.answer(serverId, `POST ${materialPath}`, { select: body => {
            published.push('open');
            expect(body).toEqual({ consumer: { kind: 'session', sessionId }, resourceId: 'team-resource',
                ...(teamModel ? { slot: { kind: 'provider_model' } } : { slot: teamCredentialBindings[0]?.slot, disclosedMember }) });
            if (teamSourceNeedsSignIn) return { status: 409, body: { error: 'connected_service_credential_reconnect_required' } };
            if (unopenedModel) return { body: { status: 'unavailable', reason: 'preparing' } };
            return { body: { status: 'ready', recipientMode: 'e2ee',
                stored: createTeamCredentialDirectMaterialOtherV1({ payload, recipientPublicKey: requester.publicKey, kem: installedKem, randomBytes: getRandomBytes }),
                expected: { homeServerIdentityId: homeId, teamId: 'team', resourceId: 'team-resource', resourceRevision: 5,
                    recipientAccountId: binding.accountId, sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(payload.sourceMember),
                    sourceVersion: 'source-version' } } };
        } });
        homes.answer(serverId, `POST ${grantPath}`, { select: async body => {
            expect(homes.requestsFor(accessPath)).toHaveLength(1);
            const grantRequest = SessionSecretGrantRequestV1Schema.parse(body);
            published.push(grantRequest.operation);
            if (grantRequest.operation === 'pick') {
                expect(grantRequest).toEqual({ operation: 'pick', machineId, installationId, sessionId, teamCredentialBindings: recordedPicks });
                if (caller === 'refused Team pick') return { status: 400, body: { ok: false, error: 'grant_invalid', reason: 'access_removed' } };
                if (caller === 'lost Team pick reply') return { status: 502, body: { error: 'bad_gateway' } };
                return { body: { ok: true, grants: [] } };
            }
            if (helperStart && grantRequest.operation === 'set') {
                receivedHelperRefs = grantRequest.optionalConnectedAccounts;
                noticeAtGrant = readPresentationNotice();
            }
            if (brokerRental) {
                expect(grantRequest).toMatchObject({ operation: 'set', machineId, installationId, sessionId });
                if (grantRequest.operation !== 'set') throw new Error('Expected the Session grants');
                if (!rentalOpens.length) expect(grantRequest.grants).toContainEqual(expect.objectContaining({
                    credential: { kind: 'savedSecret', resourceId: 'own-tool-key', resourceRevision: 2 },
                }));
                expect(JSON.stringify(grantRequest)).not.toContain(brokerAccess.values.accessToken);
                const grant = grantRequest.grants.find(candidate => candidate.credential.kind === 'connectedService');
                if (!grant || grant.credential.kind !== 'connectedService') throw new Error('Expected the rented sign-in grant');
                const { credential } = grant;
                expect(credential).toMatchObject({ service: ownCodex.service, accountId: 'own-account' });
                rentalSubject = { v: 1, kind: 'session', sessionId, machineId, installationId, credential };
                const readGrant = async (openedSessionId: string) => openMachineSessionSecretGrantV1({ sessionCipher: sessionCipher(),
                    issuer: { homeId, accountId: binding.accountId }, rentalCustodianAccountId: custodianAccountId,
                    rentalBroker: { homeId, machineId, installationId, managedId: managedCreation.managedId, brokerId: 'private-broker',
                        receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(76)), 'base64url') },
                    grant, machineId, installationId, sessionId: openedSessionId,
                    installationXWingSeed: new Uint8Array(32).fill(74) });
                const opened = await readGrant(sessionId);
                expect(opened).toMatchObject({
                    kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: ownCodex.revision,
                    payload: brokerAccess, brokerRental: true });
                if (opened?.kind === 'connectedService') rentalOpens.push(opened.payload.values.accessToken!);
                await expect(readGrant('other-session')).resolves.toBeNull();
                return { body: { ok: true, grants: [] } };
            }
            if (ownAccount || (helperLoan && receivedHelperRefs)) {
                if (grantRequest.operation !== 'set') throw new Error('Expected the sealed connected account');
                expect(grantRequest.grants.map(grant => grant.credential)).toEqual([{ kind: 'connectedService', service, accountId: 'own-account' }]);
                // The Machine gets the access token and never the refresh token.
                await expect(openMachineSessionSecretGrantV1({ sessionCipher: sessionCipher(), issuer: { homeId, accountId: binding.accountId }, grant: grantRequest.grants[0]!,
                    machineId, installationId, sessionId, installationXWingSeed: new Uint8Array(32).fill(74) })).resolves.toEqual({
                    kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: ownCredentialRevision,
                    payload: { v: 1, values: { accessToken: 'own-access', expiresAtMs: ownExpiry } } });
                if (ownRefused) return { status: 400, body: { ok: false, error: 'grant_invalid', reason: 'connected_service_credential_reconnect_required' } };
                return { body: { ok: true, grants: [] } };
            }
            if (approved) {
                if (grantRequest.operation !== 'set') throw new Error('Expected the sealed picked Skill');
                expect(grantRequest.grants.map(grant => grant.credential)).toEqual([{ kind: 'startSkills' }]);
                await expect(openMachineSessionSecretGrantV1({ sessionCipher: sessionCipher(), issuer: { homeId, accountId: binding.accountId },
                    grant: grantRequest.grants[0]!, machineId, installationId, sessionId,
                    installationXWingSeed: new Uint8Array(32).fill(74) })).resolves.toEqual({
                    kind: 'startSkills', skills: [{ skillId: pickedSkillId, files: pickedSkillFiles }],
                });
                return { body: { ok: true, grants: [] } };
            }
            if (project) {
                if (grantRequest.operation !== 'set') throw new Error('Expected the sealed Project');
                expect(grantRequest.grants.map(grant => grant.credential)).toEqual([{ kind: 'startProject' }]);
                await expect(openMachineSessionSecretGrantV1({ sessionCipher: sessionCipher(), issuer: { homeId, accountId: binding.accountId },
                    grant: grantRequest.grants[0]!, machineId, installationId, sessionId,
                    installationXWingSeed: new Uint8Array(32).fill(74) })).resolves.toEqual({ kind: 'startProject', project });
                return { body: { ok: true, grants: [] } };
            }
            if (!teamPick || teamModel === 'brokered') {
                expect(body).toMatchObject({ operation: 'set', machineId, installationId, sessionId, grants: moves
                    ? [{ credential: { kind: 'savedSecret', resourceId: 'own-tool-key', resourceRevision: 2 } }] : [] });
                return { body: { ok: true, grants: [] } };
            }
            if (grantRequest.operation !== 'set') throw new Error('Expected the sealed Team grant');
            expect(grantRequest.grants.map(grant => grant.credential)).toEqual([
                { kind: 'teamCredential', teamId: 'team', resourceId: 'team-resource', resourceRevision: 5 }]);
            // Only the installed Machine opens it, and it gets exactly the Team's payload.
            await expect(openMachineSessionSecretGrantV1({ sessionCipher: sessionCipher(), issuer: { homeId, accountId: binding.accountId }, grant: grantRequest.grants[0]!,
                machineId, installationId, sessionId, installationXWingSeed: new Uint8Array(32).fill(74) }))
                .resolves.toEqual({ kind: 'teamCredential', payload });
            return { body: { ok: true, grants: [] } };
        } });
        // The person's own Codex sign-in, picked right after a page load: the app has listed the plugin and not opened it yet.
        const { revision: ownCredentialRevision, expiry: ownExpiry } = ownCodex;
        if (ownAccount || composer || helperStart) {
            if (ownAccount || offerHelperLoan) await installOwnCodexAccount(captured);
            if (brokerRental) {
                const { prepareInstalledBrokerOAuthEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
                const { createUiConnectedAccountCredentialPersistence } = await import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence');
                const appConfig = await import('@/sync/runtime/appConfig');
                const receiptSeed = new Uint8Array(32).fill(76);
                const wrapping = await createXWingDraft11Recipient(new Uint8Array(32).fill(77));
                const pin = { v: 1 as const, homeId, homeOrigin: new URL('/', captured.endpointUrl).href,
                    brokerId: 'private-broker', proofLifetimeMs: 55_000,
                    wrappingKey: { keyId: 'test-wrap', publicKey: encodeBase64(wrapping.publicKey, 'base64url') },
                    rentalReceiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
                    callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
                };
                const installedPin = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
                onTestFinished(() => installedPin.mockRestore());
                const ref = { service: ownCodex.service, accountId: 'own-account' };
                const selected = await prepareInstalledBrokerOAuthEntry({
                    homeId, accountId: captured.accountId, credentials: captured.credentials, isCurrent: () => true,
                }, { ...pin, authorizeOrigin: 'https://auth.openai.com', configurationValues: {},
                    entry: { entryId: 'a57eb631-7faa-40ec-92ba-75937e0dcaef', entryVersion: 1, authenticationModeId: 'oauth',
                        ref, destination: null, settings: {} },
                });
                if (!selected) throw new Error('Expected the borrower to sign the enrollment');
                onTestFinished(selected.close);
                const { signedEntry, entryDigest } = selected;
                const persistence = createUiConnectedAccountCredentialPersistence(captured);
                homes.answer(serverId, 'GET /v4/connect/qualified/credential', { body: { ref, authenticationModeId: 'oauth',
                    revisionSemantics: 'revisioned', credentialRevision: ownCredentialRevision, configurationRevision: null,
                    metadata: { kind: 'oauth', secretLocation: 'broker' },
                    content: await persistence.content.seal('credential', undefined, {
                        v: 1, signedEntry, entryDigest, completion: { accountId: 'codex-owner', displayName: null },
                    }),
                } });
                homes.answer(serverId, 'POST ' + HOME_BROKER_JOBS_PATH_V1, { select: async body => {
                    const job = BrokerJobV1Schema.parse(body);
                    if (!('press' in job)) throw new Error('Expected the signed press from the borrower');
                    const request = job.press.request;
                    expect(request).toMatchObject({ requester: { accountId: captured.accountId }, entries: [{ entryDigest }] });
                    const input = BrokerRentalSessionSignInRequestV1Schema.parse(job.input);
                    expect(input).toMatchObject({ sessionId: expect.any(String), managedId: managedCreation.managedId, machineId, installationId });
                    if (rentalOwnOnly) return { status: 409, body: { ok: false,
                        errorCode: 'connected_account_own_machine_required', error: 'connected_account_own_machine_required' } };
                    if (brokerWithdrawn) return { status: 409, body: { ok: false,
                        errorCode: 'broker_credential_withdrawn', error: 'broker_credential_withdrawn' } };
                    if (brokerUnavailable) return { status: 503, body: { ok: false,
                        errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' } };
                    const scope = { ...input, accountId: captured.accountId, homeId, brokerId: pin.brokerId, entryDigest,
                        ref, authenticationModeId: 'oauth', operationId: request.operationId };
                    const sealedCredential = await sealBrokerRentalSessionSignInV1({ scope, credential: brokerAccess,
                        recipientXWingPublicKey: installedXWing.publicKey, randomBytes: getRandomBytes });
                    const signature = encodeBase64(await signAccountMlDsa65(
                        createBrokerRentalSessionSignInSignatureInputV1(scope, sealedCredential), receiptSeed, getRandomBytes,
                    ), 'base64url');
                    return { body: { ok: true, result: { scope, sealedCredential, signature } } };
                } });
            }
            const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
            homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                    material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(requesterSecret) },
                    payload: { memoryUseInNewBots: false, ...(ownAccount ? { scmGitIdentity: ownGitName } : {}),
                        ...(automaticUsageLimitWait ? { codingPromptBehaviorV1: { v: 1, planStepsGuidance: false,
                            responseOptions: 'disabled', sessionTitleInstructions: 'Choose a short title' } } : {}),
                        ...(helperForbidden ? { sessionAgentSpawnPolicyV1: { allowBackendTargetOverride: false } } : {}),
                        ...(automaticUsageLimitWait ? { usageLimitRecoveryPreference: 'switch_then_wait', usageLimitRecoverySettingsV1: { mode: 'ask',
                            resumePromptMode: 'custom', customResumePrompt: 'Private quota resume instruction' } }
                            : caller === 'approval, Full access' ? { usageLimitRecoveryPreference: 'ask', usageLimitRecoverySettingsV1: { mode: 'auto_wait' } }
                            : {}), actionsSettingsV1: { v: 1, actions: { 'session.archive': { disabledSurfaces: ['agent'] },
                        'session.message.send': { approvalRequiredSurfaces: ['agent'] },
                        ...(helperAskFirst ? { [EXECUTION_RUN_START_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } } : {}),
                    } } } }) } } });
            // This person changed their reviewer. The Home of the other rows doesn't answer for Roles, which the start says.
            if (ownAccount) await answerChangedReviewer(requesterSecret);
            const { readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
            if (caller === 'own connected account') expect(readPluginAccountAvailability(captured!.accountLifetime.scope).readCurrentAccountExecution(ownCodex.service.pluginId))
                .toMatchObject({ kind: 'unavailable', code: 'plugin_ui_declaration_pending' });
        }
        if (helperStart) {
            if (!captured) throw new Error('Expected captured Account');
            const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
            const { CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
                sealConnectedPresentationContentV1, sealConnectedAcknowledgementsContentV1 } =
                await import('@happier-dev/protocol/connect/connectedAccountPresentationRowsV1');
            const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
            const { createUiAccountKvCipherForStorageContext, resolveUiAccountKvJsonReadContext } =
                await import('@/sync/ops/account/accountKvJsonTransport');
            const encryption = { mode: 'e2ee' as const,
                material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(requesterSecret) },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) };
            homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: {
                status: 'present', revision: 1, content: sealConnectedAccountCatalogContentV1({ ...encryption,
                    record: { key: 'purposes', value: { v: 1, bindings: offerHelperLoan ? [{ purpose: { consumer: agents.codex, purpose: 'primary' },
                        target: { kind: 'account', account: helperRef } }] : [] } } }),
            } });
            homes.answer(serverId, 'GET /v1/account/profile', { body: { id: captured.accountId, connectedAccountsV4: [{
                ref: helperRef, status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
                credentialRevision: ownCredentialRevision, configurationReady: false, configurationRevision: null,
                kind: 'oauth', expiresAt: Number(ownExpiry), scopes: [],
            }] } });
            homes.answer(serverId, `GET ${CONNECTED_PRESENTATION_ROWS_ROUTE_V1}`, { body: {
                status: 'present', revision: 1, content: sealConnectedPresentationContentV1({ ...encryption,
                    record: { v: 1, entries: [{ v: 1, subject: { kind: 'account', account: helperRef }, label: helperLabel }] } }),
            } });
            homes.answer(serverId, `GET ${CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1}`, { body: {
                status: 'present', revision: 1, content: sealConnectedAcknowledgementsContentV1({ ...encryption,
                    record: { v: 1, entries: [] } }),
            } });
            const features = createRootLayoutFeaturesResponse({
                features: { machines: { enabled: true, sessionHelperAccountLoans: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: homeId } },
            });
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

            const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
                configureConnectedServerSocketBoundary(socket);
                vi.spyOn(socket, 'timeout').mockReturnValue(socket);
                vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, payload: { method: string }) => {
                    if (event !== SOCKET_RPC_EVENTS.CALL) return { ok: true };
                    expect(payload.method).toBe(`${machineId}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`);
                    return { ok: true, result: { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {
                        opencode: { id: 'opencode', identity: agents.opencode },
                        codex: { id: 'codex', identity: agents.codex },
                    } } } };
                });
            }, { serverUrl: captured.endpointUrl, token: captured.credentials.token });
            retirePresentationNotice();
            onTestFinished(() => {
                socketBoundary.dispose();
                clearDaemonMergedProjectionCacheForTests();
                retirePresentationNotice();
            });

            const key = requesterMachineNoticeKey(machineId);
            const accountCipher = (await captured.resolveAccountEncryption()).encryption;
            const kvContext = await resolveUiAccountKvJsonReadContext(captured.credentials, { request: captured.request, encryption: accountCipher });
            const cipher = createUiAccountKvCipherForStorageContext(captured.credentials, kvContext);
            let row: { key: string; version: number; value: string } | undefined;
            homes.answer(serverId, 'POST /v1/kv/bulk', { select: body => ({
                body: { values: row && (body as { keys: string[] }).keys.includes(key) ? [row] : [] },
            }) });
            homes.answer(serverId, 'POST /v1/kv', { select: async body => {
                const { mutations: [{ value, version }] } = body as { mutations: { value: string; version: number }[] };
                if (!row) {
                    // Another device records the ordinary first-use notice after this device reads the missing row.
                    row = { key, version: 0, value: await cipher.seal(true) };
                }
                if (version !== row.version) return { status: 409,
                    body: { success: false, errors: [{ ...row, error: 'version-mismatch' }] } };
                expect((await cipher.open(value)).value).toMatchObject({ sendsSignIn: true, accountNames: [expect.stringContaining(helperLabel)] });
                row = { key, value, version: version + 1 };
                return { body: { success: true, results: [{ key, version: row.version }] } };
            } });
        }
        homes.answer(serverId, '/v1/account/saved-secrets/resources/materials?resourceId=own-tool-key&expectedRevision=2', {
            body: { resources: [{ resourceId: 'own-tool-key', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Tool key', kind: 'apiKey', value: 'own-tool-value' } },
                entry: { ref: 'happier:shared-secret:v1:own-tool-key', source: 'shared_resource', relationship: 'owner', name: 'Tool key', kind: 'apiKey',
                    revision: 2, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] } });
        const onSecretsSent = vi.fn();
        const cancellation = new AbortController();
        const retiresAccount = caller === 'Account retirement';
        const cancelsCaller = caller === 'caller cancellation';
        if (refusedSignIn) setRuntimeFetch(async (input, init) => String(input).endsWith(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1)
            ? Response.json({ error: 'present_user_required' }, { status: 403 }) : await homes.request(input, init));
        if (signedOutBeforeReply) setRuntimeFetch(async (input, init) => {
            const response = await homes.request(input, init);
            if (String(input) === `${captured.endpointUrl}${actionPath}` && init?.method === 'POST') {
                await TokenStorage.removeCredentialsForServerUrl(captured.endpointUrl, { serverId });
            }
            return response;
        });
        if (retiresAccount || cancelsCaller) setRuntimeFetch(async (input, init) => {
            const response = await homes.request(input, init);
            if (String(input) === `${captured.endpointUrl}${accessPath}` && init?.method === 'POST') {
                const decode = response.json.bind(response);
                vi.spyOn(response, 'json').mockImplementation(async () => {
                    const body: unknown = await decode();
                    if (retiresAccount) await TokenStorage.removeCredentialsForServerUrl(captured.endpointUrl, { serverId });
                    else cancellation.abort();
                    return body;
                });
            }
            return response;
        });
        if (approved) {
            const actionArgs = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey: root.requestId, executionTarget: { serverId: homeId, machineId },
                directory: { kind: 'path', path: '/tmp' },
                initialInput: { text: 'Run the reviewed release check.' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                identity: { bot: { kind: 'bot' } },
                memoryEnabled: fullAccess,
                configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                    permissionIntent: { value: null, updatedAtMs: 0 }, options: { not_an_option_of_this_agent: { value: true, updatedAtMs: 1 } } },
                capabilitySelection: {
                    mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [toolServer.id], forceExcludeServerIds: [] },
                    skills: { v: 1, forceIncludeSkillIds: [pickedSkillId], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
                },
            }));
            const { createSealingLegacyAccountEncryptionCurrentnessFixture } =
                await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
            homes.answer(serverId, '/v1/account/encryption/currentness', { body: {
                ...await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: requesterSecret, homeId, accountId: captured.accountId }),
                accountScopedWriteV2At: 1,
            } });
            await captured.workflowArtifacts.create({ artifactId: pickedSkillId,
                header: { v: 1, kind: 'prompt_bundle.v2', title: 'Release check', bundleSchemaId: 'skills.skill_md_v1' },
                body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: pickedSkillFiles }),
            });
            const result = await approveGuestSessionStart({ captured, row, actionArgs, requestId: root.requestId });
            expect(homes.requestsFor(actionPath), JSON.stringify({ result, routes: homes.requests.map(row => row.path) })).toHaveLength(1);
            expect(reviewedFirstInput).toMatchObject({
                request: { input: { initialInput: { text: 'Run the reviewed release check.' } } },
                creationTag: expect.any(String),
                invocation: { caller: { kind: 'host' }, authority: 'present_user' },
            });
            expect(reviewedFirstInput).not.toMatchObject({ invocation: { actionRequestAttributionV1: expect.anything() } });
            expect(result).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
            expect(homes.requestsFor(grantPath)).toHaveLength(1);
            return;
        }
        try {
            if (foreground) {
                const { createSealingLegacyAccountEncryptionCurrentnessFixture } =
                    await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
                homes.answer(serverId, '/v1/account/encryption/currentness', { body: {
                    ...await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: requesterSecret, homeId, accountId: captured.accountId }),
                    accountScopedWriteV2At: 1,
                } });
                await captured.workflowArtifacts.create({ artifactId: typedInstructionsId,
                    header: { v: 1, kind: 'prompt_doc.v2', title: 'Session instructions' },
                    body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, markdown: 'Record which checks ran.' }) });
            }
            const attempt = { scope: captured.accountLifetime.scope, machineId, targetFingerprint: 'restricted-target',
                userAttemptId: root.requestId, nonce: 'retained-nonce', firstTurnLocalId: 'original-input' };
            const { readManualSpawnPublication } = await import('@/sync/domains/session/spawn/manualSpawnPublication');
            const sessionPath = `/v2/sessions/${sessionId}`;
            async function readCommittedSession(account: NonNullable<typeof captured>) {
                const response = await account.request(sessionPath);
                const row = await response.json() as { session: { id: string; dataEncryptionKey: string } };
                account.assertCurrent();
                if (response.status === 404) return null;
                return row.session;
            }
            if (birthInAnotherWindow || resendAfterMiss) {
                const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
                const otherOwnerWrap = encodeBase64(await sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session',
                    contentRoot: deriveAccountContentRootV2(requesterSecret), dataKey: new Uint8Array(32).fill(91), randomBytes: getRandomBytes }));
                homes.answer(serverId, `GET ${sessionPath}`, { select: () =>
                    resendAfterMiss && homes.requestsFor(actionPath).length === 1
                        ? { status: 404, body: { error: 'Session not found' } }
                        : { body: { session: { id: sessionId, dataEncryptionKey: otherOwnerWrap } } },
                });
            }
            const providerPool = multiProviderPoolStart ? {
                id: 'guest-work-pool', label: 'Guest Work Pool',
                legs: [{
                    group: { service, groupId: 'first-group' },
                    fallback: { agentTarget: { kind: 'agent' as const, identity: agents.codex }, modelId: 'first-model' },
                }, {
                    group: { service, groupId: 'second-group' },
                    fallback: { agentTarget: { kind: 'agent' as const, identity: mixedAgentPool ? agents.opencode : agents.codex }, modelId: 'second-model' },
                }], models: [],
            } : undefined;
            const creationKey = SessionCreationKeyV1Schema.parse(root.requestId);
            const leveledStart = leveledAgentSetting ? await (async () => {
                const { createUiPrepareSessionSpawnNewInput } = await import('@/sync/ops/actions/prepareSessionSpawnNewInput');
                const { settingsDefaults } = await import('@/sync/domains/settings/settings');
                const { SESSION_PRESET_BODY_VERSION, StoredLaunchProfileV2Schema } = await import('@happier-dev/protocol/profiles/v2/schema');
                const prepare = createUiPrepareSessionSpawnNewInput({
                    readSettings: async () => settingsDefaults,
                    readMultiProviderPoolSettings: () => ({ multiProviderPoolsV1: providerPool ? [providerPool] : [], defaultMultiProviderPoolIdV1: null }),
                    createLoader: () => ({ readSource: async () => { throw new Error('This start already loaded its managed defaults'); } }),
                });
                const context = {
                    surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
                    sessionCreationDefaults: { authoredChoices: {}, context: buildManagedSessionDefaultsContext({
                        memberDefaults: { settings: { [privateSetting]: unrelatedPrivateChoice, ...(mixedAgentPool ? { [qualifiedSetting]: 'enabled' } : {}) } },
                        ...(fixedAgentSetting ? {
                            primaryTeamId: 'lending-team',
                            team: { id: 'lending-team', name: 'Lending Team', policy: { managedDefaults: {
                                team: { fixedSettings: { [qualifiedSetting]: 'disabled' } }, groups: {},
                            } } },
                        } : {}),
                    }) },
                };
                const preset = presetAgentSetting ? StoredLaunchProfileV2Schema.parse({
                    v: SESSION_PRESET_BODY_VERSION, id: 'borrowed-preset', name: 'Borrowed Preset', createdAt: 1, updatedAt: 1,
                    settings: { [qualifiedSetting]: 'disabled', [privateSetting]: unrelatedPrivateChoice },
                }) : undefined;
                const prepared = await prepare({
                    creationKey, executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/tmp' },
                    ...(providerPool ? { multiProviderPoolId: providerPool.id }
                        : { agentTarget: { kind: 'agent', identity: agents.codex }, multiProviderPoolId: null }),
                }, context, preset ? { preset } : undefined);
                const { projectExternalActionRequesterInvocationV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
                const invocation = projectExternalActionRequesterInvocationV1({ actionId: 'session.spawn_new', account: captured,
                    context: { ...context, sessionCreationDefaults: prepared.defaults }, target: { kind: 'machine', machineId },
                });
                if (!invocation || 'ok' in invocation) throw new Error('Expected the requester start invocation');
                return { invocation, nearer: prepared.defaults?.nearerSettings };
            })() : undefined;
            const reviewerLaunch = projectDiscussionModelParticipantLaunchV1(SessionSpawnNewInputV2Schema.parse({ executionTarget: { serverId, machineId },
                agentTarget: { kind: 'agent', identity: agents.codex }, directory: { kind: 'path', path: '/tmp' } }));
            const salt = createDiscussionParticipantLaunchSaltV1();
            const executeStart = (beforeDispatch: boolean) => executeOriginalAccountMachineAction({
                account: captured, actionId: root.actionId, requestId: root.requestId,
                authority: 'present_user', machineId, restrictedSpawnBeforeActionSelection: beforeRules, signal: cancellation.signal,
                ...(reviewer ? { reservedDiscussionParticipantLaunch: { launch: reviewerLaunch, salt, reserved: { kind: 'sealed' as const,
                    agentIdentity: agents.codex, launch: 'sealed-launch', tag: discussionParticipantLaunchTagV1(reviewerLaunch, salt) } } } : {}),
                ...(recoveringStart ? { recoverScopedSessionStart: { attempt, beforeDispatch, readCommittedSession } } : {}),
                ...(foreground ? { foregroundCreationSetup } : {}),
                ...(moves ? { movesSession: { sessionId, sourceMachineId: 'machine-own', dataKey: movedKey, recap: { maxSeedChars: 9000 }, leave: async () => 0, onSecretsSent,
                    ...(movedPoolChoice ? { agentAccountSettings: movedPoolChoice } : {}) } } : {}),
                ...(movedPoolChoice ? { invocation: { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const,
                    sessionCreationDefaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} } } } : {}),
                ...(leveledStart ? { invocation: leveledStart.invocation, agentAccountSettingsNearerLayers: leveledStart.nearer } : {}),
                ...(crewStart || helperStart || missingDirectory ? { invocation: { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const,
                    ...(crewStart ? { admittedSessionRolesV1: crewStart } : {}) } } : {}),
                input: { ...projectSessionSpawnNewActionAuthoringInputV2({
                    creationKey, executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                    ...(projectContext ? { projectContext } : {}),
                    ...(providerPool ? { multiProviderPoolId: providerPool.id }
                        : guestAgent
                            ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: guestAgent.id } }
                            : { agentTarget: { kind: 'agent', identity: helperStart ? agents.opencode : agents.codex } }),
                    ...(foreground ? { initialInput: { text: 'Read the project notes.' }, managedCreation, promptStack: [{ id: 'session.instructions',
                        ref: { kind: 'doc', serverId, artifactId: typedInstructionsId }, enabled: true, required: true, placement: 'system_append' }] }
                        : caller === 'composer, Full access' ? { initialInput: { text: 'Run the reviewed release check.' } } : {}),
                    ...(composer ? { identity: { bot: { kind: 'bot' } } } : {}),
                    ...(fullAccess ? { memoryEnabled: true } : {}),
                    // Only the Agent there knows its options, so one it doesn't have and no Agent mode refuse nothing here.
                    configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                        permissionIntent: { value: null, updatedAtMs: 0 }, options: { not_an_option_of_this_agent: { value: true, updatedAtMs: 1 } } },
                    ...(startRole ? { roleId: startRole } : {}),
                    ...(moves || brokerRental ? { secretReferenceOverlay: { v: 1, bindings: { TOOL_KEY: { ref: 'happier:shared-secret:v1:own-tool-key', revision: 2 } } } } : {}),
                    ...(borrowedPool ? defaultPool ? {} : { connectedServices: ownCodexPool('pool') }
                        : teamModel ? { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...modelRef } } }
                        : teamPick ? { connectedServices, teamCredentialBindings } : {}),
                    ...(ownAccount ? { connectedServices: personalPool ? ownCodexPool('pool') : ownCodex.selection } : {}),
                }), ...(composer ? { observeSessionCommit: true } : {}),
                    ...(reviewer ? { discussionParticipant: reviewer } : {}),
                    ...(missingDirectory ? { directory: undefined } : {}) } });
            const result = executeStart(false);
            if (rentalOwnOnly) {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'connected_account_own_machine_required' });
                expect(homes.requestsFor(grantPath)).toHaveLength(0);
                return;
            }
            if (refusedReviewer) {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'discussion_participant_launch_unavailable',
                    error: t('session.collaboration.discussion.participantNeedsNewDiscussion'), effectAttempted: false });
                expect(homes.requestsFor(actionPath)).toHaveLength(0);
                return;
            }
            if (missingDirectory) {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
                expect(homes.requestsFor(actionPath)).toHaveLength(0);
                return;
            }
            if (dropMoveReceipt) {
                await waitForHomeGovernance(() => expect(homes.requestsFor(actionPath)).toHaveLength(1));
                dropMoveReceipt();
            }
            if (caller === 'refused Team pick') {
                const refusal = await result;
                expect(refusal).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed',
                    error: 'team_credential_access_removed', effectAttempted: true, details: { sessionId },
                    failureCause: { phase: 'external_action.session_birth.publish', errorCode: 'team_credential_access_removed' } });
                const { resolveSessionSpawnNewActionFailureMessage } = await import('@/sync/ops/actions/sessionSpawnFailurePresentation');
                if (!refusal || refusal.ok) throw new Error('Expected the refused pick');
                // Home had already accepted the start, so the message says the Session exists.
                expect(resolveSessionSpawnNewActionFailureMessage(refusal)).toBe([t('session.startFailure.teamCredentialSessionCreated'),
                    t('session.startFailure.teamCredentialBinding.access_removed')].join(' '));
            } else if (teamSourceNeedsSignIn) {
                const refusal = await result;
                const code = 'connected_service_credential_reconnect_required';
                expect(refusal).toMatchObject({ ok: false, errorCode: code, effectAttempted: true,
                    details: { sessionId, teamCredential: { v: 1, resourceId: 'team-resource', reasonCode: code } } });
                const { resolveSessionSpawnNewActionFailureMessage } = await import('@/sync/ops/actions/sessionSpawnFailurePresentation');
                if (!refusal || refusal.ok) throw new Error('Expected the refused Team pick');
                expect(resolveSessionSpawnNewActionFailureMessage(refusal)).toContain(t('teams.credentials.recovery.ownerHandoff'));
            } else if (ownRefused) {
                const refusal = await result;
                expect(refusal).toMatchObject({ ok: false, errorCode: 'connected_service_credential_reconnect_required', effectAttempted: true, details: { sessionId } });
                const { resolveSessionSpawnNewActionFailureMessage } = await import('@/sync/ops/actions/sessionSpawnFailurePresentation');
                if (!refusal || refusal.ok) throw new Error('Expected the refused account');
                expect(resolveSessionSpawnNewActionFailureMessage(refusal))
                    .toContain(t('connectedServices.diagnostics.body.connected_service_credential_reconnect_required'));
            } else if (unopenedModel) {
                const refusal = await result;
                expect(refusal).toMatchObject({ ok: false, errorCode: 'team_credential_preparing', effectAttempted: true, details: { sessionId } });
                const { resolveSessionSpawnNewActionFailureMessage } = await import('@/sync/ops/actions/sessionSpawnFailurePresentation');
                if (!refusal || refusal.ok) throw new Error('Expected the unopened Team model');
                expect(resolveSessionSpawnNewActionFailureMessage(refusal)).toBe([t('session.startFailure.teamCredentialSessionCreated'),
                    t('session.startFailure.teamCredentialBinding.sharedSignInWaiting')].join(' '));
            } else if (caller === 'lost Team pick reply') {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
            } else if (otherMoved) {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
                expect(sessionDataKey).toBeUndefined();
            } else if (changedSecret) {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable',
                    details: { name: 'SETUP_LOGIN', reason: 'unavailable' } });
                expect(sessionDataKey).toBeUndefined();
                return;
            } else if (refusedSignIn) {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required', effectAttempted: false });
                expect(sessionDataKey).toBeUndefined();
            } else if (cancelsCaller) {
                await expect(result).rejects.toMatchObject({ name: 'AbortError' });
            } else if (signedOutBeforeReply) {
                await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
                expect(readManualSpawnPublication(attempt)).toBeUndefined();
                expect(homes.requestsFor(accessPath)).toHaveLength(0);
                return;
            } else if (birthInAnotherWindow || resendAfterMiss) {
                let outcome = await result;
                if (resendAfterMiss) {
                    expect(outcome).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
                    expect(homes.requestsFor(sessionPath)).toHaveLength(1);
                    outcome = await executeStart(true);
                    const starts = homes.requestsFor(actionPath);
                    expect(starts).toHaveLength(2);
                    expect(starts[1]?.input).toEqual(starts[0]?.input);
                }
                expect(homes.requestsFor(accessPath)).toHaveLength(0);
                expect(homes.requestsFor(grantPath)).toHaveLength(0);
                expect(homes.requestsFor(sessionPath), JSON.stringify(outcome)).toHaveLength(resendAfterMiss ? 3 : 1);
                expect(readManualSpawnPublication(attempt)).toBeUndefined();
                expect(outcome).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted', sessionId } });
                return;
            } else {
                const outcome = await result;
                if (movedPoolChoice) {
                    expect(leveledWireBody).toBeDefined();
                    expect(leveledWireBody).not.toContain(reasoningSummariesField);
                    expect(receivedLeveledDefaults).toHaveProperty('agentAccountSettingsByAgentTargetKey',
                        { [buildQualifiedPluginContributionKey(agents.codex)]: movedPoolChoice });
                }
                if (leveledAgentSetting) {
                    expect(captured.accountId).not.toBe(recipient.accountId);
                    expect(leveledWireBody).toBeDefined();
                    expect(leveledWireBody).not.toContain(reasoningSummariesField);
                    expect(JSON.stringify(receivedLeveledDefaults)).not.toContain(unrelatedPrivateChoice);
                    expect(receivedLeveledDefaults).not.toHaveProperty('nearerSettings');
                    expect(receivedLeveledDefaults).not.toHaveProperty(['context', 'teamDefaults', 'team', 'fixedSettings', qualifiedSetting]);
                    const choice = fixedAgentSetting ? {
                        decision: { status: 'available', value: 'disabled', source: 'team',
                            lock: { organization: 'Lending Team' }, groupConflict: false }, value: 'disabled',
                    } : presetAgentSetting ? {
                        decision: { status: 'available', value: 'disabled', source: 'preset', lock: null, groupConflict: false }, value: 'disabled',
                    } : {
                        decision: { status: 'unavailable', source: 'member', lock: null, groupConflict: false,
                            failure: { ok: false, errorCode: 'target_unavailable', error: 'plugin_settings_persistence_unavailable', effectAttempted: false } },
                        value: 'default',
                    };
                    const admitted = { v: 1, agent: agents.codex, decisions: { [reasoningSummariesField]: choice } };
                    if (providerPool) expect(receivedLeveledDefaults).toHaveProperty('multiProviderPool', providerPool);
                    expect(receivedLeveledDefaults).toHaveProperty('agentAccountSettingsByAgentTargetKey',
                        { [buildQualifiedPluginContributionKey(agents.codex)]: admitted });
                    expect(recordedAgentAccountSettings).toEqual(admitted);
                    expect(homes.requestsFor('/v1/account/plugin-settings/happier.agent.codex')).toHaveLength(0);
                }
                expect(outcome, JSON.stringify({ outcome, requests: homes.requests.map(request => request.path) })).toMatchObject(retiresAccount
                    ? { ok: false, errorCode: 'action_account_scope_changed' }
                    : { ok: true, result: { type: 'pending', outcome: 'accepted', sessionId } });
                if (projectContext) expect(recordedProjectContext).toEqual(projectContext);
            }
            if (guestAgent) {
                expect(homes.requestsFor(ACP_CATALOG_ROWS_ROUTE_V1)).toHaveLength(1);
                expect(recordedGuestAgent).toEqual({ v: 1, backendId: guestAgent.id, title: guestAgent.title, updatedAt: guestAgent.updatedAt });
            }
            if (brokerRental) {
                const { createSessionMessageDelivery } = await import('@/sync/ops/actions/sessionMessageDelivery');
                const { readMachineControlTargetForSessionAuthority } = await import('@/sync/ops/sessionMachineTarget');
                const { runWithServerRequestAuthorityForServerAccountScope } = await import(
                    '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
                const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
                const { PENDING_INPUT_PROTOCOL_VERSION_V5 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
                const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
                const features = createRootLayoutFeaturesResponse({ capabilities: {
                    serverIdentity: { serverIdentityId: homeId },
                    session: { ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 } },
                } });
                homes.answer(serverId, 'GET /v1/features', { body: features });
                homes.answer(serverId, 'GET /v1/features/authenticated', { body: features });
                primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
                await publishMachineInventoryForTest(captured.accountLifetime.scope, [createMachineFixture({
                    id: machineId, installationId, installationMlDsa65PublicKey: row.installationMlDsa65PublicKey, accessClass: 'restricted',
                    managedMachineRef: managedCreation, active: true, activeAt: Date.now(),
                    access: { role: 'use', resourceMode: 'e2ee', accessState: 'ready', sessionStart: 'scoped',
                        custodian: { accountId: custodianAccountId, displayName: 'Custodian' } },
                })]);
                expect(rentalSubject).toBeDefined();
                expect(rentalStart.view?.ownerMetadata.sentSecrets).toMatchObject({ machineId, installationId });
                expect(rentalOpens).toEqual(['rented-access']);
                homes.answer(serverId, `GET ${grantPath}/lent`, { body: { lent: { homeId, custodianAccountId,
                    subjects: [rentalSubject],
                    installation: { installationId, installationMlDsa65PublicKey, installationXWingPublicKey,
                        accessClass: 'restricted', installationBinding, custodianRecipient },
                } } });
                const pendingPath = `/v2/sessions/${sessionId}/pending`;
                const requestedAction = { v: 1, kind: 'send_now' } as const;
                homes.answer(serverId, `POST ${pendingPath}`, { select: body => {
                    expect.soft(rentalOpens).toEqual(['rented-access', 'renewed-rented-access']);
                    const { localId } = body as { localId: string };
                    return { body: { ok: true, requestedAction, didWrite: true, pending: { localId } } };
                } });
                const deliver = createSessionMessageDelivery({
                    account: captured, authoredInApp: true, assertExpectedAccount() {},
                    startStoppedSession() { throw new Error('Home owns the rented Session activation'); },
                    readTarget: (targetAccount, id, signal) => runWithServerRequestAuthorityForServerAccountScope({
                        scope: targetAccount.accountLifetime.scope, activeRequest: targetAccount.request, signal,
                    }, authority => readMachineControlTargetForSessionAuthority({ authority, sessionId: id, signal })),
                });
                const send = (localId: string) => deliver({
                    sessionId, serverId, localId, message: 'Continue on the rental', requestedAction,
                    authoredInput: { localId, message: 'Continue on the rental' },
                    context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
                }, 'when_available');
                brokerAccess = { v: 1, values: { accessToken: 'renewed-rented-access' } };
                const sent = await send('send-with-renewal');
                expect(sent, JSON.stringify(homes.requests.map(({ method, path }) => [method, path])))
                    .toMatchObject({ status: 'accepted', localId: 'send-with-renewal' });
                expect.soft(rentalOpens).toEqual(['rented-access', 'renewed-rented-access']);
                const delivered = homes.requestsFor(grantPath).filter(({ method }) => method === 'POST').length;
                const brokerRequests = homes.requestsFor(HOME_BROKER_JOBS_PATH_V1).length;
                brokerUnavailable = true;
                await expect(send('send-during-broker-outage'))
                    .resolves.toMatchObject({ status: 'accepted', localId: 'send-during-broker-outage' });
                expect(homes.requestsFor(HOME_BROKER_JOBS_PATH_V1)).toHaveLength(brokerRequests + 1);
                expect(homes.requestsFor(grantPath).filter(({ method }) => method === 'POST')).toHaveLength(delivered);
                expect(rentalOpens).toEqual(['rented-access', 'renewed-rented-access']);
                brokerUnavailable = false;
                brokerWithdrawn = true;
                const refusal = ActionExecuteFailureSchema.parse(await send('send-after-withdrawal'));
                expect(refusal).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
                expect(resolveActionExecutionFailureMessage(refusal, 'fallback')).toBe(
                    t('connectedServices.diagnostics.body.connected_service_credential_reconnect_required'));
                expect(homes.requestsFor(grantPath).filter(({ method }) => method === 'POST')).toHaveLength(delivered);
                expect(homes.requestsFor(pendingPath).filter(({ method }) => method === 'POST')).toHaveLength(2);
            }
            if (helperStart && !helperLoan) {
                expect(receivedHelperDefaults).toBeUndefined();
                expect(receivedHelperRefs ?? []).toEqual([]);
                expect(readPresentationNotice()).toBeNull();
            }
            if (helperAskFirst) {
                expect(receivedHelperAdmission).toBeUndefined();
            } else if (helperStart) {
                const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
                const { admitActionAgentStartV1, resolveActionAgentStartRequestsV1 } =
                    await import('@happier-dev/protocol/actions/executor/agentStartAdmission');
                const lead = { kind: 'agent' as const, identity: agents.opencode };
                const helper = { kind: 'agent' as const, identity: agents.codex };
                expect(receivedHelperAdmission?.workDepth).toBe(1);
                expect(new Set(receivedHelperAdmission?.agentTargetKeys)).toEqual(
                    new Set((helperForbidden ? [lead] : [lead, helper]).map(buildBackendTargetKeyV2)));
                if (!receivedHelperAdmission) throw new Error('Expected the sealed helper answer');
                const baseline = { machineId, directory: '/tmp', configuration: { agentTarget: lead, permissionMode: 'default' as const } };
                const resolved = { caller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 }, baseline,
                    roles: {}, ledSubtreeSessionIds: [], workDepthLimit: null, callerPermissionCeiling: 'default' as const };
                const context = { sessionHelperAdmissionV1: { sessionId, accountId: captured.accountId, evaluated: receivedHelperAdmission } };
                const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
                function admit(backendTarget: typeof lead | typeof helper, overrides: Record<string, unknown> = {}) {
                    const input = getActionSpec(actionId).inputSchema.parse({
                        sessionId, backendTarget, intent: 'delegate', instructions: 'Inspect the result',
                        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
                        waitForCompletion: false, ...overrides,
                    });
                    const starts = resolveActionAgentStartRequestsV1({ actionId, input, context, baseline });
                    if (!starts.ok || !starts.requests[0]) throw new Error('Expected a bounded attached Run');
                    return admitActionAgentStartV1(context, starts.requests[0], resolved,
                        { restrictedHelperInput: { actionId, input, sessionId } });
                }
                expect(admit(lead)).toMatchObject({ ok: true, stamped: { workDepth: 1, engine: { agentTargetKey: buildBackendTargetKeyV2(lead) } } });
                expect(admit(helper)).toMatchObject(helperForbidden
                    ? { ok: false, refusal: { code: 'policy_denied_field', field: 'agentTarget' } }
                    : { ok: true, stamped: { workDepth: 1, engine: { agentTargetKey: buildBackendTargetKeyV2(helper) } } });
                expect(admit(lead, { permissionMode: 'default' })).toMatchObject({ ok: false, refusal: { code: 'policy_denied_field', field: 'permissionMode' } });
                expect(admit(lead, { modelId: 'chosen-model' })).toMatchObject({ ok: false, refusal: { code: 'policy_denied_field', field: 'modelId' } });
            }
            if (helperLoan) {
                expect(receivedHelperDefaults, 'sealed helper defaults at the installed host').toEqual({
                    'agent:happier.agent.codex/codex': ownCodex.selection,
                });
                expect(receivedHelperRefs).toEqual([helperRef]);
                expect(noticeAtGrant).toMatchObject({
                    key: `machine-requester-use:${homeId}:${machineId}`,
                    message: expect.stringContaining(helperLabel),
                });
            }
            if (foreground) {
                expect(foregroundPayload?.input).toMatchObject({ initialInput: { text: 'Read the project notes.' }, managedCreation });
                expect(foregroundPayload?.serialized).not.toMatch(/own-tool-value|SETUP_LOGIN|Read the project notes|Record which checks ran/u);
                expect(JSON.stringify(foregroundPayload?.prompts)).toContain('Record which checks ran.');
                expect(foregroundPayload?.setup).toEqual({ ...creationSetup, savedSecrets: [{ ...setupSecret, value: 'own-tool-value' }] });
            }
            if (borrowedPool) {
                expect(borrowedPoolInput).toMatchObject({ modelSelection: { ref: { source: 'team_resource', ...modelRef } },
                    connectedServices: { v: 2, bindingsByServiceId: {} } });
                expect(homes.requests.filter(({ path }) => path.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
                expect(homes.requests.filter(({ path }) => path.startsWith('/v4/connect/qualified/credential?'))).toHaveLength(0);
            }
            if (teamModel && !unopenedModel) {
                expect(modelDispositions).toHaveLength(3);
                for (const disposition of modelDispositions) {
                    const destination = resolveSessionComposerSendDestination({
                        route: 'sessionAgent', armedContinuation: null, armedContinuationLocalId: null,
                        armedRoute: disposition.selectionTransitionPending ? { turnActive: true } : null,
                        hasMessage: true, machineId, pendingTransitionOutcome: 'settled',
                    });
                    expect({ disposition, destination }).toMatchObject({
                        disposition: {
                            proposedSelectionV2: { ref: { source: 'team_resource', ...modelRef } },
                            selectionTransitionPending: false, activeRouteSelection: null,
                        },
                        destination: { kind: 'sessionAgent' },
                    });
                }
            }
            if (lostMoveReply) {
                expect(await result).toMatchObject({ ok: true, result: { operation: { operationId, machineId } } });
                expect(homes.requestsFor(actionPath)).toHaveLength(1);
                expect(homes.requestsFor(grantPath)).toHaveLength(1);
            }
            // The Home keeps a moved Session's own record, so the App writes there what this start sent.
            expect(onSecretsSent.mock.calls).toEqual(moves && !otherMoved ? [[sentSecrets]] : []);
            expect(recordedInstallation).toEqual(sessionDataKey && !moves
                ? { machineId, ...computeMachineInstallationKeyFingerprintsV1({ installationMlDsa65PublicKey: installedEd.publicKey,
                    installationXWingPublicKey: decodeBase64(installationXWingPublicKey, 'base64url') }) }
                : undefined);
            if (caller === 'composer, Full access') {
                expect(reviewedFirstInput).toMatchObject({
                    request: { input: { initialInput: { text: 'Run the reviewed release check.' } } },
                    creationTag: expect.any(String),
                    invocation: { caller: { kind: 'host' }, authority: 'present_user' },
                });
                expect(reviewedFirstInput).not.toMatchObject({ invocation: { actionRequestAttributionV1: expect.anything() } });
            }
            // All Roles come with that sign-in; without it only the chosen one. What couldn't be read is named, and doesn't stop the start.
            expect(rolesInBox).toEqual(teamPick && !reviewer || fullAccess || caller === 'own connected account' || startRole ? { own: { status: 'ready', entries: [] }, leftOut: [],
                changes: ownAccount ? { status: 'ready', overrides: startRole === 'planner' ? {} : { reviewer: changedReviewer } } : { status: 'unavailable' } } : undefined);
            // A brokered model is reached with the person's sign-in: no Team key is opened or sent for it.
            expect(published).toEqual(retiresAccount || cancelsCaller || refusedSignIn || otherMoved ? [] : unopenedModel || teamSourceNeedsSignIn ? ['pick', 'open']
                : caller === 'Team pick' || reviewerTeam || teamModel === 'direct' ? ['pick', 'open', 'set']
                : caller === 'brokered Team model' || borrowedPool ? ['pick', 'set']
                : teamPick ? ['pick'] : brokerRental ? ['set', 'set'] : ['set']);
        } finally { installHomeGovernanceBoundaries(homes); }
    }, 25_000);

    it('shows why a plain Account cannot pick its Broker-held Claude sign-in on a rental', async () => {
        if (!account) throw new Error('Expected captured Account');
        const captured = account;
        const { Platform } = await import('react-native');
        const { createDesktopSecureStorageBoundary } = await import('@/dev/testkit/mocks/desktopSecureStorage');
        const { CLAUDE_CONNECTED_ACCOUNT_SERVICE } = await import('@happier-dev/plugin-sdk/connected-accounts');
        const { BrokerJobV1Schema, HOME_BROKER_JOBS_PATH_V1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
        const { deriveManagedRestrictedMachineIdV1 } = await import('@happier-dev/protocol/machines/enrollmentV1');
        const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { SESSION_USAGE_LIMIT_WAITS_PATH_V1 } = await import('@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery');
        const { preparePickedSessionConnectedAccount } = await import('@/sync/ops/connectedAccounts/renewLentConnectedAccounts');
        const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
        const { createUiConnectedAccountCredentialPersistence } = await import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence');
        const appConfig = await import('@/sync/runtime/appConfig');
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { value: 'web' });
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        onTestFinished(() => {
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', { value: originalPlatform });
        });
        const homeId = binding.serverIdentityId;
        const wrapping = await createXWingDraft11Recipient(new Uint8Array(32).fill(77));
        const pin = { v: 1 as const, homeId, homeOrigin: new URL('/', captured.endpointUrl).href,
            brokerId: 'private-broker', proofLifetimeMs: 55_000,
            wrappingKey: { keyId: 'test-wrap', publicKey: encodeBase64(wrapping.publicKey, 'base64url') },
            rentalReceiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(76)), 'base64url'),
            callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
        };
        const stored = await TokenStorage.setCredentialsForServerUrl(captured.endpointUrl, { serverId }, captured.credentials);
        expect(stored).toBe(true);
        const installedPin = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
        onTestFinished(() => installedPin.mockRestore());
        const ref = { service: CLAUDE_CONNECTED_ACCOUNT_SERVICE, accountId: 'claude-native' };
        const authenticationModeId = 'native-import';
        const selected = await prepareInstalledBrokerEntry({
            homeId, accountId: captured.accountId, credentials: captured.credentials, isCurrent: () => true, encryptionMode: 'plain',
        }, { ...pin, secret: { configurationValues: {}, credentialValues: { accessToken: 'claude-access' } },
            entry: { entryId: 'a57eb631-7faa-40ec-92ba-75937e0dcaef', entryVersion: 1, authenticationModeId,
                ref, destination: null, settings: {} },
        });
        if (!selected) throw new Error('Expected the plain Account to sign using the installed device');
        const { signedEntry, entryDigest } = selected;
        const persistence = createUiConnectedAccountCredentialPersistence(captured);
        homes.answer(serverId, 'GET /v4/connect/qualified/credential', { body: { ref, authenticationModeId,
            revisionSemantics: 'revisioned', credentialRevision: ownCodex.revision, configurationRevision: null,
            metadata: { kind: 'oauth', secretLocation: 'broker' },
            content: await persistence.content.seal('credential', undefined, { v: 1, signedEntry, entryDigest }),
        } });
        const sessionId = 'plain-rental-session';
        const installationId = 'plain-rental-installation';
        const custodianAccountId = 'rental-owner';
        const managedMachineRef = { homeId, managedId: 'ac65d270-0da8-4734-a083-42598d4bdf73' };
        const machineId = deriveManagedRestrictedMachineIdV1({ ...managedMachineRef, accountId: custodianAccountId, installationId });
        const installationEd25519 = installationKeyPairFixture(new Uint8Array(32).fill(73));
        const installationXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(74));
        const installation = { installationId, accessClass: 'restricted' as const,
            installationMlDsa65PublicKey: encodeBase64(installationEd25519.publicKey, 'base64url'),
            installationXWingPublicKey: encodeBase64(installationXWing.publicKey, 'base64url') };
        const proof = await signGuestComputerFixture({ installation, homeId, machineId, custodianAccountId });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodianAccountId }), managedMachineRef, installationId,
                accessClass: installation.accessClass, installationMlDsa65PublicKey: encodeBase64(installationEd25519.publicKey, 'base64url'),
                access: { custodian: { accountId: custodianAccountId, displayName: 'Rental owner' },
                    role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
            } : null).json(),
        }) });
        const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
        homes.answer(serverId, `GET ${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${sessionId}`, { body: { waits: [], nextCursor: null } });
        homes.answer(serverId, `GET ${grantPath}/lent?project=1`, { body: { lent: null, projectSelection: {
            machineId, installationId, homeId, custodianAccountId, installation: { ...installation, ...proof },
            workspaceRef: null, hasProject: false, accessRestricted: true,
        } } });
        homes.answer(serverId, 'POST ' + HOME_BROKER_JOBS_PATH_V1, { select: body => {
            const job = BrokerJobV1Schema.parse(body);
            expect(job).toMatchObject({ press: { request: { requester: { accountId: captured.accountId }, entries: [{ entryDigest }] } },
                input: { sessionId, machineId, installationId, managedId: managedMachineRef.managedId,
                    installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey } });
            return { status: 409, body: { ok: false, errorCode: 'connected_account_own_machine_required',
                error: 'connected_account_own_machine_required' } };
        } });
        await expect(preparePickedSessionConnectedAccount({
            scope: captured.accountLifetime.scope, pick: { machineId, ref }, sessionId, encryptionMode: 'plain',
        })).resolves.toMatchObject({ ok: false, errorCode: 'connected_account_own_machine_required',
            error: t('session.startFailure.cause.connected_account_own_machine_required') });
        expect(homes.requestsFor(grantPath).filter(({ method }) => method === 'POST')).toHaveLength(0);

        const { readUiRentedSessionSignIns } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
        const { v, homeId: pinnedHomeId, homeOrigin, brokerId, wrappingKey, rentalReceiptPublicKey } = pin;
        installedPin.mockReturnValue({ happierCloudBrokerPin: { v, homeId: pinnedHomeId, homeOrigin, brokerId, wrappingKey, rentalReceiptPublicKey } });
        const brokerRequests = homes.requestsFor(HOME_BROKER_JOBS_PATH_V1).length;
        await expect(readUiRentedSessionSignIns(captured, [ref], {
            kind: 'rental-session-sign-in', managedId: managedMachineRef.managedId, machineId, installationId, sessionId,
            installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey,
        }, undefined)).rejects.toMatchObject({ errorCode: 'broker_operation_unavailable' });
        expect(homes.requestsFor(HOME_BROKER_JOBS_PATH_V1)).toHaveLength(brokerRequests);
    });

    it.each([
        { whose: "another person's", bot: true, memoryDefault: false },
        { whose: "another person's", bot: false, memoryDefault: true },
        { whose: 'their own', bot: false, memoryDefault: false },
    ])('lends a plain Account\'s picked sign-in and Memory choice on $whose Restricted Machine (Bot $bot, Memory default $memoryDefault)', async ({ whose, bot, memoryDefault }) => {
        if (!account) throw new Error('Expected captured Account');
        const guest = account;
        const gitIdentity = { name: 'Guest Commit Author', email: 'guest-author@example.test' };
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7,
            content: { t: 'plain', v: {
                memoryUseInNewBots: bot ? memoryDefault : !memoryDefault,
                memoryUseInNewSessions: bot ? !memoryDefault : memoryDefault,
                scmGitIdentity: gitIdentity,
            } } } });
        await installOwnCodexAccount(guest, 'plain');
        const target = { machineId: 'machine-1', installationId: 'installation-1' };
        const sessionId = 'plain-restricted-session';
        const custodian = { accountId: whose === 'their own' ? guest.accountId : 'custodian', displayName: 'Custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const xWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(74));
        const installationRecipient = { installationId: target.installationId, accessClass: 'restricted' as const,
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), installationXWingPublicKey: encodeBase64(xWing.publicKey, 'base64url') };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === target.machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }), accessClass: 'restricted',
                installationId: target.installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
            } : null).json(),
        }) });
        const renewalRecipient = whose === 'their own' ? installationRecipient : { ...installationRecipient,
            ...await signGuestComputerFixture({ installation: installationRecipient, homeId: binding.serverIdentityId,
                machineId: target.machineId, custodianAccountId: custodian.accountId }) };
        const actionPath = '/v1/actions/session.spawn_new';
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-spawn-proof', installationRecipient, binding: { ...binding, ...target, actionId: 'session.spawn_new',
                requestId: envelope.requestId, target: envelope.target, custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain',
                machineRuntimeDemand: 'required', restrictedTarget: true, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
        } });
        homes.answer(serverId, actionPath, { select: body => {
            // The computer reads which account was picked, never the sign-in itself.
            expect(JSON.stringify(body)).not.toMatch(/own-access|own-refresh/u);
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, actionId: 'session.spawn_new', requestId: envelope.requestId, execution: { ok: true,
                result: { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId } } } };
        } });
        homes.answer(serverId, `POST /v1/access-keys/${sessionId}/${target.machineId}`, { body: { success: true } });
        const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
        homes.answer(serverId, `POST ${grantPath}`, { body: { ok: true, grants: [] } });
        const run = (requestId: string, connectedServices?: typeof ownCodex.selection, roleId?: string) => executeOriginalAccountMachineAction({
            account: guest, actionId: 'session.spawn_new', requestId, authority: 'present_user', machineId: target.machineId,
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey: requestId, executionTarget: { serverId, machineId: target.machineId },
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                ...(bot ? { identity: { bot: { kind: 'bot' } } } : {}),
                ...(requestId === 'own-account-picked' ? { memoryEnabled: !memoryDefault } : {}),
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                ...(connectedServices ? { connectedServices } : {}), ...(roleId ? { roleId } : {}),
            })),
        });
        const subject = { v: 1 as const, kind: 'session' as const, sessionId, ...target,
            credential: { kind: 'connectedService' as const, service: ownCodex.service, accountId: 'own-account' } };
        const lastGrants = async () => {
            const sent = SessionSecretGrantRequestV1Schema.parse(homes.requestsFor(grantPath).filter(({ method }) => method === 'POST').at(-1)?.input);
            if (sent.operation !== 'set') throw new Error('Expected sealed grants');
            return Promise.all(sent.grants.map(async grant => [grant.credential, await openMachineSessionSecretGrantV1({ sessionCipher: null,
                issuer: { homeId: binding.serverIdentityId, accountId: binding.accountId }, grant, ...target, sessionId,
                installationXWingSeed: new Uint8Array(32).fill(74) })]));
        };
        // Nothing is chosen for this Agent yet.
        await expect(run('nothing-picked')).resolves.toMatchObject({ ok: true, result: { sessionId } });
        expect(await lastGrants()).toEqual([]);

        const lent = [[subject.credential, { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: ownCodex.revision,
            payload: { v: 1, values: { accessToken: 'own-access', expiresAtMs: ownCodex.expiry } } }]];
        await expect(run('own-account-picked', ownCodex.selection)).resolves.toMatchObject({ ok: true, result: { sessionId } });
        expect(await lastGrants()).toEqual(lent);
        expect(homes.requestsFor(actionPath).slice(0, 2).map(({ input }) =>
            ExternalActionExecutionAuthorizationRequestV1Schema.parse(input).envelope)).toMatchObject([
            { input: { memoryEnabled: memoryDefault } }, { input: { memoryEnabled: !memoryDefault } },
        ]);

        // Before the stopped Session continues, the sign-in the Home says it has is read and lent again.
        const { renewLentConnectedAccountsInContext } = await import('@/sync/ops/connectedAccounts/renewLentConnectedAccounts');
        homes.answer(serverId, `GET ${grantPath}/lent`, { body: { lent: { homeId: binding.serverIdentityId, custodianAccountId: custodian.accountId,
            subjects: [subject], installation: renewalRecipient } } });
        await renewLentConnectedAccountsInContext(guest, { sessionId, encryptionMode: 'plain', start: null });
        expect(homes.requestsFor(grantPath).filter(({ method }) => method === 'POST')).toHaveLength(3);
        expect(await lastGrants()).toEqual(lent);

        // That computer can't open this Account, so the start brings the Role it names and no other.
        await answerChangedReviewer();
        await expect(run('own-role-picked', ownCodex.selection, 'reviewer')).resolves.toMatchObject({ ok: true, result: { sessionId } });
        const roles = homes.requestsFor(actionPath).map(({ input }) => ExternalActionExecutionAuthorizationRequestV1Schema.parse(input).envelope)
            .map(envelope => envelope.v === 1 ? envelope.startValues?.roles : 'sealed');
        expect(roles).toEqual([undefined, undefined, { changes: { status: 'ready', overrides: { reviewer: changedReviewer } }, own: { status: 'ready', entries: [] }, leftOut: [] }]);

        // Their own Project in that folder comes along with the secrets it names, and only in the sealed grant.
        const projectSubject = { ...subject, credential: { kind: 'startProject' as const } };
        const project = await answerOwnProject(target.machineId, '/tmp', { PROJECT_TOKEN: 'own-project-value', OLD_TOKEN: 'old-project-value' });
        // The app holds the rows it has read until the Home says that one changed.
        const { createUiProjectAccountRowsClient } = await import('@/sync/api/projects/projectAccountRowsClient');
        const hearsOfChange = () => createUiProjectAccountRowsClient(guest).readProjectReference({ serverId: binding.serverIdentityId, projectKey: 'own-project' });
        await hearsOfChange();
        await expect(run('own-project')).resolves.toMatchObject({ ok: true, result: { sessionId } });
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(homes.requestsFor(actionPath).at(-1)?.input);
        expect(envelope).toMatchObject({ v: 1, startValues: { gitIdentity, project: true } });
        expect(await lastGrants()).toEqual([[projectSubject.credential, { kind: 'startProject', project }]]);
        expect(JSON.stringify(homes.requests)).not.toMatch(/own-project-value|old-project-value/u);
        // When the stopped Session continues, what they removed since is gone.
        const { SessionOwnerMetadataV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, sessionId, workspace: { machineId: target.machineId, path: '/tmp' } });
        homes.answer(serverId, `GET ${grantPath}/lent`, { body: { lent: { homeId: binding.serverIdentityId, custodianAccountId: custodian.accountId,
            subjects: [projectSubject], installation: renewalRecipient } } });
        const renewed = await answerOwnProject(target.machineId, '/tmp', { PROJECT_TOKEN: 'changed-project-value' });
        await hearsOfChange();
        const stopped = { sessionId, encryptionMode: 'plain' as const, start: { kind: 'owner' as const, ownerMetadata, ownerMetadataEnvelope: { t: 'plain' as const, v: ownerMetadata } } };
        await renewLentConnectedAccountsInContext(guest, stopped);
        expect(await lastGrants()).toEqual([[projectSubject.credential, { kind: 'startProject', project: renewed }]]);
        // A secret that can't be read just now leaves what is there. One that isn't theirs any more goes, unless the computer is.
        const sentGrants = () => homes.requestsFor(grantPath).filter(({ method }) => method === 'POST').length;
        const sentBefore = sentGrants();
        await answerOwnProject(target.machineId, '/tmp', { PROJECT_TOKEN: 'newer-project-value' });
        homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { status: 503, body: { error: 'unavailable' } });
        await hearsOfChange();
        await renewLentConnectedAccountsInContext(guest, stopped);
        expect(sentGrants()).toBe(sentBefore);
        const sharedSecret = await answerOwnProject(target.machineId, '/tmp', { PROJECT_TOKEN: 'somebody-elses-value' }, undefined, 'recipient');
        await hearsOfChange();
        await renewLentConnectedAccountsInContext(guest, stopped);
        expect(await lastGrants()).toEqual([[projectSubject.credential, { kind: 'startProject', project: whose === 'their own' ? sharedSecret : { rows: sharedSecret.rows } }]]);
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        await hearsOfChange();
        await renewLentConnectedAccountsInContext(guest, { sessionId, encryptionMode: 'plain', start: { kind: 'owner', ownerMetadata, ownerMetadataEnvelope: { t: 'plain', v: ownerMetadata } } });
        expect(await lastGrants()).toEqual([[projectSubject.credential, { kind: 'startProject', project: { rows: { workspaceRefs: [] } } }]]);

        // The account chosen on the Agent's page counts for a start that names none: that computer can't read the choice.
        const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
        const { getBundledAgentDeclaration } = await import('@/agents/catalog/catalog');
        const codex = getBundledAgentDeclaration('codex')!;
        homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'present', revision: 1,
            content: sealConnectedAccountCatalogContentV1({ mode: 'plain', material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain' }), record: { key: 'purposes', value: { v: 1, bindings: [{
                target: { kind: 'account', account: { service: ownCodex.service, accountId: 'own-account' } },
                purpose: { consumer: codex.identity, purpose: codex.connectedAccounts![0]!.purpose } }] } } }) } });
        await expect(run('saved-default')).resolves.toMatchObject({ ok: true, result: { sessionId } });
        expect(await lastGrants()).toEqual(lent);
        expect(homes.requestsFor(actionPath).at(-1)?.input).toMatchObject({ envelope: { input: { connectedServices: ownCodex.selection } } });
    });

    it.each([
        ['unsigned Full', 'choose Project'],
        ['unsigned Restricted', 'choose Project'],
        ['unsigned Restricted', 'pick account'],
        ['unsigned Restricted', 'renew account'],
        ['wrong Full signature', 'choose Project'],
    ] as const)(
        'delivers guest Session grants to the named computer (%s, %s)', async (owner, operation) => {
            if (!account) throw new Error('Expected captured Account');
            const scope = { serverId, accountId: account.accountId };
            const sessionId = 'guest-session-project-picker';
            const target = { machineId: 'other-machine', installationId: 'other-installation' };
            const homeId = binding.serverIdentityId;
            const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
            const seed = new Uint8Array(32).fill(74);
            const xWing = await createXWingDraft11Recipient(seed);
            const keys = {
                ...installationRecipientAnswerFixture(installationKeyPairFixture(), target.installationId),
                installationXWingPublicKey: encodeBase64(xWing.publicKey, 'base64url'),
            };
            const scopeForProof = { installation: keys, homeId, machineId: target.machineId, custodianAccountId: 'computer-owner' };
            const { custodianRecipient } = await signGuestComputerFixture(scopeForProof);
            const installation = { ...keys, custodianRecipient, accessClass: owner === 'unsigned Restricted' ? 'restricted' : 'full',
                ...(owner === 'wrong Full signature' ? { installationBinding: (await signGuestComputerFixture(scopeForProof)).installationBinding } : {}),
            };
            homes.answer(serverId, `GET ${grantPath}/lent?project=1`, { body: { lent: null, projectSelection: {
                ...target, homeId, installation, custodianAccountId: 'computer-owner',
                accessRestricted: true, hasProject: false, workspaceRef: null,
            } } });
            homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: {
                session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }),
            } });
            homes.answer(serverId, `POST ${grantPath}`, { body: { ok: true, grants: [] } });
            const expected = await answerOwnProject(target.machineId, '/tmp', { PROJECT_TOKEN: 'guest-project-value' });
            const { setSessionProjectSelection } = await import('@/sync/ops/connectedAccounts/sessionProjectSelection');
            const project = { serverId: homeId, projectKey: 'own-project' };
            if (operation === 'choose Project') {
                await expect(setSessionProjectSelection({ scope, sessionId, project })).resolves.toBe(owner !== 'wrong Full signature');
            } else {
                await installOwnCodexAccount(account, 'plain');
                const ref = { service: ownCodex.service, accountId: 'own-account' };
                const { preparePickedSessionConnectedAccount, renewLentConnectedAccountsInContext } =
                    await import('@/sync/ops/connectedAccounts/renewLentConnectedAccounts');
                const session = { sessionId, encryptionMode: 'plain' as const };
                if (operation === 'pick account') {
                    const { SESSION_USAGE_LIMIT_WAITS_PATH_V1 } =
                        await import('@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery');
                    homes.answer(serverId, `GET ${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${sessionId}`,
                        { body: { waits: [], nextCursor: null } });
                    await expect(preparePickedSessionConnectedAccount({ scope, ...session, pick: { machineId: target.machineId, ref } }))
                        .resolves.toBeUndefined();
                } else {
                    homes.answer(serverId, `GET ${grantPath}/lent`, { body: { lent: { homeId, installation, custodianAccountId: 'computer-owner',
                        subjects: [{ v: 1, kind: 'session', sessionId, ...target, credential: { kind: 'connectedService', ...ref } }],
                    } } });
                    await renewLentConnectedAccountsInContext(account, session);
                }
            }
            if (owner === 'wrong Full signature') {
                const { renewLentConnectedAccountsInContext } = await import('@/sync/ops/connectedAccounts/renewLentConnectedAccounts');
                homes.answer(serverId, `GET ${grantPath}/lent`, { body: { lent: { homeId, installation, custodianAccountId: 'computer-owner',
                    subjects: [{ v: 1, kind: 'session', sessionId, ...target,
                        credential: { kind: 'startProject', workspaceRef: { kind: 'workspace-ref', serverId: homeId, id: 'guest-workspace' } } }],
                } } });
                await expect(renewLentConnectedAccountsInContext(account, { sessionId, encryptionMode: 'plain' })).resolves.toMatchObject({
                    ok: false, errorCode: 'target_unavailable', failureCause: { errorCode: 'machine_key_changed' }, effectAttempted: false,
                });
            }
            const writes = homes.requestsFor(grantPath).filter(({ method }) => method === 'POST');
            if (owner === 'wrong Full signature') {
                expect(writes).toHaveLength(0);
                return;
            }
            expect(writes).toHaveLength(1);
            const body = SessionSecretGrantRequestV1Schema.parse(writes[0]?.input);
            if (body.operation !== 'set' || !body.grants[0]) throw new Error('Expected a sealed grant');
            const opened = await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer: { homeId, accountId: scope.accountId },
                grant: body.grants[0], ...target, sessionId, installationXWingSeed: seed });
            if (operation === 'choose Project') expect(opened).toEqual({ kind: 'startProject', project: expected });
            else {
                expect(body.connectedAccountPick).toBe(operation === 'pick account' ? true : undefined);
                expect(opened).toMatchObject({ kind: 'connectedService', payload: { values: { accessToken: 'own-access' } } });
            }
        });

    it.each(['with a helper account', 'before account names load', 'without a helper account', 'with Ask First for helpers'] as const)(
        'answers for helpers in a plain Account’s start on another person’s Restricted Machine %s', async choice => {
        // The App shows this Home, so it can ask the computer which Agents it has.
        account?.dispose();
        serverId = await homes.addHome({ name: 'Plain guest Home', serverUrl: 'https://plain-guest.test',
            serverIdentityId: binding.serverIdentityId, accountId: binding.accountId, currentAccount: true });
        const guest = account = await captureLazyActionAccountContext(serverId);
        const cold = choice === 'before account names load';
        const lends = choice === 'with a helper account' || cold;
        const [{ primeServerFeaturesSnapshot }, { clearDaemonMergedProjectionCacheForTests }, { sealConnectedAccountCatalogContentV1 },
            { CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, sealConnectedPresentationContentV1,
                sealConnectedAcknowledgementsContentV1 }] = await Promise.all([
            import('@/sync/api/capabilities/serverFeaturesClient'), import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs'),
            import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1'),
            import('@happier-dev/protocol/connect/connectedAccountPresentationRowsV1')]);
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'plain', v: { actionsSettingsV1: { v: 1, actions:
            choice === 'with Ask First for helpers' ? { [EXECUTION_RUN_START_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } } : {} } } } } });
        await installOwnCodexAccount(guest, 'plain');
        const agents = { opencode: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, codex: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const [lead, helper] = [agents.opencode, agents.codex].map(identity => buildBackendTargetKeyV2({ kind: 'agent', identity }));
        const helperRef = { service: ownCodex.service, accountId: 'own-account' };
        const target = { machineId: 'machine-1', installationId: 'installation-1' };
        const sessionId = 'plain-helper-session';
        const custodian = { accountId: 'custodian', displayName: 'Custodian' };
        const homeId = binding.serverIdentityId;
        const plain = { mode: 'plain' as const, material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain' }) };
        homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'present', revision: 1,
            content: sealConnectedAccountCatalogContentV1({ ...plain, record: { key: 'purposes', value: { v: 1, bindings: lends
                ? [{ purpose: { consumer: agents.codex, purpose: 'primary' }, target: { kind: 'account', account: helperRef } }] : [] } } }) } });
        homes.answer(serverId, 'GET /v1/account/profile', { body: { id: guest.accountId, connectedAccountsV4: [{ ref: helperRef, status: 'connected',
            authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: ownCodex.revision, configurationReady: false,
            configurationRevision: null, kind: 'oauth', expiresAt: Number(ownCodex.expiry), scopes: [] }] } });
        homes.answer(serverId, `GET ${CONNECTED_PRESENTATION_ROWS_ROUTE_V1}`, { body: cold ? { status: 'absent' } : { status: 'present', revision: 1,
            content: sealConnectedPresentationContentV1({ ...plain, record: { v: 1, entries: [
                { v: 1, subject: { kind: 'account', account: helperRef }, label: 'Guest Codex Work' }] } }) } });
        homes.answer(serverId, `GET ${CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1,
            content: sealConnectedAcknowledgementsContentV1({ ...plain, record: { v: 1, entries: [] } }) } });
        if (cold) {
            homes.answer(serverId, `POST ${CONNECTED_PRESENTATION_ROWS_ROUTE_V1}`, { body: { status: 'updated', revision: 1, cursor: 1 } });
        }
        const features = createRootLayoutFeaturesResponse({ features: { machines: { enabled: true, sessionHelperAccountLoans: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: homeId } } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => event !== SOCKET_RPC_EVENTS.CALL ? { ok: true } : {
                ok: true, result: { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {
                    opencode: { id: 'opencode', identity: agents.opencode }, codex: { id: 'codex', identity: agents.codex } } } } });
        }, { serverUrl: guest.endpointUrl, token: guest.credentials.token });
        retirePresentationNotice();
        onTestFinished(() => { socketBoundary.dispose(); clearDaemonMergedProjectionCacheForTests(); retirePresentationNotice(); });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        homes.answer(serverId, 'POST /v1/kv', { body: { success: true, results: [{ key: requesterMachineNoticeKey(target.machineId), version: 0 }] } });

        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const xWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(74));
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === target.machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }), accessClass: 'restricted',
                installationId: target.installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                operationProtocolCapabilities: { sessionHelperAccountLoans: { protocolVersions: [1] } },
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
            } : null).json(),
        }) });
        const actionPath = '/v1/actions/session.spawn_new';
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-spawn-proof', installationRecipient: { installationId: target.installationId, accessClass: 'restricted',
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), installationXWingPublicKey: encodeBase64(xWing.publicKey, 'base64url') },
            binding: { ...binding, ...target, actionId: 'session.spawn_new', requestId: envelope.requestId, target: envelope.target,
                custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain', machineRuntimeDemand: 'required', restrictedTarget: true,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
        } });
        homes.answer(serverId, actionPath, { select: body => {
            // The start names the helper's account, never its sign-in.
            expect(JSON.stringify(body)).not.toMatch(/own-access|own-refresh/u);
            return { body: { v: 1, actionId: 'session.spawn_new', requestId: ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope.requestId,
                execution: { ok: true, result: { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId } } } };
        } });
        homes.answer(serverId, `POST /v1/access-keys/${sessionId}/${target.machineId}`, { body: { success: true } });
        const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
        homes.answer(serverId, `POST ${grantPath}`, { body: { ok: true, grants: [] } });

        await expect(executeOriginalAccountMachineAction({
            account: guest, actionId: 'session.spawn_new', requestId: 'plain-helper-start', authority: 'present_user', machineId: target.machineId,
            invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey: 'plain-helper-start', executionTarget: { serverId, machineId: target.machineId },
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default', agentTarget: { kind: 'agent', identity: agents.opencode },
            })),
        })).resolves.toMatchObject({ ok: true, result: { sessionId } });

        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(homes.requestsFor(actionPath).at(-1)?.input);
        if (envelope.v !== 1) throw new Error('Expected the readable start');
        const { sessionHelperAdmissionV1, accountMode, defaultsByAgentTargetKey } = envelope.startValues ?? {};
        const sent = homes.requestsFor(grantPath).map(({ input }) => SessionSecretGrantRequestV1Schema.parse(input)).at(-1);
        if (sent?.operation !== 'set') throw new Error('Expected sealed grants');
        if (choice === 'with Ask First for helpers') {
            expect({ sessionHelperAdmissionV1, accountMode, defaultsByAgentTargetKey }).toEqual({});
        } else {
            expect(accountMode).toBe('plain');
            expect(new Set(sessionHelperAdmissionV1?.agentTargetKeys)).toEqual(new Set([lead, helper]));
            expect(Object.keys(defaultsByAgentTargetKey ?? {})).toEqual(lends ? [helper] : []);
        }
        const notices = homes.requests.filter(({ method, path }) => method === 'POST' && path === '/v1/kv');
        if (!lends) {
            expect(sent.grants).toEqual([]);
            expect(notices).toEqual([]);
            return;
        }
        expect(sent.optionalConnectedAccounts).toEqual([helperRef]);
        expect(sent.grants.map(({ credential }) => credential)).toEqual([{ kind: 'connectedService', ...helperRef }]);
        await expect(openMachineSessionSecretGrantV1({ sessionCipher: null, issuer: { homeId, accountId: binding.accountId }, grant: sent.grants[0]!,
            ...target, sessionId, installationXWingSeed: new Uint8Array(32).fill(74) })).resolves.toMatchObject({
            kind: 'connectedService', payload: { values: { accessToken: 'own-access' } } });
        // The person is told which account goes along before the start leaves.
        expect(notices).toHaveLength(1);
        expect(homes.requests.indexOf(notices[0]!)).toBeLessThan(homes.requests.findIndex(({ path }) => path === actionPath));
        expect(readPresentationNotice()).toMatchObject({ message: cold ? expect.any(String) : expect.stringContaining('Guest Codex Work') });
    });

    it('opens a Team’s directly shared model for a plain Account’s Session on another person’s Restricted Machine', async () => {
        if (!account) throw new Error('Expected captured Account');
        const guest = account;
        const { computeTeamCredentialSourceMemberKeyV1 } = await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'plain', v: {} } } });
        const target = { machineId: 'machine-1', installationId: 'installation-1' };
        const sessionId = 'plain-team-model-session';
        const custodian = { accountId: 'custodian', displayName: 'Custodian' };
        const homeId = binding.serverIdentityId;
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const xWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(74));
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === target.machineId ? {
                ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }), accessClass: 'restricted',
                installationId: target.installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
            } : null).json(),
        }) });
        const actionPath = '/v1/actions/session.spawn_new';
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-spawn-proof', installationRecipient: { installationId: target.installationId, accessClass: 'restricted',
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), installationXWingPublicKey: encodeBase64(xWing.publicKey, 'base64url') },
            binding: { ...binding, ...target, actionId: 'session.spawn_new', requestId: envelope.requestId, target: envelope.target,
                custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain', machineRuntimeDemand: 'required', restrictedTarget: true,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
        } });
        homes.answer(serverId, actionPath, { select: body => ({ body: { v: 1, actionId: 'session.spawn_new',
            requestId: ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope.requestId, execution: { ok: true,
                result: { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId } } } }) });
        homes.answer(serverId, `POST /v1/access-keys/${sessionId}/${target.machineId}`, { body: { success: true } });
        const payload = { v: 1 as const, domain: 'happier.team-credential-direct-material' as const, homeServerIdentityId: homeId, teamId: 'team',
            resourceId: 'team-resource', resourceRevision: 5, recipientAccountId: binding.accountId,
            sourceMember: { kind: 'connected_account' as const, service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, connectedAccountId: 'team-account' },
            sourceVersion: 'source-version', material: { kind: 'qualified_connected_account' as const,
                credential: { v: 1 as const, values: { accessToken: 'team-value' } }, configuration: null, authenticationModeId: 'chatgpt' } };
        homes.answer(serverId, 'POST /v2/teams/team/credential-resources/team-resource/direct-material', { body: { status: 'ready', recipientMode: 'plain',
            stored: { t: 'plain', v: payload }, expected: { homeServerIdentityId: homeId, teamId: 'team', resourceId: 'team-resource', resourceRevision: 5,
                recipientAccountId: binding.accountId, sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(payload.sourceMember), sourceVersion: 'source-version' } } });
        const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
        homes.answer(serverId, `POST ${grantPath}`, { body: { ok: true, grants: [] } });

        const start = (creationKey: string, secret?: Readonly<{ ref: string; revision: number }>) => executeOriginalAccountMachineAction({
            account: guest, actionId: 'session.spawn_new', requestId: creationKey, authority: 'present_user', machineId: target.machineId,
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey, executionTarget: { serverId, machineId: target.machineId },
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                ...(secret ? { secretReferenceOverlay: { v: 1, bindings: { START_TOKEN: secret } } } : {
                modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: 'team', resourceId: 'team-resource',
                    expectedResourceRevision: 5, deliveryMode: 'direct', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' } } }),
            })),
        });
        await expect(start('plain-team-model')).resolves.toMatchObject({ ok: true, result: { sessionId } });

        const sent = homes.requestsFor(grantPath).map(({ input }) => SessionSecretGrantRequestV1Schema.parse(input));
        expect(sent.map(({ operation }) => operation)).toEqual(['pick', 'set']);
        const grants = sent[1]?.operation === 'set' ? sent[1].grants : [];
        expect(grants.map(({ credential }) => credential)).toEqual([
            { kind: 'teamCredential', teamId: 'team', resourceId: 'team-resource', resourceRevision: 5 }]);
        await expect(openMachineSessionSecretGrantV1({ sessionCipher: null, issuer: { homeId, accountId: binding.accountId }, grant: grants[0]!,
            ...target, sessionId, installationXWingSeed: new Uint8Array(32).fill(74) })).resolves.toEqual({ kind: 'teamCredential', payload });

        // A refusal ends this start with its cause. Only a lost answer leaves it unconfirmed.
        homes.answer(serverId, `POST ${grantPath}`, { select: body => SessionSecretGrantRequestV1Schema.parse(body).operation === 'pick'
            ? { body: { ok: true, grants: [] } } : { status: 403, body: { ok: false, error: 'machine_unavailable' } } });
        const refused = await start('refused-team-model');
        expect(refused).toMatchObject({ ok: false, errorCode: 'machine_unavailable', effectAttempted: true, details: { sessionId } });
        if (!refused || refused.ok) throw new Error('Expected the refused start');
        const { resolveSessionSpawnNewActionFailureMessage } = await import('@/sync/ops/actions/sessionSpawnFailurePresentation');
        expect(resolveSessionSpawnNewActionFailureMessage(refused)).toContain(t('session.startFailure.sessionCreated'));
        homes.answer(serverId, `POST ${grantPath}`, { status: 502, body: { error: 'bad_gateway' } });
        await expect(start('lost-team-model')).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });

        // A Saved Secret that got no answer may still be usable. One that changed is not.
        homes.answer(serverId, `POST ${grantPath}`, { body: { ok: true, grants: [] } });
        const secret = { ref: formatSharedSavedSecretRefV1('start-secret'), revision: 2 };
        const materials = 'GET /v1/account/saved-secrets/resources/materials';
        for (const [name, answer, errorCode] of [
            ['dropped', { select: () => { throw new TypeError('Failed to fetch'); } }, 'outcome_unknown'],
            ['unavailable', { status: 503, body: { error: 'unavailable' } }, 'outcome_unknown'],
            ['gone', { body: { resources: [] } }, 'grant_invalid'],
        ] as const) {
            homes.answer(serverId, materials, answer);
            await expect(start(`secret-${name}`, secret), name).resolves.toMatchObject({ ok: false, errorCode });
        }
    });

    it.each([
        { accountScopedWriteV2At: null, saved: 'allowed' },
        { accountScopedWriteV2At: 1, saved: 'allowed' },
        { accountScopedWriteV2At: 1, saved: 'ask' },
        { accountScopedWriteV2At: 1, saved: 'off' },
    ] as const)('admits encrypted foreign Resume under the policy saved at the Home (switch $accountScopedWriteV2At, $saved)', async ({
        accountScopedWriteV2At, saved,
    }) => {
        if (!account) throw new Error('Expected captured Account');
        const { deriveRecoveryContentKey } = await import('@/auth/storage/tokenStorage');
        const secret = new Uint8Array(32).fill(71);
        const accountMaterial = { type: 'dataKey' as const, machineKey: decodeBase64(deriveRecoveryContentKey(secret).machineKey) };
        const captured = await captureEncryptedActionHome(secret, accountScopedWriteV2At);
        const machineId = 'machine-1';
        const installationId = 'guest-resume-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const root = { ...binding, actionId: 'session.open' as const, requestId: 'guest-encrypted-resume' };
        const path = `/v1/actions/${root.actionId}`;
        // This device still holds the older Direct choice; the Home has the newer saved one.
        await homes.setActionPolicy(serverId, 'session.open', 'ui', 'allowed');
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const savedSettingsVersion = 7;
        homes.answer(serverId, '/v2/account/settings', { body: { version: savedSettingsVersion, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                payload: { actionsSettingsV1: { v: 1, actions: { 'session.open': {
                    ...(saved === 'ask' ? { approvalRequiredSurfaces: ['ui'] } : {}),
                    ...(saved === 'off' ? { disabledSurfaces: ['ui'] } : {}),
                } } } } }) } } });
        homes.answer(serverId, `${path}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'resume-proof', installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: { ...root, machineId, installationId,
                custodianAccountId: custodian.accountId, accountEncryptionMode: 'e2ee', admittedMachineRole: 'use',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
            } } };
        } });
        const result = { status: 'opened', sessionId: 'guest-session' };
        const guest: { credentials?: ReturnType<typeof openExternalActionRequesterAccountContextV1> } = {};
        homes.answer(serverId, path, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const received = openExternalActionRequesterAccountContextV1({ authorization: executionAuthorization,
                includeInvocation: true, purpose: { kind: 'external_action' }, machineId, installationId, serverIdentityId: binding.serverIdentityId,
                installationXWing: installationXWingFixture(installation.secretKey) });
            guest.credentials = received?.credentials;
            if (!received || !executionAuthorization) throw new Error('Expected the signed execution authorization');
            const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
            const invocationMaterial = openExternalActionInvocationTransportKeyV1({ authorization: executionAuthorization,
                machineId, installationId, serverIdentityId: binding.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) });
            // Upgraded or not, the Account's own key neither travels nor opens the request.
            expect(received.invocation?.requesterPolicy).toEqual({ actionId: root.actionId, requestId: root.requestId,
                approvalRequired: saved === 'ask',
                actionChoices: expect.objectContaining({ settingsVersion: savedSettingsVersion }) });
            expect(openExternalActionRequestV2({ envelope: request, binding: root, material: accountMaterial,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).toBeNull();
            if (!invocationMaterial) throw new Error('Expected the one-request key');
            const material = invocationMaterial;
            const opened = openExternalActionRequestV2({ envelope: request, binding: root, material,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            if (!opened) return { status: 400, body: { error: 'invalid_encrypted_envelope', requestId: request.requestId } };
            expect(opened.input).toEqual({ sessionId: result.sessionId, intent: 'resume' });
            return { body: prepareExternalActionResponseV2({ request,
                binding: root, executedMachineId: machineId, material,
                randomBytes: getRandomBytes, execution: { ok: true, result } }).response };
        } });
        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input: { sessionId: result.sessionId, intent: 'resume' }, authority: 'present_user',
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
        });
        if (saved === 'off') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            expect(homes.requestsFor(path)).toHaveLength(0);
            expect(homes.requestsFor(`${path}/execution-authorization`)).toHaveLength(0);
            return;
        }
        // The guest Machine can seal this person's Ask only to their own Account key, which it can't derive.
        const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(secret)));
        expect(Object.keys(guest.credentials ?? {}).sort()).toEqual(['accountXWingPublicKey', 'token']);
        expect(guest.credentials?.accountXWingPublicKey).toBe(accountXWingPublicKey);
        expect(dispatched, JSON.stringify(dispatched)).toEqual({ ok: true, result });
    });

    it.each(['full', 'full after a new recovery key', 'full with a Project', 'full with a Project that can’t be read', 'only a Project', 'only a Project with no saved placement', 'only a Project whose placement can’t be read', 'only their sign-in', 'nothing lent', 'a previous start without a computer key', 'the same computer with a different key', 'unverified computer', 'an account the start doesn’t name',
        'a computer the start doesn’t name', 'another Session’s start', 'a start without accounts', 'no readable start', 'an unsealed start',
        'a Session key from elsewhere', 'a Home that calls the Session plain', 'a changed secret', 'a changed secret beside one that was deleted', 'a changed secret the start didn’t send', 'a changed secret of a start on another computer',
        'a changed secret of a start before Happier was installed again there', 'a changed secret of a start without a list', 'a changed secret, with a Session key from elsewhere', 'a changed secret that belongs to somebody else'] as const)('seals again the sign-ins a stopped Session on another person’s Machine already has (%s)', async kind => {
        const { renewLentConnectedAccountsInContext } = await import('@/sync/ops/connectedAccounts/renewLentConnectedAccounts');
        const requesterSecret = new Uint8Array(32).fill(71);
        const differentKey = kind === 'the same computer with a different key';
        const asksSecret = kind.startsWith('a changed secret') || differentKey;
        const batch = kind === 'a changed secret beside one that was deleted';
        const renewsSecret = kind === 'a changed secret' || batch;
        const renewsAccount = kind.startsWith('full');
        const failedPlacement = kind === 'only a Project whose placement can’t be read';
        const renewsProject = kind === 'full with a Project' || kind === 'only a Project' || kind === 'only a Project with no saved placement';
        const renewsSignIn = kind === 'only their sign-in';
        const renews = renewsAccount || renewsProject || renewsSignIn || renewsSecret;
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { createRotatedRecoveryAccountFixture } = await import('@/dev/testkit/fixtures/rotatedRecoveryAccount');
        const { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } = await import('@happier-dev/protocol/auth/accountRecoveryRotation');
        const replaced = kind === 'full after a new recovery key' ? await createRotatedRecoveryAccountFixture({ homeId: binding.serverIdentityId,
            accountId: binding.accountId, previousSecret: requesterSecret, currentSecret: new Uint8Array(32).fill(77) }) : undefined;
        const captured = await captureEncryptedActionHome(requesterSecret, replaced ? 1 : null, replaced ? {
            contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(77)), recoveryLocator: replaced.locator,
            signingKeyFingerprint: replaced.currentness.signingKeyFingerprint, fingerprint: replaced.currentness.rotatedContentKeyFingerprint } : undefined);
        if (replaced) homes.answer(serverId, `POST ${ACCOUNT_RECOVERY_HISTORY_PATH_V1}`, { body: replaced.historyResponse });
        await installOwnCodexAccount(captured);
        const homeId = binding.serverIdentityId;
        const installationXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(74));
        const sessionId = 'session-with-lent-account';
        const target = { machineId: 'machine-1', installationId: 'full-installation' };
        const subject = { v: 1 as const, kind: 'session' as const, sessionId, ...target,
            credential: { kind: 'connectedService' as const, service: ownCodex.service,
                accountId: kind === 'an account the start doesn’t name' ? 'other-account' : 'own-account' } };
        const projectSubject = { ...subject, credential: { kind: 'startProject' as const } };
        const signInSubject = { ...subject, credential: { kind: 'requesterSignIn' as const } };
        const signInPath = '/v1/account/sign-ins/other-computer';
        const computerToken = createAccountTokenForTests(binding.accountId, { currentAccount: true, signInId: 'sign-in-for-this-computer' });
        homes.answer(serverId, `POST ${signInPath}`, { body: { token: computerToken } });
        const offersSignIn = differentKey || renewsSignIn || kind === 'no readable start' || kind === 'an unsealed start' || kind === 'a Home that calls the Session plain';
        // The Home names the revision the start sent; the one saved now is newer.
        const secretSubject = { ...subject, credential: { kind: 'savedSecret' as const, resourceId: 'own-tool-key', resourceRevision: 1 } };
        const deletedSecretSubject = { ...secretSubject, credential: { ...secretSubject.credential, resourceId: 'deleted-tool-key' } };
        const materialPath = batch
            ? '/v1/account/saved-secrets/resources/materials?resourceIds=own-tool-key&resourceIds=deleted-tool-key'
            : '/v1/account/saved-secrets/resources/materials?resourceId=own-tool-key';
        if (asksSecret) homes.answer(serverId, materialPath, {
            body: { resources: [{ resourceId: 'own-tool-key', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Tool key', kind: 'apiKey', value: 'own-tool-value' } },
                entry: { ref: 'happier:shared-secret:v1:own-tool-key', source: 'shared_resource', name: 'Tool key', kind: 'apiKey', revision: 2, materialStatus: 'ready',
                    ...(kind === 'a changed secret that belongs to somebody else' ? { relationship: 'recipient', ownerAccountId: 'other-owner' } : { relationship: 'owner' }),
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] } });
        const project = renewsProject || differentKey || failedPlacement
            ? await answerOwnProject(target.machineId, '/work', { PROJECT_TOKEN: 'own-project-value' }, requesterSecret) : undefined;
        if (project) {
            const executionSettings = await answerProjectServicePlacement(requesterSecret, failedPlacement ? 'unavailable'
                : kind === 'only a Project with no saved placement' ? 'none' : 'saved');
            if (renewsProject) project.rows.setups[0]!.value = { executionSettings };
        }
        const path = `/v1/sessions/${sessionId}/machine-secret-grants`;
        homes.answer(serverId, `GET ${path}/lent`, { body: { lent: kind === 'nothing lent' ? null : { homeId, custodianAccountId: 'custodian',
            subjects: [...(kind.startsWith('only a Project') || asksSecret && !differentKey || renewsSignIn ? [] : [subject]), ...(asksSecret ? [secretSubject] : []), ...(batch ? [deletedSecretSubject] : []), ...(kind.includes('Project') || differentKey ? [projectSubject] : []),
                ...(offersSignIn ? [signInSubject] : [])],
            installation: { installationId: target.installationId, accessClass: kind === 'unverified computer' ? 'restricted' : 'full',
                installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(73)).publicKey, 'base64url'),
                installationXWingPublicKey: encodeBase64(installationXWing.publicKey, 'base64url') } } } });
        homes.answer(serverId, `POST ${path}`, { body: { ok: true, grants: [] } });
        const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const sessionDataKey = new Uint8Array(32).fill(76);
        const { SessionOwnerMetadataV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const startComputer = differentKey ? await createXWingDraft11Recipient(new Uint8Array(32).fill(75)) : installationXWing;
        const { nameSessionInOwnerMetadataV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
            ...nameSessionInOwnerMetadataV1(kind === 'another Session’s start' ? 'another-session' : sessionId, sessionDataKey),
            workspace: { machineId: kind === 'a computer the start doesn’t name' ? 'machine-2' : target.machineId, path: '/work' },
            ...(kind === 'a changed secret of a start without a list' ? {} : { sentSecrets: {
                machineId: kind === 'a changed secret of a start on another computer' || kind === 'a computer the start doesn’t name' ? 'machine-2' : target.machineId,
                installationId: kind === 'a changed secret of a start before Happier was installed again there' ? 'earlier-installation' : target.installationId,
                ...(kind === 'a previous start without a computer key' ? {} : { installationXWingPublicKey: encodeBase64(startComputer.publicKey, 'base64url') }),
                resourceIds: asksSecret ? [kind === 'a changed secret the start didn’t send' ? 'other-key' : 'own-tool-key', ...(batch ? ['deleted-tool-key'] : [])] : [] } }),
            ...(kind === 'a start without accounts' || kind.startsWith('only a Project') ? {} : { connectedServices: { connectedServices: ownCodex.selection } }) });
        const sealedStart = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: sessionDataKey }, ownerMetadata, randomBytes: getRandomBytes });
        const dataEncryptionKey = encodeBase64(kind.endsWith('a Session key from elsewhere')
            ? sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', recipientPublicKey: nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(requesterSecret)).publicKey,
                purpose: 'session', dataKey: sessionDataKey, randomBytes: getRandomBytes })
            : sealEncryptedDataKeyEnvelopeV1({ suite: 'self', contentRoot: deriveAccountContentRootV2(requesterSecret), purpose: 'session',
                dataKey: sessionDataKey, randomBytes: getRandomBytes }));
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session: { ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: false }),
            encryptionMode: 'e2ee', metadata: 'sealed', agentState: null,
            ownerMetadata: sealedStart, dataEncryptionKey } } });
        const calledPlain = kind === 'a Home that calls the Session plain';
        await renewLentConnectedAccountsInContext(captured, { sessionId, encryptionMode: calledPlain ? 'plain' : 'e2ee', start: calledPlain || kind === 'no readable start' ? null
            : { kind: 'owner', ownerMetadata, ownerMetadataEnvelope: kind === 'an unsealed start' ? { t: 'plain', v: ownerMetadata } : sealedStart } });
        const renewals = homes.requestsFor(path).filter(({ method }) => method === 'POST');
        if (!renews) {
            expect(renewals).toHaveLength(0);
            expect(homes.requestsFor(signInPath)).toEqual([]);
            if (differentKey) expect(homes.requestsFor(PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/list')).toEqual([]);
            // What the person's own record doesn't name isn't even read.
            expect(homes.requests.filter(({ path: read }) => read.startsWith('/v4/connect/')
                || read.startsWith('/v1/account/saved-secrets/') && !failedPlacement && kind !== 'a changed secret that belongs to somebody else' && kind !== 'a changed secret, with a Session key from elsewhere').map(({ path: read }) => read)).toEqual([]);
            return;
        }
        const renewal = SessionSecretGrantRequestV1Schema.parse(renewals[0]?.input);
        if (renewal.operation !== 'set') throw new Error('Expected a renewal');
        expect(renewal).toMatchObject({ sessionId, ...target, grants: [...(renewsAccount ? [subject] : []),
            ...(renewsSecret ? [{ ...secretSubject, credential: { ...secretSubject.credential, resourceRevision: 2 } }] : []), ...(renewsProject ? [projectSubject] : []), ...(renewsSignIn ? [signInSubject] : [])] });
        expect(renewal.requesterSignInId).toBe(renewsSignIn ? 'sign-in-for-this-computer' : undefined);
        expect(JSON.stringify(renewal)).not.toMatch(/own-access|own-project-value|own-tool-value/u);
        expect(JSON.stringify(renewal)).not.toContain(computerToken);
        const open = (sessionCipher: ReturnType<typeof createSessionDataKeyCipher> | null, grant = renewal.grants[0]!) => openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: binding.accountId }, grant, sessionCipher,
            ...target, sessionId, installationXWingSeed: new Uint8Array(32).fill(74) });
        // The Session's own key is the second lock: the computer that runs the Session has it.
        await expect(open(null)).resolves.toBeNull();
        expect(homes.requestsFor(signInPath).map(({ input }) => input)).toEqual(renewsSignIn ? [{ machineId: target.machineId }] : []);
        if (renewsSignIn) await expect(open(createSessionDataKeyCipher(sessionDataKey))).resolves.toEqual({ kind: 'requesterSignIn',
            credentials: { token: computerToken, accountXWingPublicKey: expect.any(String) } });
        if (renewsProject) await expect(open(createSessionDataKeyCipher(sessionDataKey), renewal.grants.at(-1))).resolves.toEqual({ kind: 'startProject', project });
        if (renewsSecret) await expect(open(createSessionDataKeyCipher(sessionDataKey))).resolves.toEqual({ kind: 'savedSecret', value: 'own-tool-value' });
        if (batch) expect(homes.requests.filter(({ path }) => path.startsWith('/v1/account/saved-secrets/resources/materials')).map(({ path }) => path)).toEqual([materialPath]);
        if (renewsAccount) await expect(open(createSessionDataKeyCipher(sessionDataKey))).resolves.toMatchObject({ kind: 'connectedService',
            credentialRevision: ownCodex.revision, payload: { values: { accessToken: 'own-access' } } });
    });

    it.each(['Full', 'Restricted', 'Full with supplied policy', 'Full with rotated-only custody',
        'Full with mismatched rotated signer at Settings', 'Full with mismatched rotated signer at catalog',
        'Full with predecessor-only custody', 'Restricted with predecessor-only custody',
        'Full after an App Ask confirmation', 'Full with rotated-only custody beside a collection read',
        'Full with matching Machine metadata', 'Full with different Machine metadata',
    ] as const)('handles the saved Describe Provider row after %s Home admission', async admission => {
        const mountedAsk = admission === 'Full after an App Ask confirmation';
        const concurrentCollection = admission === 'Full with rotated-only custody beside a collection read';
        const mismatchAtSettings = admission === 'Full with mismatched rotated signer at Settings';
        const mismatchAtCatalog = admission === 'Full with mismatched rotated signer at catalog';
        const mismatchedSigner = mismatchAtSettings || mismatchAtCatalog;
        const rotatedCustody = admission === 'Full with rotated-only custody' || concurrentCollection || mismatchedSigner;
        const { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const secret = new Uint8Array(32).fill(71);
        const contentRoot = deriveAccountContentRootV2(rotatedCustody ? new Uint8Array(32).fill(72) : secret);
        const rotated = rotatedCustody ? await (async () => {
            const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
            const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
            const recoveryLocator = nacl.sign.keyPair.fromSeed(secret).publicKey;
            const publishedSigningKey = mismatchedSigner ? nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(73)).publicKey : recoveryLocator;
            return { contentRoot, recoveryLocator,
                signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publishedSigningKey),
                fingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)) };
        })() : undefined;
        const predecessorOnly = admission === 'Full with predecessor-only custody' || admission === 'Restricted with predecessor-only custody';
        const restricted = admission === 'Restricted' || admission === 'Restricted with predecessor-only custody';
        const accountScopedWriteV2At = predecessorOnly ? null : 1;
        const predecessorKey = deriveAccountMachineKeyFromRecoverySecret(secret);
        const accountMaterial = { type: 'dataKey' as const, machineKey: predecessorKey };
        const captured = await captureEncryptedActionHome(secret, accountScopedWriteV2At, rotated, predecessorOnly ? predecessorKey : undefined);
        const machineId = 'machine-1';
        const installationId = 'foreign-provider-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const differentKey = admission === 'Full with different Machine metadata';
        if (differentKey || admission === 'Full with matching Machine metadata') {
            const priorStorage = storage.getState();
            onTestFinished(() => storage.setState(priorStorage, true));
            const key = differentKey ? installationKeyPairFixture(new Uint8Array(32).fill(24)).publicKey : installation.publicKey;
            storage.setState({ profileScope: captured.accountLifetime.scope });
            storage.getState().applyMachines([createMachineFixture({
                id: machineId, installationId, storageMode: 'e2ee',
                metadata: createMachineMetadataFixture(machineMetadataKeysFixture(encodeBase64(key, 'base64url'))),
            })]);
        }
        const root = { ...binding, actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, requestId: 'foreign-describe' };
        const path = `/v1/actions/${root.actionId}`;
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [
                { v: 1, id: 'pc_saved', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                    role: 'named', displayName: 'Requester connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 },
                { v: 1, id: 'pc_other', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                    role: 'named', displayName: 'Unrelated connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 },
            ],
        });
        const input = { machineId, connectionId: catalog.connections[0]!.id };
        const supplied = admission === 'Full with supplied policy' ? ExternalActionRequesterInvocationV1Schema.parse({
            caller: { kind: 'host' }, surface: 'ui', authority: 'present_user', requesterPolicy: {
                actionId: root.actionId, requestId: root.requestId, approvalRequired: false,
                providerDescribe: projectProviderDescribeV1(catalog, input),
            },
        }) : undefined;
        if (rotated && !mismatchAtCatalog) {
            homes.answer(serverId, '/v2/account/settings', { body: { version: 17, content: { t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }),
                    material: { type: 'contentRoot', contentRoot },
                    payload: { actionsSettingsV1: { v: 1, actions: { [root.actionId]: { approvalRequiredSurfaces: [] } } } },
                }),
            } } });
        }
        if (mountedAsk) {
            await homes.requireUiApproval(serverId, root.actionId);
            homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }),
                    material: { type: 'contentRoot', contentRoot },
                    payload: { actionsSettingsV1: { v: 1, actions: { [root.actionId]: { approvalRequiredSurfaces: ['ui'] } } } },
                }),
            } } });
        }
        if (mountedAsk || concurrentCollection) {
            const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: custodian.accountId }),
                accessClass: 'full', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                access: { custodian: { ...custodian, displayName: 'Machine owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
            };
            homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
                body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? row : null).json(),
            }) });
        }
        const readsCatalog = !restricted && !supplied;
        homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: readsCatalog ? {
            status: 'present', revision: 1, content: sealProviderConnectionsContentV1({ mode: 'e2ee', catalog,
                material: predecessorOnly ? accountMaterial : { type: 'contentRoot', contentRoot },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }),
            }),
        } : { status: 'absent' } });
        const releaseCollectionMint = concurrentCollection ? createDeferred<void>() : undefined;
        let mints = 0;
        homes.answer(serverId, `${path}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            mints++;
            return {
                ...(mints === 1 && releaseCollectionMint ? { respondAfter: releaseCollectionMint.promise } : {}),
                body: { v: 1, token: 'describe-proof', installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: { ...root, requestId: envelope.requestId, machineId, installationId,
                    ...(restricted ? { restrictedTarget: true } : {}),
                    custodianAccountId: custodian.accountId, accountEncryptionMode: 'e2ee', admittedMachineRole: 'use',
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                } },
            };
        } });
        const result = DaemonProviderConnectionsDescribeResponseV1Schema.parse({
            status: 'success', connections: [], available: [], discoveryCandidates: [], diagnostics: [],
            diagnosticsTruncated: false, availableTruncated: false,
        });
        let receivedAuthorization: unknown;
        let openedInput: unknown;
        let requesterPolicy: unknown;
        const openedRequests: Array<Readonly<{ input: unknown; requesterPolicy: unknown }>> = [];
        let effects = 0;
        const receiver = mountedAsk ? createActionExecutor(createActionExecutorBoundaryFixture({
            providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {},
                rpc: async () => { effects++; return result; },
                setDefault: async () => ({ status: 'unchanged' }),
            }),
        })) : undefined;
        homes.answer(serverId, path, { select: async body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization) throw new Error('Expected the Home-admitted Describe');
            const requestBinding = executionAuthorization.binding;
            const encryptionBinding = projectExternalActionEncryptionBindingV2(requestBinding);
            const recipient = { authorization: executionAuthorization, machineId, installationId, serverIdentityId: root.serverIdentityId,
                installationXWing: installationXWingFixture(installation.secretKey) };
            const opened = openManagedControllerActionCodecV1({ ...recipient, includeInvocation: true });
            const material = opened?.material ?? openExternalActionInvocationTransportKeyV1(recipient);
            receivedAuthorization = executionAuthorization;
            requesterPolicy = opened?.invocation?.requesterPolicy;
            const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
            expect(isExternalActionInvocationTransportFrameV2(request.payload.c)).toBe(true);
            expect(openExternalActionRequestV2({ envelope: request, binding: encryptionBinding, material: accountMaterial,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).toBeNull();
            const otherInstallation = installationKeyPairFixture(new Uint8Array(32).fill(98));
            expect(openManagedControllerActionCodecV1({ ...recipient, installationXWing: installationXWingFixture(otherInstallation.secretKey) })).toBeNull();
            if (!material) throw new Error('Expected installed recipient transport');
            openedInput = openExternalActionRequestV2({ envelope: request, binding: encryptionBinding, material,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })?.input;
            openedRequests.push({ input: openedInput, requesterPolicy });
            const invocation = opened?.invocation;
            if (receiver && !invocation?.requesterPolicy) throw new Error('Expected the requester\'s sealed Describe policy');
            const execution = receiver && invocation ? await receiver.execute(root.actionId, openedInput, {
                surface: invocation.surface, authority: invocation.authority, actionCaller: invocation.caller,
                runtimeAccountId: requestBinding.accountId, actionRequestId: requestBinding.requestId,
                serverId, serverIdentityId: requestBinding.serverIdentityId, externalActionTarget: requestBinding.target,
                externalActionExecutionAuthorization: executionAuthorization,
                externalRequesterPolicy: invocation.requesterPolicy, presentUserConfirmation: invocation.presentUserConfirmation,
            }) : { ok: true as const, result };
            return { body: prepareExternalActionResponseV2({ request, binding: encryptionBinding, executedMachineId: machineId,
                material, randomBytes: getRandomBytes, execution }).response };
        } });

        if (releaseCollectionMint) {
            const { describeProviderConnections } = await import('@/providers/actions/client');
            const scope = { serverId, accountId: captured.accountId };
            const rail = describeProviderConnections({ machineId, ...scope });
            void rail.catch(() => {});
            try {
                await waitForHomeGovernance(() => expect(mints).toBe(1));
                const firstDetail = describeProviderConnections({ ...input, ...scope });
                const secondDetail = describeProviderConnections({ ...input, ...scope });
                releaseCollectionMint.resolve();
                const [collection, first, second] = await Promise.allSettled([rail, firstDetail, secondDetail]);
                expect(first).toEqual({ status: 'fulfilled', value: result });
                expect(second).toEqual(first);
                // D1: the rotated Account's ordinary read goes through the one-request transport, never a re-link.
                expect(collection).toMatchObject({ status: 'fulfilled' });
                expect(mints).toBe(2);
                // One collection read and one shared detail Describe; the collection carries every saved row, the detail only its own.
                expect(homes.requestsFor(path)).toHaveLength(2);
                const details = openedRequests.filter(request => JSON.stringify(request.input) === JSON.stringify(input));
                expect(details).toHaveLength(1);
                expect(details[0]?.requesterPolicy).toMatchObject({ providerDescribe: {
                    connectionId: input.connectionId, rows: [{ connection: { displayName: 'Requester connection' } }],
                } });
                expect(JSON.stringify(details[0]?.requesterPolicy)).not.toContain('pc_other');
                const collectionRead = openedRequests.find(request => request !== details[0]);
                expect(collectionRead?.requesterPolicy).toMatchObject({ providerDescribe: {
                    rows: [{ connectionId: input.connectionId }, { connectionId: 'pc_other' }],
                } });
            } finally {
                releaseCollectionMint.resolve();
            }
            return;
        }

        if (mountedAsk) {
            const { Modal } = await import('@/modal');
            let prompts = 0;
            vi.mocked(Modal.show).mockImplementationOnce(config => {
                prompts++;
                expect(homes.requestsFor(path)).toHaveLength(0);
                const props = config.props as { onAnswer(confirmed: boolean): void };
                queueMicrotask(() => props.onAnswer(true));
                return 'saved-describe-confirmation';
            });
            const { describeProviderConnections } = await import('@/providers/actions/client');
            await expect(describeProviderConnections({ ...input, serverId, accountId: captured.accountId })).resolves.toEqual(result);
            expect(prompts).toBe(1);
            expect(homes.requestsFor(path)).toHaveLength(1);
            expect(effects).toBe(1);
            expect(requesterPolicy).toMatchObject({ approvalRequired: true, actionChoices: { settingsVersion: 7 } });
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
            return;
        }

        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding: root, input,
            authority: 'present_user', invocation: supplied,
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian,
                ...(restricted ? { sessionStart: 'scoped' } : {}) },
        });
        const mintPath = `${path}/execution-authorization`;
        const sent = homes.requests.filter(request => request.path === mintPath
            || request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 || request.path === path);
        if (restricted) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
                failureCause: { phase: 'execution_authorization', nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
            expect(sent.map(request => request.path)).toEqual([mintPath]);
            return;
        }
        if (rotated) expect(homes.requestsFor('/v2/account/settings')).toHaveLength(1);
        if (mismatchAtSettings) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
            expect(sent).toHaveLength(0);
            return;
        }
        if (differentKey) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'installation_key_mismatch', effectAttempted: false });
            expect(homes.requestsFor(path)).toHaveLength(0);
            return;
        }
        if (mismatchAtCatalog) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'account_storage_currentness_unavailable' });
            expect(sent.map(request => request.path)).toEqual([mintPath]);
            return;
        }
        expect(dispatched).toEqual({ ok: true, result });
        expect(sent.map(request => request.path)).toEqual(readsCatalog
            ? [mintPath, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, path] : [mintPath, path]);
        const reads = homes.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1);
        if (readsCatalog) {
            expect(reads.map(({ method, serverId }) => ({ method, serverId }))).toEqual([{ method: 'GET', serverId }]);
            expect(reads[0]?.token === captured.credentials.token).toBe(true);
        }
        const received = ExternalActionExecutionAuthorizationV1Schema.parse(receivedAuthorization);
        expect(received.providerDescribeCodec).toBe(true);
        expect(received.invocationTransportKey).toBeUndefined();
        expect(openExternalActionRequesterAccountContextV1({ authorization: received, machineId, installationId,
            serverIdentityId: root.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey),
            purpose: { kind: 'external_action' },
        })).toBeNull();
        expect(openedInput).toEqual(input);
        expect(requesterPolicy).toMatchObject({ actionId: root.actionId, requestId: root.requestId, providerDescribe: {
            connectionId: 'pc_saved', rows: [{ connection: { id: 'pc_saved', displayName: 'Requester connection' } }],
        } });
        if (supplied) expect(requesterPolicy).toEqual(supplied.requesterPolicy);
        if (rotated) expect(requesterPolicy).toMatchObject({ approvalRequired: false, actionChoices: { settingsVersion: 17 } });
        expect(JSON.stringify(requesterPolicy)).not.toContain('pc_other');
    });

    it.each([
        ['detached', 'e2ee', 'e2ee', 'matching', null, undefined],
        ['attached', 'e2ee', 'e2ee', 'matching', null, undefined],
        ['attached', 'plain', 'e2ee', 'matching', null, undefined],
        ['attached', 'e2ee', 'plain', 'matching', null, undefined],
        ['attached', 'plain', 'plain', 'matching', null, undefined],
        ['attached', 'e2ee', 'e2ee', 'missing', 'installation_key_unbound', undefined],
        ['attached', 'e2ee', 'e2ee', 'different', 'installation_key_mismatch', undefined],
        ['attached', 'e2ee', 'e2ee', 'unopened', 'installation_key_unbound', undefined],
        ['attached', 'plain', 'plain', 'matching', null, 'shared pool'],
        ['attached', 'e2ee', 'e2ee', 'matching', null, 'shared pool'],
        ['attached', 'plain', 'plain', 'matching', null, 'withdrawn pool'],
        ['attached', 'plain', 'plain', 'matching', null, 'pool left empty'],
        ['attached', 'plain', 'plain', 'matching', null, 'eligible pool without a present member'],
        ['attached', 'e2ee', 'e2ee', 'matching', null, 'explicit null'],
        ['attached', 'e2ee', 'e2ee', 'matching', null, 'inherit session'],
    ] as const)('sends a guest Review to the selected model or refuses it before dispatch (%s, %s owner, %s guest, %s key, %s, %s)', async (scope, ownerMode, guestMode, key, refusal, payer) => {
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const secret = new Uint8Array(32).fill(71);
        const captured = guestMode === 'e2ee' ? await captureEncryptedActionHome(secret, 1) : account;
        if (!captured) throw new Error('Expected the guest Account');
        const machineId = 'machine-1';
        const { mkdtemp, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const home = await mkdtemp(join(tmpdir(), 'happier-guest-review-test-'));
        const previousHome = process.env.HAPPIER_HOME_DIR;
        process.env.HAPPIER_HOME_DIR = home;
        const { reloadConfiguration } = await import('../../../../cli/src/configuration');
        reloadConfiguration();
        onTestFinished(async () => {
            if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
            else process.env.HAPPIER_HOME_DIR = previousHome;
            reloadConfiguration();
            await rm(home, { recursive: true, force: true });
        });
        const { readOrCreateInstallationIdentity } = await import('../../../../cli/src/daemon/identity/store');
        const { readInstallationXWingPublicKey } = await import('../../../../cli/src/daemon/identity/readInstallationXWingPublicKey');
        const daemonIdentity = await readOrCreateInstallationIdentity();
        const installationId = daemonIdentity.installationId;
        const installationPrivateKey = decodeBase64(daemonIdentity.privateKey, 'base64url');
        const installationMlDsa65PublicKey = deriveMachineInstallationMlDsa65PublicKey(installationPrivateKey);
        const installationXWingPublicKey = await readInstallationXWingPublicKey(daemonIdentity);
        const installationRecipient = { installationId, installationMlDsa65PublicKey: encodeBase64(installationMlDsa65PublicKey, 'base64url'),
            installationXWingPublicKey, accessClass: 'full' as const };
        const ownerProof = ownerMode === 'e2ee' ? await signGuestComputerFixture({ installation: installationRecipient,
            homeId: binding.serverIdentityId, machineId, custodianAccountId: 'custodian' }) : undefined;
        const verifiedInstallation = { ...installationRecipient, ...ownerProof };

        if (guestMode === 'e2ee') {
            const { createFirstAccountPqEnrollmentFromRecoverySecretV1 } = await import('@happier-dev/protocol/crypto/accountPqEnrollment');
            const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
            const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId: binding.serverIdentityId, accountId: binding.accountId, recoverySecret: secret, randomBytes: getRandomBytes,
            });
            homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: {
                ...createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials),
                signedXWingRecipient, accountScopedWriteV2At: 1,
            } });
        }
        const custodian = { accountId: 'custodian' };
        const priorStorage = storage.getState();
        onTestFinished(() => storage.setState(priorStorage, true));
        storage.setState({ profileScope: captured.accountLifetime.scope });
        const incompatibleAccess = ownerMode === 'e2ee' && guestMode === 'plain';
        const machineRow = {
            ...createPlainMachineRowFixture({ id: machineId, accountId: custodian.accountId }),
            ...(ownerMode === 'plain' ? { dataEncryptionKey: null }
                : incompatibleAccess ? { dataEncryptionKey: null, metadata: null, daemonState: null } : {}),
            installationId, installationMlDsa65PublicKey: encodeBase64(installationMlDsa65PublicKey, 'base64url'), accessClass: 'full' as const,
            access: { custodian: { ...custodian, displayName: 'Machine custodian' }, role: 'use' as const,
                resourceMode: ownerMode,
                ...(incompatibleAccess ? { accessState: 'refused' as const, reason: 'recipient_encryption_incompatible' as const }
                    : { accessState: 'ready' as const, sessionStart: 'scoped' as const }) },
        };
        if (ownerMode === 'plain') {
            const { fetchAndApplyMachines } = await import('@/sync/engine/machines/syncMachines');
            await fetchAndApplyMachines({
                credentials: captured.credentials, expectedAccountMode: guestMode, encryption: null, machineDataKeys: new Map(),
                request: async () => Response.json([machineRow]), throwOnError: true,
                applyMachines: machines => storage.getState().applyMachines(machines),
            });
            expect(storage.getState().machines[machineId]).toMatchObject({
                storageMode: 'plain', availability: { kind: 'available' }, installationMlDsa65PublicKey: encodeBase64(installationMlDsa65PublicKey, 'base64url'), isShared: true,
            });
        } else if (!incompatibleAccess && key !== 'unopened') {
            storage.getState().applyMachines([createMachineFixture({
                id: machineId, installationId, storageMode: 'e2ee',
                metadata: createMachineMetadataFixture(key === 'missing' ? {} : {
                    installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(key === 'different'
                        ? installationKeyPairFixture(new Uint8Array(32).fill(22)).publicKey : installationMlDsa65PublicKey),
                    installationXWingKeyFingerprint: computeMachineInstallationKeyFingerprintV1(decodeBase64(installationXWingPublicKey, 'base64url')),
                }),
            })]);
        }
        const sessionId = 'guest-session';
        if (scope === 'attached') {
            const features = createRootLayoutFeaturesResponse({
                features: { machines: { enabled: true, accessClassRead: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: binding.serverIdentityId } },
            });
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
            homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
                body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? machineRow : null).json(),
            }) });
        }
        const actionId = REVIEW_START_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: 'guest-encrypted-review' };
        const actionPath = `/v1/actions/${actionId}`;
        const authorizationPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        const inheritsSession = payer === 'inherit session';
        const sessionChoice = { modelId: 'session-model', connectedServices: ownCodex.selection };
        if (payer === 'explicit null' || inheritsSession) {
            onTestFinished(async () => {
                const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
                publishAppliedActiveServerSnapshot({ serverId: '', serverUrl: '', generation: 0 }, false);
            });
            await installOwnCodexAccount(captured);
            await answerSavedCodexDefaultPool({ material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
        }
        const poolName = 'Review pool';
        const borrowedModel = payer === 'shared pool' || payer === 'withdrawn pool' || inheritsSession
            ? answerBorrowedCodexPool({ teamId: 'review-team', resourceId: 'review-account' },
                'brokered', poolName, { personalMember: false, withdrawn: payer === 'withdrawn pool' })
            : undefined;
        if (payer === 'pool left empty' || payer === 'eligible pool without a present member') {
            homes.answer(serverId, 'GET /v4/connect/qualified/group', { select: (body, request) => {
                const answer = ownCodexPoolAnswer(body, request);
                if (!answer.body.group) return answer;
                return { body: { group: { ...answer.body.group, displayName: poolName, activeConnectedAccountId: null,
                    policy: { v: 2, strategy: 'priority', autoSwitch: true },
                    members: payer === 'pool left empty' ? [] : [{
                        v: 1, connectedAccountId: 'own-account', priority: 1, enabled: true, state: { v: 1 }, createdAt: 1, updatedAt: 1,
                    }],
                } } };
            } });
        }
        const authored = {
            ...(scope === 'attached' ? { sessionId } : { target: { kind: 'detached' } }),
            scope: 'repository', changeType: 'uncommitted', instructions: 'Review the changes.',
            reviewers: [{ kind: 'engine', engineId: 'codex',
                ...(!inheritsSession ? {
                    connectedServices: payer && payer !== 'explicit null' ? ownCodexPool('pool') : null,
                    modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null,
                        modelId: borrowedModel?.modelId ?? 'native-review-model' },
                } : {}),
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }],
        };
        const { compileReviewLauncherInput } = await import('@/components/sessions/runs/launcher/reviewLauncherSelection');
        const input = payer ? compileReviewLauncherInput({ ...authored,
            steps: [{ kind: 'review', reviewers: authored.reviewers, instructions: '' }],
        }, authored.instructions, { sessionId, serverId }) : authored;
        if (guestMode === 'e2ee') await answerChangedReviewer(secret, { reviewer: changedReviewer });
        const settingsVersion = 7;
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        const settings = { actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [] } } } };
        homes.answer(serverId, '/v2/account/settings', { body: { version: settingsVersion, content: guestMode === 'e2ee'
            ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, payload: settings,
            }) } : { t: 'plain', v: settings } } });
        homes.answer(serverId, authorizationPath, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-review-proof',
                binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
                    accountEncryptionMode: guestMode, custodianAccountId: custodian.accountId,
                    ...(guestMode === 'e2ee' ? { restrictedReviewStartCodec: true } : {}),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: verifiedInstallation,
            } };
        } });
        const result = { reviewId: 'accepted-review', status: 'started' };
        const received = vi.fn();
        const reachedReader = vi.fn();
        const accountSnapshotResult = vi.fn();
        homes.answer(serverId, actionPath, { select: async body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization) throw new Error('Expected the Home-admitted Review');
            if (guestMode === 'plain') {
                expect(executionAuthorization.binding).toMatchObject({
                    accountId: root.accountId, custodianAccountId: custodian.accountId, accountEncryptionMode: 'plain',
                });
                expect(envelope).toMatchObject({ v: 1, input: { ...input, reviewers: [payer === 'shared pool'
                    ? { connectedServices: null, teamCredentialModel: borrowedModel, modelId: borrowedModel?.modelId } : authored.reviewers[0]] } });
                return { body: { v: 1, actionId, requestId: root.requestId, execution: { ok: true, result } } };
            }
            try {
                const { executeExternalAction } = await import('../../../../cli/src/daemon/externalActions/executeExternalAction');
                const { testAccountActionCustody } = await import('../../../../cli/src/rpc/handlers/externalAction.testkit');
                const { createExecutionRunAccountSettingsSnapshotResolver } = await import('../../../../cli/src/api/machine/resolveExecutionRunAccountSettingsSnapshot');
                const { prepareExecutionRunRuntimeProviderLaunch } = await import('../../../../cli/src/agent/runtime/bridges/executionRun/runtime/providerPreparation');
                const { readReviewEngineRunSelectionV1 } = await import('@happier-dev/protocol/actions/executor/review/engineRunSelection');
                const { ReviewStartInputSchema } = await import('@happier-dev/protocol/reviews/reviewStart');
                const ownerCredentials = vi.fn(async () => { throw new Error('Review must not read the computer owner’s settings'); });
                const snapshots = createExecutionRunAccountSettingsSnapshotResolver({
                    machineId, serverHttpBaseUrl: 'https://guest-review.test', readCredentials: ownerCredentials,
                    isOwnerCurrent: () => true, onSettings: () => {},
                });
                onTestFinished(snapshots.dispose);
                const machineAdmission = { actorAccountId: root.accountId, custodianAccountId: custodian.accountId,
                    machineId, installationId, role: 'use' as const, encryptionMode: ownerMode };
                const signal = new AbortController().signal;
                const reply = await executeExternalAction({
                    actionId, envelope, executionAuthorization, currentMachineId: machineId, currentInstallationId: installationId,
                    currentServerId: serverId, currentServerHttpBaseUrl: 'https://guest-review.test', currentAccountId: custodian.accountId,
                    receivingCustody: testAccountActionCustody, receivingFullMachine: true, machineAdmission,
                    externalActionMachineRequestPrivateKey: installationPrivateKey,
                    principal: { accountId: root.accountId, authority: 'present_user', authentication: root.authentication! },
                    verifyExecutionAuthorization: async () => true,
                    resolveTarget: async ({ target }) => target ?? null,
                    signal, surface: 'ui',
                    executor: { execute: async (_id, receivedInput, context) => {
                        reachedReader();
                        const review = ReviewStartInputSchema.parse(receivedInput);
                        const reviewer = review.reviewers[0];
                        if (reviewer?.kind !== 'engine') throw new Error('Expected the App-selected engine');
                        const selection = readReviewEngineRunSelectionV1(reviewer.engineId, { ...review, ...reviewer });
                        if (!selection) throw new Error('Expected the App-selected reviewer');
                        if (scope === 'attached') {
                            // The attached Run takes its model reader from the retained Session.
                            const { readRequesterReviewKey, readRequesterAccountActionContext } =
                                await import('../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext');
                            const authorization = context?.externalActionExecutionAuthorization;
                            expect(authorization?.binding).toMatchObject({ accountId: root.accountId, custodianAccountId: custodian.accountId });
                            expect(readRequesterReviewKey(authorization)).toBeDefined();
                            expect(readRequesterAccountActionContext(authorization)).toBeNull();
                            if (inheritsSession) {
                                const { resolveExecutionRunChildSelection } =
                                    await import('../../../../cli/src/agent/runtime/bridges/executionRun/runtime/openInputs');
                                const resolved = resolveExecutionRunChildSelection({
                                    ...selection, lifecycle: 'attached',
                                    parent: { status: 'applied', backendTarget: selection.backendTarget, ...sessionChoice },
                                });
                                received(review.sessionId, { connectedServices: resolved.connectedServices, modelId: resolved.modelId,
                                    selectionSource: resolved.selectionSource, teamCredentialModel: resolved.teamCredentialModel });
                                return { ok: true, result };
                            }
                            received(review.sessionId, {
                                connectedServices: selection.connectedServices, modelSelection: selection.modelSelection,
                                teamCredentialModel: selection.teamCredentialModel, modelId: selection.modelId,
                            });
                            return { ok: true, result };
                        }
                        const prepared = await prepareExecutionRunRuntimeProviderLaunch({
                            scope: 'detached', backendTarget: selection.backendTarget, machineId,
                            agentId: reviewer.engineId, runId: 'guest-encrypted-review', happyHomeDir: home,
                            selection: selection.modelSelection ?? undefined,
                            resolveProvidersFeatureEnabled: () => false,
                            resolveAccountSettingsSnapshot: snapshots.forInvocation({ localActionContext: context, machineAdmission, signal }),
                        }).catch((error: unknown) => {
                            accountSnapshotResult(error && typeof error === 'object'
                                ? { code: 'code' in error ? error.code : null, failureCause: 'failureCause' in error ? error.failureCause : null }
                                : null);
                            throw error;
                        });
                        await prepared.cleanupOnExit?.();
                        received('provider preparation completed');
                        return { ok: true, result };
                    } },
                });
                expect(ownerCredentials).not.toHaveBeenCalled();
                if (reply.kind !== 'response') throw new Error('Review did not reach provider preparation');
                return { body: reply.response };
            } catch (error) {
                if (error instanceof Error) console.warn('fixture relay failure', {
                    code: 'code' in error ? error.code : null, path: 'path' in error ? error.path : null,
                    frames: error.stack?.split('\n').slice(1, 7),
                });
                throw error;
            }
        } });

        const dispatched = scope === 'attached'
            ? await executeOriginalAccountMachineAction({
                account: captured, actionId, requestId: root.requestId, authority: 'present_user', machineId, input,
            })
            : await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
                binding: root, input, authority: 'present_user',
                machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: installationRecipient.installationMlDsa65PublicKey, custodian },
            });
        if (payer === 'withdrawn pool') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed',
                details: { poolName }, effectAttempted: false });
            expect(homes.requestsFor(authorizationPath)).toHaveLength(0);
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
            return;
        }
        if (payer === 'explicit null') {
            expect(homes.requestsFor('/v4/connect/qualified/group')).toHaveLength(0);
            expect(homes.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
        }
        if (incompatibleAccess) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'admission_unavailable', effectAttempted: false });
            expect(homes.requestsFor(authorizationPath)).toHaveLength(0);
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
            return;
        }
        expect(homes.requestsFor(authorizationPath), JSON.stringify(dispatched)).toHaveLength(1);
        if (refusal) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: refusal, effectAttempted: false });
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
            expect(reachedReader).not.toHaveBeenCalled();
            return;
        }
        expect(homes.requestsFor(actionPath), JSON.stringify(dispatched)).toHaveLength(1);
        expect(dispatched).toEqual({ ok: true, result });
        if (guestMode === 'plain') return;
        expect(reachedReader, JSON.stringify(dispatched)).toHaveBeenCalledOnce();
        expect(accountSnapshotResult.mock.calls).toEqual([]);
        if (inheritsSession) {
            expect(received).toHaveBeenCalledExactlyOnceWith(sessionId, {
                ...sessionChoice, selectionSource: 'inherited', teamCredentialModel: undefined,
            });
        } else if (scope === 'attached') {
            expect(received).toHaveBeenCalledExactlyOnceWith(sessionId, payer === 'shared pool'
                ? { connectedServices: null, teamCredentialModel: borrowedModel, modelId: borrowedModel?.modelId, modelSelection: undefined }
                : { connectedServices: null, modelSelection: authored.reviewers[0].modelSelection, teamCredentialModel: undefined, modelId: undefined });
        } else {
            expect(received).toHaveBeenCalledExactlyOnceWith('provider preparation completed');
        }
    });

    it.each(['allowed', 'off', 'machine sign-in', 'left out', 'unreadable', 'exact Document', 'exact Artifacts Document', 'unavailable exact Document', 'saved borrowed Pool for Review'] as const)(
        'uses the saved setting and Reviewer Role for an encrypted Review on another Account’s Machine (%s)', async saved => {
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const secret = new Uint8Array(32).fill(71);
        const captured = await captureEncryptedActionHome(secret, 1);
        if (!captured) throw new Error('Expected captured encrypted Account');
        const machineId = 'machine-1';
        const installationId = 'guest-review-installation';
        const { createFirstAccountPqEnrollmentFromRecoverySecretV1 } = await import('@happier-dev/protocol/crypto/accountPqEnrollment');
        const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
        const { projectVerifiedOtherResourceRecipientV1 } = await import('@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1');
        const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId: binding.serverIdentityId, accountId: binding.accountId, recoverySecret: secret, randomBytes: getRandomBytes,
        });
        homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials),
            signedXWingRecipient, accountScopedWriteV2At: 1,
        } });
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const registered = installationRecipientAnswerFixture(installation, installationId);
        const ownerProof = await signGuestComputerFixture({ installation: registered, homeId: binding.serverIdentityId,
            machineId, custodianAccountId: custodian.accountId });
        const priorStorage = storage.getState();
        onTestFinished(() => storage.setState(priorStorage, true));
        storage.setState({ profileScope: captured.accountLifetime.scope });
        storage.getState().applyMachines([createMachineFixture({
            id: machineId, installationId, storageMode: 'e2ee',
            metadata: createMachineMetadataFixture(machineMetadataKeysFixture(installation.publicKey)),
        })]);
        const actionId = REVIEW_START_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: 'guest-encrypted-review' };
        const actionPath = `/v1/actions/${actionId}`;
        const authorizationPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        let borrowedModel: ReturnType<typeof answerBorrowedCodexPool> | undefined;
        if (saved === 'saved borrowed Pool for Review') {
            onTestFinished(async () => {
                const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
                publishAppliedActiveServerSnapshot({ serverId: '', serverUrl: '', generation: 0 }, false);
            });
            await installOwnCodexAccount(captured);
            await answerSavedCodexDefaultPool({ material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
            borrowedModel = answerBorrowedCodexPool({ teamId: 'lending-team', resourceId: 'lent-sign-in' });
        }
        const isArtifactsDocument = saved === 'exact Artifacts Document';
        const isDocument = isArtifactsDocument || saved === 'exact Document' || saved === 'unavailable exact Document';
        const document = {
            ref: { kind: 'doc', artifactId: 'private-guest-review-document', serverId: root.serverIdentityId },
            revision: { headerVersion: 4, bodyVersion: 7 },
            title: 'Release notes',
            markdown: 'The reviewer should check the manual rollback.',
        };
        const subject = { kind: 'document' as const, artifactId: document.ref.artifactId, bodyVersion: document.revision.bodyVersion };
        if (isDocument) {
            const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
            const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
            const documentKey = new Uint8Array(32).fill(25);
            const codec = new ArtifactEncryption(documentKey);
            const selectedIsCurrent = saved !== 'unavailable exact Document';
            const { withArtifactExcerptV1 } = await import('@happier-dev/protocol/artifacts/artifactExcerptV1');
            const header = isArtifactsDocument
                ? withArtifactExcerptV1({ title: document.title }, document.markdown)
                : { v: 1, kind: 'prompt_doc.v2', title: document.title };
            const text = selectedIsCurrent ? document.markdown : 'The newer edition says rollback is automatic.';
            const body = isArtifactsDocument ? text : JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, markdown: text });
            homes.artifacts(serverId).replaceStoredRow({
                id: document.ref.artifactId, kind: 'other', ownerAccountId: captured.accountId, access: 'owner',
                encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: document.revision.headerVersion,
                bodyVersion: selectedIsCurrent ? subject.bodyVersion : subject.bodyVersion + 1,
                seq: 1, createdAt: 1, updatedAt: 1,
                header: await codec.encryptHeader(header),
                body: await codec.encryptBody({ body }),
                dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'artifact', dataKey: documentKey,
                    contentRoot: deriveAccountContentRootV2(secret), randomBytes: getRandomBytes })),
            });
            if (!selectedIsCurrent) homes.answer(serverId, `GET /v1/artifacts/${subject.artifactId}/revisions/${subject.bodyVersion}`, {
                status: 404, body: { error: 'Artifact not found' },
            });
        }
        const input = {
            target: { kind: 'detached' }, instructions: 'Review the repository.', cwd: '/guest-review',
            ...(isDocument ? { scope: 'document' as const, subject } : {}),
            reviewers: [{ kind: 'engine', engineId: 'codex', ...(borrowedModel ? {} : { connectedServices: null }),
                ...(saved === 'machine sign-in' ? {} : { runnerAgentTarget: { kind: 'agent',
                    identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }) }],
        };
        const expectedReviewer = borrowedModel ? { ...input.reviewers[0], connectedServices: null,
            teamCredentialModel: borrowedModel, modelId: borrowedModel.modelId } : input.reviewers[0];
        const projectHome = { serverId: root.serverIdentityId, rootPath: input.cwd, createdAtMs: 1 };
        const thisProject = { ...projectHome, id: 'guest-review-project', machineId };
        const otherProject = { ...projectHome, id: 'different-machine-project', machineId: 'machine-own' };
        const projectCipher = createProjectAccountRowCipherV1({ mode: 'e2ee',
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        });
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
            rows: [thisProject, otherProject].map(value => {
                const key = { kind: 'workspace-ref' as const, serverId: root.serverIdentityId, id: value.id };
                return { key, revision: 1, content: projectCipher.seal({ key, value }) };
            }),
        } });
        homes.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });
        await answerChangedReviewer(saved === 'unreadable' ? new Uint8Array(32).fill(83) : secret, {
            reviewer: saved === 'left out' ? { ...changedReviewer, instructionsOverride: [{
                kind: 'reference', id: 'guest-doc', scope: 'user_prompt', ref: { kind: 'doc', artifactId: 'guest-doc' }, enabled: true,
            }] } : changedReviewer,
            scout: { ...changedReviewer, roleId: 'scout' },
        });
        const settingsVersion = 7;
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: settingsVersion, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                payload: { actionsSettingsV1: { v: 1, actions: { [actionId]: saved === 'off'
                    ? { disabledSurfaces: ['ui'] } : { approvalRequiredSurfaces: [] } } } },
            }) } } });
        homes.answer(serverId, authorizationPath, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const reviewDocumentSubject = readExternalActionReviewDocumentSubjectEnvelopeV1({ actionId, envelope });
            return { body: { v: 1, token: 'home-review-proof',
                binding: { ...root, machineId, installationId, admittedMachineRole: 'manage',
                    accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
                    restrictedReviewStartCodec: true,
                    ...(reviewDocumentSubject ? { reviewDocumentSubject } : {}),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: { ...registered, accessClass: 'full', ...ownerProof },
            } };
        } });
        const result = { reviewId: 'accepted-review', status: 'started' };
        const received = vi.fn();
        let installedDocumentEdition: unknown;
        homes.answer(serverId, actionPath, { select: async body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the Home-admitted encrypted Review');
            const encryptionBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            const opened = openManagedControllerActionCodecV1({
                authorization: executionAuthorization, machineId, installationId, serverIdentityId: root.serverIdentityId,
                installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true,
            });
            if (!opened?.restrictedReviewBirth) throw new Error('Expected the Review-specific key');
            expect(opened.restrictedReviewBirth.recipientFingerprint)
                .toBe(projectVerifiedOtherResourceRecipientV1(signedXWingRecipient.binding).bindingFingerprint);
            const { reviewChoicesReceipt, ...runSignIns } = opened.runSignIns ?? {};
            expect(runSignIns).toMatchObject({
                defaultsByAgentTargetKey: {}, accounts: [],
                startContent: { kind: 'direct', content: { project: {
                    directory: input.cwd, grant: { rows: { workspaceRefs: [thisProject] } },
                } } },
            });
            if (!reviewChoicesReceipt) throw new Error('Expected the App-sealed reviewer receipt');
            const { openRunStartChoicesReceiptV1, readReviewRoundStartSelectionV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
            const { deriveExecutionRunIdFromActionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
            const contentRoot = deriveAccountContentRootV2(secret);
            const choiceScope = {
                ...root, installationId, runId: deriveExecutionRunIdFromActionRequestId(root.requestId),
            };
            expect.soft(openRunStartChoicesReceiptV1(contentRoot, choiceScope, reviewChoicesReceipt))
                .toEqual([{ reviewer: expectedReviewer, start: expect.objectContaining({ cwd: input.cwd }) }]);
            if (borrowedModel) {
                expect.soft(readReviewRoundStartSelectionV1(contentRoot, choiceScope, reviewChoicesReceipt, undefined)?.input)
                    .toMatchObject({ teamCredentialModel: borrowedModel, modelId: borrowedModel.modelId });
            }
            expect(opened.reviewRoles).toEqual({ changes: { status: 'ready', overrides: { reviewer: changedReviewer } },
                own: { status: 'ready', entries: [] }, leftOut: [] });
            received(opened.invocation?.requesterPolicy);
            installedDocumentEdition = opened.restrictedReviewBirth.documentEdition;
            expect.soft(openExternalActionRequestV2({ envelope, binding: encryptionBinding, material: opened.material,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })?.input).toEqual({ ...input, reviewers: [expectedReviewer] });
            return { body: prepareExternalActionResponseV2({ request: envelope, binding: encryptionBinding, executedMachineId: machineId,
                material: opened.material, randomBytes: getRandomBytes, execution: { ok: true, result } }).response };
        } });

        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input, authority: 'present_user',
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
        });

        if (saved === 'off') {
            expect.soft(dispatched).toMatchObject({ ok: false, errorCode: 'action_disabled', effectAttempted: false });
            expect(homes.requestsFor(authorizationPath)).toHaveLength(0);
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
        } else if (saved === 'unavailable exact Document') {
            expect.soft(dispatched).toMatchObject({ ok: false, errorCode: 'artifact_revision_unavailable', effectAttempted: false });
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
        } else if (saved !== 'allowed' && !isDocument && saved !== 'saved borrowed Pool for Review') {
            expect(dispatched).toMatchObject({ ok: false, effectAttempted: false, errorCode: {
                'machine sign-in': 'requester_agent_credential_isolation_unavailable',
                'left out': 'role_target_unavailable',
                unreadable: 'account_role_overrides_unavailable',
            }[saved] });
            if (saved === 'machine sign-in') {
                const { resolveActionExecutionErrorMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
                expect(resolveActionExecutionErrorMessage(dispatched, 'Could not start')).toBe('Choose your own Agent sign-in to start this Review.');
            }
            if (saved === 'left out') expect(dispatched).toMatchObject({ details: {
                roleLeftOut: { roleId: 'reviewer', reason: 'library_document' },
            } });
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
        } else {
            expect(dispatched).toEqual({ ok: true, result });
            if (isDocument) expect(installedDocumentEdition).toEqual(document);
            expect(received).toHaveBeenCalledExactlyOnceWith({
                actionId, requestId: root.requestId, approvalRequired: false,
            });
        }
        expect(homes.requestsFor('/v2/account/settings')).toHaveLength(1);
    });

    it.each([
        { name: 'a Review start', request: 'start', owner: 'custodian', asks: true },
        { name: 'a new round', request: 'round', owner: 'custodian', asks: true },
        { name: 'a Review start on the person’s own Machine', request: 'start', owner: 'owner', asks: false },
        { name: 'a Run using the Session selection', request: 'delegate', owner: 'custodian', asks: true },
        { name: 'a Run on their default account', request: 'default', owner: 'custodian', asks: true },
        { name: 'a Run on an account they chose', request: 'chosen', owner: 'custodian', asks: true },
        { name: 'a Run of their own Agent', request: 'own Agent', owner: 'custodian', asks: true },
        { name: 'a Run of their own Agent on a Machine that is Restricted for them', request: 'own Agent', owner: 'custodian', accessClass: 'restricted', asks: false },
        { name: 'a Run of their own Agent by a background program', request: 'own Agent', owner: 'custodian', authority: 'account_automation', asks: false },
        { name: 'a Run on their default account on the person’s own Machine', request: 'default', owner: 'owner', asks: false },
        { name: 'a Run on their default account on a Machine that is Restricted for them', request: 'default', owner: 'custodian', accessClass: 'restricted', asks: false },
        { name: 'a Run on their default account by a background program', request: 'default', owner: 'custodian', authority: 'account_automation', asks: false },
        { name: 'a Review start on a Machine that is Restricted for them', request: 'start', owner: 'custodian', accessClass: 'restricted', asks: false },
        { name: 'a new round while the Home doesn’t say what the Machine may do', request: 'round', owner: 'custodian', accessClass: undefined, asks: false },
        { name: 'a Review start by a background program', request: 'start', owner: 'custodian', authority: 'account_automation', asks: false },
    ] as const)('takes a Session’s Run of an encrypted guest over the road that can carry its key or account ($name)', async scenario => {
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { createUiExecutionRunActionDeps } = await import('@/sync/ops/actions/executionRunActionDeps');
        const secret = new Uint8Array(32).fill(72);
        const captured = await captureEncryptedActionHome(secret, 1);
        if (!captured) throw new Error('Expected captured encrypted Account');
        const machineId = 'machine-1';
        // Another person's Machine runs their Sessions without their sign-in, as for everybody with the new encryption.
        const access = { custodian: { accountId: scenario.owner, displayName: 'Machine owner' }, role: 'use' as const,
            resourceMode: 'plain' as const, accessState: 'ready' as const, ...(scenario.owner === 'custodian' ? { sessionStart: 'scoped' as const } : {}) };
        const accessClass = 'accessClass' in scenario ? scenario.accessClass : 'full';
        const priorStorage = storage.getState();
        onTestFinished(() => storage.setState(priorStorage, true));
        storage.setState({ profileScope: captured.accountLifetime.scope });
        storage.getState().applyMachines([{ ...createMachineFixture({ id: machineId, installationId: 'installation-1' }), access, accessClass }]);
        const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: scenario.owner }), ...(accessClass ? { accessClass } : {}),
            installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url'), access };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? row : null).json(),
        }) });
        homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: row } });
        // This person has no Project on that computer.
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [] } });
        homes.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });
        const dataKey = new Uint8Array(32).fill(75);
        const openDiscussion = vi.spyOn(captured, 'openArtifactForCarriedAsk').mockResolvedValue({ dataKey,
            dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'artifact', dataKey,
                contentRoot: deriveAccountContentRootV2(secret), randomBytes: getRandomBytes })) } as never);
        const actionId = scenario.request === 'round' ? 'review.new_round' : 'execution.run.start';
        const asked = vi.fn();
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            asked({ names: JSON.stringify(mint).includes('the-guests-discussion') });
            return { status: 409, body: { error: 'target_unavailable' } };
        } });
        const deps = createUiExecutionRunActionDeps(captured.accountLifetime.scope, captured);
        const options = { serverId, surface: 'ui' as const, authority: 'authority' in scenario ? scenario.authority : 'present_user' as const, exactMachineId: machineId,
            actionCaller: { kind: 'host' as const } };
        const result = scenario.request === 'round'
            ? await deps.executionRunAction('session-1', { runId: 'run-1', actionId: 'review.new_round',
                input: { continuedReviewId: 'the-guests-discussion' } }, options)
            : await deps.executionRunStart('session-1', { intent: scenario.request === 'start' ? 'review' : 'delegate', instructions: 'Check this',
                backendTarget: scenario.request === 'own Agent' ? { kind: 'configuredAcpBackend', backendId: 'mine' } : { kind: 'builtInAgent', agentId: 'codex' },
                permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
                ...(scenario.request === 'default' ? { childSelection: 'agentDefault' } : scenario.request === 'chosen' ? { connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } } } : scenario.request === 'delegate' || scenario.request === 'own Agent' ? {}
                    : { intentInput: { reviewRound: { reviewId: 'the-guests-discussion', roundOrdinal: 1 } } }),
            } as Parameters<typeof deps.executionRunStart>[1], options);

        expect(result).toMatchObject({ ok: false });
        // The sealed request never shows the Home which Discussion it is.
        expect(asked.mock.calls, JSON.stringify(result)).toEqual(scenario.asks ? [[{ names: false }]] : []);
        expect(openDiscussion).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'a Review start', request: 'start' },
        { name: 'a detached Review with a secret Preset', request: 'detached' },
        { name: 'a new round', request: 'round' },
        { name: 'a fresh follow-up attached to the guest’s Session', request: 'follow_up' },
        { name: 'a follow-up on an unsigned Restricted computer', request: 'follow_up', unsignedRestricted: true },
        { name: 'a signed fresh follow-up with plan guidance off', request: 'follow_up', planGuidance: false },
        { name: 'a signed fresh follow-up with plan guidance on', request: 'follow_up', planGuidance: true },
        { name: 'a comparison start with the Review owner’s copy', request: 'comparison', sealedByOther: true },
        { name: 'a comparison start for which the Home serves another Review', request: 'comparison', sealedByOther: true,
            header: { kind: 'review.v1', v: 1, reviewId: 'another-discussion', title: 'Review' }, refused: 'review_record_unavailable' },
        { name: 'a Review start whose key copy was not made for Reviews', request: 'start', keyPurpose: 'artifact', refused: 'review_record_unavailable' },
        { name: 'a Review start the Home signed without an installation', request: 'start', sealed: false, refused: 'admission_unavailable' },
        { name: 'a Review start sealed to another installation', request: 'start', installation: 'another-installation', refused: 'target_unavailable' },
        { name: 'a Review start whose Discussion this device cannot open', request: 'start', discussion: null, refused: 'review_record_unavailable' },
        { name: 'a Review start for which the Home serves a Document', request: 'start', header: { kind: 'document.v1', title: 'Private notes' }, refused: 'review_record_unavailable' },
        { name: 'a Review start whose key copy isn’t this Account’s own', request: 'start', sealedByOther: true, refused: 'review_record_unavailable' },
        { name: 'a new round for which the Home serves another Review', request: 'round', header: { kind: 'review.v1', v: 1, reviewId: 'another-discussion', title: 'Review' }, refused: 'review_record_unavailable' },
    ] as const)('sends another person’s Machine one Discussion key, only sealed to it ($name)', async scenario => {
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { deriveAccountXWingSeedV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { sealEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const secret = new Uint8Array(32).fill(72);
        const captured = await captureEncryptedActionHome(secret, 1);
        if (!captured) throw new Error('Expected captured encrypted Account');
        const machineId = 'machine-1';
        const installationId = 'guest-review-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(24));
        const discussionId = 'the-guests-discussion';
        const discussionKey = new Uint8Array(32).fill(75);
        const contentRoot = deriveAccountContentRootV2(secret);
        const dataEncryptionKey = encodeBase64('sealedByOther' in scenario
            ? sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'review', dataKey: discussionKey, kem: installationXWingFixture(installation.secretKey).kem, randomBytes: getRandomBytes,
                recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot))).publicKey })
            : sealOwnResourceDataKeyEnvelopeV1({ purpose: scenario.keyPurpose ?? 'review', contentRoot, dataKey: discussionKey, randomBytes: getRandomBytes }));
        const opened = 'discussion' in scenario ? scenario.discussion : { dataKey: discussionKey, dataEncryptionKey,
            artifact: { rawHeader: 'header' in scenario ? scenario.header : { kind: 'review.v1', v: 1, reviewId: discussionId, title: 'Review' } } };
        const openDiscussion = vi.spyOn(captured, 'openArtifactForCarriedAsk').mockResolvedValue(opened as never);
        const followUp = scenario.request === 'follow_up';
        const comparison = scenario.request === 'comparison';
        const fresh = 'planGuidance' in scenario;
        if (fresh) await answerChangedReviewer(secret, {});
        if (comparison || fresh) {
            const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
            homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                    material: { type: 'contentRoot', contentRoot },
                    payload: { codingPromptBehaviorV1: { v: 1, planStepsGuidance: fresh ? scenario.planGuidance : false } },
                }),
            } } });
        }
        const actionId = comparison ? 'review.tryIt.compare.start' : scenario.request === 'round' ? 'review.new_round'
            : followUp ? 'execution.run.action' : 'execution.run.start';
        const detached = scenario.request === 'detached';
        const detachedProfile = 'detached-preset';
        const detachedValue = 'fixture-detached-token';
        if (detached) {
            const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
            const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
            const sealing = { mode: 'e2ee' as const, randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot' as const, contentRoot } };
            const profile = ProfileRecordV1Schema.parse({ v: 1, id: detachedProfile, enabled: true, promptStack: [], secretBindings: {},
                definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: detachedProfile, name: 'Detached',
                    createdAt: 1, updatedAt: 2, preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
                    extraEnvironmentVariables: [{ name: 'DETACHED_TOKEN', value: detachedValue, isSecret: true }],
                } } });
            homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: {
                row: { status: 'present', revision: 1, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    ...sealing, kind: 'account_profile_record', payload: profile,
                }) } },
                transferControl: { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...sealing,
                    record: { v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [] } }) },
            } });
        }
        const input = comparison ? { reviewId: discussionId, roundOrdinal: 1, reviewerId: 'tester',
            baseUrl: 'https://base.example/', machineId, cwd: '/project' }
            : scenario.request === 'round' ? { sessionId: 'session-1', runId: 'run-1' }
            : followUp ? { sessionId: 'session-1', runId: 'run-1', actionId: 'review.follow_up',
                input: { findingIds: ['finding-1'], messageMarkdown: 'How does this fail?' } }
            : { ...(detached ? { launchProfileId: detachedProfile } : { sessionId: 'session-1' }), intent: 'review', instructions: 'Check this',
                connectedServices: { v: 2, bindingsByServiceId: {} },
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
                intentInput: { reviewRound: { reviewId: discussionId, roundOrdinal: 1 } } };
        // This person has no Project on that computer.
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [] } });
        homes.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });
        const runId = 'run-1';
        const root: ExternalActionEncryptionBindingV2 = { ...binding, actionId, requestId: 'guest-encrypted-review',
            ...(fresh ? { target: { kind: 'session' as const, sessionId: 'session-1' } } : {}) };
        const attachedReviewChoicesReceipt = fresh
            ? (await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1')).sealRunStartChoicesReceiptV1(
                contentRoot, { ...root, installationId, runId },
                [{ reviewer: { kind: 'engine', engineId: 'codex', connectedServices: { v: 2, bindingsByServiceId: {} } } }, { reviewId: discussionId }],
                getRandomBytes)
            : undefined;
        const sealed = 'sealed' in scenario ? scenario.sealed : true;
        const registered = installationRecipientAnswerFixture(installation, installationId);
        const ownerProof = fresh ? await signGuestComputerFixture({ installation: registered,
            homeId: root.serverIdentityId, machineId, custodianAccountId: custodian.accountId }) : undefined;
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-review-proof',
                installationRecipient: registered, binding: { ...root, machineId, installationId, admittedMachineRole: 'use', accountEncryptionMode: 'e2ee',
                    custodianAccountId: custodian.accountId, ...(sealed && !followUp ? { fullRequesterStart: true } : {}),
                    ...(fresh ? { restrictedReviewStartCodec: true, restrictedTarget: true, discussionId } : {}),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                ...(sealed ? { installationRecipient: { ...registered, ...ownerProof, accessClass: fresh || 'unsignedRestricted' in scenario ? 'restricted' : 'full',
                    ...('installation' in scenario ? { installationId: scenario.installation } : {}) } } : {}),
            } };
        } });
        const received = vi.fn();
        homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
            received(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).executionAuthorization);
            return { body: {} };
        } });

        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input, authority: 'present_user', ...(scenario.request === 'round' || followUp ? { reviewDiscussionId: discussionId } : {}),
            ...(attachedReviewChoicesReceipt ? { attachedReviewChoicesReceipt } : {}),
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian,
                ...(fresh ? { accessClass: 'restricted' as const, sessionReceiverMachineId: machineId } : {}) },
        });

        if ('refused' in scenario) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: scenario.refused,
                ...('installation' in scenario && scenario.installation === 'another-installation'
                    ? { failureCause: { errorCode: 'machine_key_changed' } } : {}) });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        expect(received, JSON.stringify(dispatched)).toHaveBeenCalledOnce();
        if (comparison) expect(openDiscussion).toHaveBeenCalledWith(discussionId, undefined, { allowSharedReview: true });
        else expect(openDiscussion).toHaveBeenCalledWith(discussionId, undefined);
        const address = { authorization: received.mock.calls[0]![0], machineId, installationId, serverIdentityId: root.serverIdentityId,
            installationXWing: installationXWingFixture(installation.secretKey), purpose: { kind: 'external_action' as const }, includeInvocation: true as const };
        const reviewKey = { discussionId, reviewDataKey: encodeBase64(discussionKey), dataEncryptionKey };
        if (fresh) {
            const opened = openManagedControllerActionCodecV1(address);
            expect(opened?.reviewRunKey).toEqual(reviewKey);
            expect(opened?.runSignIns?.codingPromptBehaviorV1).toMatchObject({ planStepsGuidance: scenario.planGuidance });
            return;
        }
        const box = openExternalActionRequesterAccountContextV1(address);
        if (comparison) {
            expect(box?.workflowRunBirth?.codingPromptBehaviorV1).toMatchObject({ planStepsGuidance: false });
            const sent = box?.workflowRunBirth?.reviewKey;
            expect(sent?.discussionId).toBe(discussionId);
            expect(sent?.reviewDataKey === reviewKey.reviewDataKey).toBe(true);
            expect(sent?.dataEncryptionKey === dataEncryptionKey).toBe(true);
            const wire = JSON.stringify(received.mock.calls[0]![0]);
            expect(wire.includes(reviewKey.reviewDataKey) || wire.includes(dataEncryptionKey)).toBe(false);
            expect(box?.reviewRunKey).toBeUndefined();
        } else {
            expect(box?.reviewRunKey).toEqual(reviewKey);
        }
        if (followUp) expect(box?.runSignIns).toBeUndefined();
        if (detached) {
            const environments = box?.runSignIns?.startEnvironments;
            const carriedStart = Array.isArray(environments) ? environments[0] : undefined;
            expect(carriedStart?.selection.profileId).toBe(detachedProfile);
            expect(carriedStart?.values.DETACHED_TOKEN === detachedValue).toBe(true);
            expect(JSON.stringify(carriedStart?.launchProfile).includes(detachedValue)).toBe(false);
            expect(JSON.stringify(received.mock.calls[0]![0]).includes(detachedValue)).toBe(false);
        }
        const carried = JSON.stringify(box);
        expect([secret, contentRoot].some(key => carried.includes(encodeBase64(key)) || carried.includes(encodeBase64(key, 'base64url')))).toBe(false);
    });

    async function answerRequesterStartContent(
        sealing: Omit<Parameters<typeof import('@happier-dev/protocol/crypto/accountScopedCipher').sealAccountScopedBlobCiphertext>[0], 'kind' | 'payload'>,
        omitted: boolean,
        withReviewRole = false,
    ) {
        const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
        const { sealPromptLibraryContentV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { MCP_SERVER_CATALOG_ROWS_ROUTE_V1: toolRowsPath, sealMcpServerCatalogContentV1 } = await import('@happier-dev/protocol/mcp/servers/serverRowsV1');
        const reach = { target: { t: 'allMachines' as const }, enabled: true, createdAt: 1, updatedAt: 1 };
        const promptRows = PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
            content: sealPromptLibraryContentV1({ mode: 'e2ee', ...sealing, record: omitted && key === 'skill-rules'
                ? { key, value: { v: 1, rules: [{ ...reach, id: 'guest-skill-rule', skillId: 'private-guest-skill' }] } }
                : omitted && key === 'coding' ? { key, value: { v: 1, scope: { kind: 'coding' }, entries: [{ id: 'guest-prompt', ref: { kind: 'doc', artifactId: 'private-guest-prompt' }, enabled: true, placement: 'system_append' }] } }
                : withReviewRole && key === 'role-overrides' ? { key, value: { v: 1, overrides: { reviewer: changedReviewer } } }
                : emptyPromptLibraryRecordV1(key) }) }));
        const tool = { id: 'private-guest-tool', name: 'guest-tool', transport: 'stdio' as const,
            stdio: { command: 'private-guest-command', args: [] }, env: {}, createdAt: 1, updatedAt: 1 };
        const toolRow = { status: 'present', revision: 1, content: sealMcpServerCatalogContentV1({ mode: 'e2ee', ...sealing,
            catalog: { v: 1, servers: omitted ? [tool] : [], bindings: omitted ? [{ ...reach, id: 'guest-tool-rule', serverId: tool.id }] : [] } }) };
        answerPromptLibraryRows(promptRows);
        homes.answer(serverId, toolRowsPath, { body: toolRow });
    }

    it.each(['signed encrypted', 'saved secret fill', 'chosen Ask', 'chosen Allow', 'predecessor Account with a saved Session step and named model',
        'predecessor Account with a saved Session step and named model after a content key change',
        'predecessor Account with a background step', 'background step with requester content', 'encrypted replay',
        'encrypted occurrence replay', 'encrypted occurrence replay with new Roles', 'exact encrypted Test step', 'encrypted replay with new input', 'encrypted replay with a participant Preset', 'encrypted Review replay', 'encrypted replay with a replacement engine', 'unreadable encrypted replay', 'repeat after a lost reply', 'changed repeat after a lost reply',
        'replay away from the computer that ran it', 'signed plain', 'other installation key', 'another Run answered',
        'Workflow with a chosen Preset', 'Workflow with a typed secret Preset', 'Workflow with an own saved secret Preset',
        'Workflow with an own saved secret only', 'Run again with a shared Preset', 'Workflow with a deleted secret Preset',
        'Workflow with a borrowed secret Preset', 'Review child with a chosen Preset',
        'Review round with an authored environment and Preset', 'Workflow with a forbidden Preset',
        'Review child offered a different record', 'Workflow whose saved default Pool is shared', 'Review with two different sign-ins'] as const)(
        'gives an encrypted Workflow on another person’s Machine the keys for its start (%s)', async variant => {
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { openEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const secret = new Uint8Array(32).fill(71);
        const predecessor = variant.startsWith('predecessor Account');
        const namedModel = variant.startsWith('predecessor Account with a saved Session step');
        const sharedDefaultPool = variant === 'Workflow whose saved default Pool is shared';
        const twoReviewers = variant === 'Review with two different sign-ins';
        const poolName = 'Engineering sign-ins';
        const contentKeyChanged = variant === 'predecessor Account with a saved Session step and named model after a content key change';
        const captured = await captureEncryptedActionHome(secret, predecessor ? null : 1);
        if (!captured) throw new Error('Expected captured encrypted Account');
        if (predecessor) {
            homes.answer(serverId, '/v1/account/encryption/currentness', { body: {
                ...createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials),
                accountScopedWriteV2At: null, pqEnrollmentAvailable: true,
            } });
        }
        // Reading the person's defaults looks at the Home in use. The connection owner, not run here, would let go of it.
        onTestFinished(async () => {
            const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
            publishAppliedActiveServerSnapshot({ serverId: '', serverUrl: '', generation: 0 }, false);
        });
        const machineId = 'machine-1';
        const installationId = 'guest-workflow-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: 'guest-encrypted-workflow' };
        const approvalChoice = variant === 'chosen Ask' || variant === 'chosen Allow' ? variant : undefined;
        const stepActionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
        const chosenPolicy = approvalChoice ? { name: approvalChoice, actions: {
            [stepActionId]: { approvalRequiredSurfaces: approvalChoice === 'chosen Ask' ? ['agent' as const] : [] },
        }, ...(approvalChoice === 'chosen Allow' ? { approvalWaivedSurfaces: { [stepActionId]: ['agent' as const] } } : {}) } : undefined;
        const approvalProfileId = chosenPolicy ? '214d531c-59bf-4405-a164-09faa117b7ec' : undefined;
        if (chosenPolicy && approvalProfileId) {
            const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
            const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
            const { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1 } = await import('@happier-dev/protocol/actions/approvalProfileArtifactV1');
            const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
            const dataKey = getRandomBytes(32);
            const codec = new ArtifactEncryption(dataKey);
            const content: Parameters<typeof buildApprovalProfileArtifactHeaderV1>[0] = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: chosenPolicy };
            const artifact = { id: approvalProfileId, kind: 'other', ownerAccountId: captured.accountId, access: 'owner',
                encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                header: await codec.encryptHeader(buildApprovalProfileArtifactHeaderV1(content)),
                body: await codec.encryptBody({ body: JSON.stringify(content) }),
                dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'artifact', dataKey,
                    contentRoot: deriveAccountContentRootV2(secret), randomBytes: getRandomBytes })) } as const;
            const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => captured.accountId, encryptionMode: 'e2ee' });
            artifacts.replaceStoredRow(artifact);
            homes.answer(serverId, 'POST /v1/artifacts/read', { select: async body => ({
                body: await (await artifacts.handle('/v1/artifacts/read', {
                    method: 'POST', body: JSON.stringify(body),
                }))!.json(),
            }) });
        }
        const savedWorkflowId = '5b0c0f7e-8f43-4a53-9f5f-0b2a7a4b8c11';
        const occurrenceReplayWithNewRoles = variant === 'encrypted occurrence replay with new Roles';
        const occurrenceReplay = variant === 'encrypted occurrence replay' || occurrenceReplayWithNewRoles;
        const providerConnectionId = 'pc_guest';
        const replayRole = { roleId: 'resumed-writer', name: 'Writer', instructions: [], runsAs: { kind: 'session' },
            engine: { agentTargetKey: 'agent:happier.agent.claude/claude' } };
        const sourceRoleOverrides = [{ roleId: replayRole.roleId,
            engine: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse(providerConnectionId), modelId: 'guest-model' } }];
        const savedStep = namedModel ? { kind: 'step', id: 'guest-work', document: { text: 'Go' }, execution: {
            agentTarget: { kind: 'agent', identity: { pluginId: ownCodex.service.pluginId, localId: 'codex' } },
            modelSelection: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection',
                agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId, modelId: 'guest-model' } },
        } } : occurrenceReplay ? { kind: 'step', id: 'accepted-reviewer', document: { text: 'Write it' },
            execution: { roleId: replayRole.roleId } } : { kind: 'action', id: 'list', actionId: 'session.list', input: {} };
        const savedWorkflow = { artifactId: savedWorkflowId, revision: { headerVersion: 2, bodyVersion: 3 }, header: { kind: 'workflow-definition.v1' },
            body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1, defaults: {}, inputs: [],
                ...(occurrenceReplay ? { roles: [replayRole] } : {}), blocks: [savedStep,
                    ...(occurrenceReplay ? [{ kind: 'action', id: 'saved-session', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                        input: { sessionId: { kind: 'literal', value: 'own-here' }, message: { kind: 'literal', value: 'Go' } } }] : []),
                ] } }),
            access: 'owner' as const };
        const savedArtifact = { ...savedWorkflow, storageMode: 'e2ee' as const };
        vi.spyOn(captured.workflowArtifacts, 'read').mockImplementation(async id => id === savedWorkflowId ? savedArtifact : null);
        if (namedModel || occurrenceReplay) {
            const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
                connections: [{ v: 1, id: providerConnectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                    role: 'named', displayName: 'Guest connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
                machineGrants: [{ v: 1, connectionId: providerConnectionId, machineId,
                    connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }],
            });
            homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
                content: sealProviderConnectionsContentV1({ mode: 'e2ee', catalog, material: { type: 'legacy', secret },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }),
            } });
        }
        const sourceRunId = 'ada793c2-d4ee-4ee9-8938-d4619c526ee0';
        const sourceKey = getRandomBytes(32);
        const otherComputer = variant === 'replay away from the computer that ran it';
        const sourceMachineId = otherComputer ? 'machine-source' : machineId;
        const replayWithNewInput = variant === 'encrypted replay with new input';
        const replayWithParticipant = variant === 'encrypted replay with a participant Preset';
        const replayWithReplacement = variant === 'encrypted replay with a replacement engine';
        const reviewReplay = variant === 'encrypted Review replay' || replayWithReplacement;
        const changedRepeat = variant === 'changed repeat after a lost reply';
        const lostReply = variant === 'repeat after a lost reply' || changedRepeat;
        const replay = variant === 'encrypted replay' || replayWithParticipant || replayWithNewInput
            || reviewReplay || variant === 'unreadable encrypted replay' || otherComputer || lostReply;
        const exactTestStep = variant === 'exact encrypted Test step';
        const hasReplaySource = replay || occurrenceReplay || exactTestStep;
        const presetId = 'guest-review-preset';
        const typedSecret = variant === 'Workflow with a typed secret Preset' ? 'typed-start-fixture' : undefined;
        const standalone = variant === 'Workflow with an own saved secret only';
        const deleted = variant === 'Workflow with a deleted secret Preset';
        const borrowed = variant === 'Workflow with a borrowed secret Preset';
        const reviewRoundWithEnvironment = variant === 'Review round with an authored environment and Preset';
        const reviewWithReceipt = variant === 'Review child with a chosen Preset' || reviewRoundWithEnvironment;
        const replaysPreset = variant === 'Run again with a shared Preset';
        const environmentVariables = replaysPreset || reviewRoundWithEnvironment ? { REGION: 'eu-west' } : undefined;
        const usesSaved = replaysPreset || standalone || deleted || borrowed || reviewWithReceipt || variant === 'Workflow with an own saved secret Preset';
        const savedRef = formatSharedSavedSecretRefV1('preset-launch-secret');
        const savedValue = 'fixture-saved-start-token';
        const reviewId = 'guest-review-discussion';
        const reviewChild = variant.startsWith('Review child') || reviewRoundWithEnvironment;
        const reviewDataKey = new Uint8Array(32).fill(76);
        const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const reviewDataEncryptionKey = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
            purpose: 'review', contentRoot: deriveAccountContentRootV2(secret), dataKey: reviewDataKey, randomBytes: getRandomBytes,
        }));
        const readReview = vi.spyOn(captured, 'openArtifactForCarriedAsk');
        if (reviewChild || reviewReplay) readReview.mockImplementation(async id => ({
            dataKey: reviewDataKey, dataEncryptionKey: reviewDataEncryptionKey,
            artifact: { rawHeader: { kind: 'review.v1', v: 1, title: 'Review',
                reviewId: variant === 'Review child offered a different record' ? 'different-review' : id } },
        }) as never);
        const chosenAgent = { pluginId: ownCodex.service.pluginId, localId: 'codex' };
        const purpose = { consumer: chosenAgent, purpose: 'model_upstream_api_key' };
        let authored: { definition: unknown; inputs?: Record<string, JsonValue> } | undefined;
        if (variant.endsWith('Preset') || reviewChild || replay) {
            const { sealProfileRecordContentV1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
            const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
            const { buildReviewStepsWorkflowV1 } = await import('@happier-dev/protocol/workflows/builtins/reviewAndConverge');
            const { ReviewStartInputSchema } = await import('@happier-dev/protocol/reviews/reviewStart');
            const preset = { v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Guest reviewer',
                ...(usesSaved ? { envVarRequirements: [{ name: 'START_TOKEN', kind: 'secret', required: true }] } : {}),
                createdAt: 1, updatedAt: 2, preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
                ...(typedSecret ? { extraEnvironmentVariables: [{ name: 'START_TOKEN', value: typedSecret, isSecret: true }] } : {}),
                ...(replayWithReplacement ? {} : { connectedAccounts: [{ purpose, choice: { account: 'personal', target: { kind: 'account',
                    account: { service: ownCodex.service, accountId: replay ? 'newly-selected-account' : 'own-account' } } } }] }),
            };
            const artifactId = 'cddc7f1f-e1db-4e8f-a142-03f46d536f54';
            if (replaysPreset) {
                const { createArtifactStoreBoundary, createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
                const { LaunchProfileArtifactV1Schema, buildLaunchProfileArtifactHeaderV1 } = await import('@happier-dev/protocol/launchProfiles/launchProfileArtifactV1');
                const content = LaunchProfileArtifactV1Schema.parse({ kind: 'launch-profile.v1', profile: preset });
                const ownerAccountId = 'preset-owner';
                const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => captured.accountId, encryptionMode: 'e2ee' });
                artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
                    id: artifactId, isDecrypted: true, rawHeader: buildLaunchProfileArtifactHeaderV1(content),
                    body: JSON.stringify(content), title: preset.name, seq: 1, headerVersion: 1, createdAt: 1, updatedAt: 1,
                }, ownerAccountId));
                artifacts.seedAccountGrant(artifactId, captured.accountId, 'view');
                homes.answer(serverId, 'POST /v1/artifacts/read', { select: async body => ({
                    body: await (await artifacts.handle('/v1/artifacts/read', {
                        method: 'POST', body: JSON.stringify(body),
                    }))!.json(),
                }) });
            }
            const profile = ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true, promptStack: [],
                secretBindings: usesSaved ? { START_TOKEN: savedRef } : {},
                definition: replaysPreset ? { kind: 'artifact', artifactId } : { kind: 'inline', profile: preset },
            });
            const sealing = { mode: 'e2ee' as const, randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
            homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, variant === 'Workflow with a forbidden Preset'
                ? { status: 403, body: { error: 'forbidden' } }
                : { body: {
                row: { status: 'present', revision: 4, content: typedSecret ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    ...sealing, kind: 'account_profile_record', payload: profile,
                }) } : sealProfileRecordContentV1({ ...sealing, record: profile }) },
                transferControl: { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...sealing,
                    record: { v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [] } }) },
            } });
            if (!replay) authored = reviewChild && !reviewRoundWithEnvironment
                ? buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review it.',
                    reviewers: [{ kind: 'agent', choice: { kind: 'preset', presetId, presetName: 'Guest reviewer' },
                        placement: { executionTarget: { serverId: root.serverIdentityId, machineId }, directory: { kind: 'path', path: '/repo' } } }],
                }), { reviewId, roundOrdinal: 1 })
                : { definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'guest-work',
                    document: { text: 'Go' }, execution: { profileId: presetId,
                        ...(environmentVariables ? { conversation: { kind: 'fresh' }, environmentVariables } : {}) } }] } };
        }
        if (standalone) authored = { definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'guest-work',
            document: { text: 'Go' }, execution: { agentTarget: { kind: 'agent', identity: chosenAgent },
                secretReferenceOverlay: { v: 1, bindings: { START_TOKEN: { ref: savedRef, revision: 2 } } } } }] } };
        if (twoReviewers) {
            const { compileReviewLauncherInput } = await import('@/components/sessions/runs/launcher/reviewLauncherSelection');
            const { buildReviewStepsWorkflowV1 } = await import('@happier-dev/protocol/workflows/builtins/reviewAndConverge');
            const { ReviewStartInputSchema } = await import('@happier-dev/protocol/reviews/reviewStart');
            const runnerAgentTarget = { kind: 'agent', identity: chosenAgent };
            const input = compileReviewLauncherInput({
                sessionId: 'own-here', scope: 'repository', cwd: '/repo',
                steps: [{ kind: 'review', instructions: '', reviewers: [
                    { kind: 'engine', engineId: 'codex', runnerAgentTarget, connectedServices: ownCodexPool('pool'),
                        modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'team-model' } },
                    { kind: 'engine', engineId: 'codex', runnerAgentTarget, connectedServices: ownCodex.selection },
                ] }],
            }, 'Review it.', { serverId, sessionId: 'own-here' });
            authored = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse(input), { reviewId, roundOrdinal: 1 });
        }
        if (sharedDefaultPool) authored = { definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'step', id: 'guest-work', document: { text: 'Go' },
            execution: { agentTarget: { kind: 'agent', identity: chosenAgent } },
        }] } };
        const requesterContent = variant === 'background step with requester content';
        if (variant === 'predecessor Account with a background step' || requesterContent) {
            const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
            authored = { definition: { version: 1, inputs: [], defaults: {},
                roles: [{ roleId: 'helper', name: 'Helper', instructions: [], runsAs: { kind: 'background_run', intent: 'task' },
                    ...(requesterContent ? { engine: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: chosenAgent }) } } : {}) }],
                blocks: [{ kind: 'step', id: 'guest-work', document: { text: 'Go' }, execution: { roleId: 'helper' } },
                    ...(requesterContent ? [{ kind: 'action', id: 'guest-session', actionId: 'session.spawn_new', input: {
                        directory: { kind: 'literal', value: { kind: 'path', path: '/guest-project' } },
                        agentTarget: { kind: 'literal', value: { kind: 'agent', identity: chosenAgent } },
                    } }] : [])],
            } };
        }
        const fill = variant === 'saved secret fill';
        const fillRecipient = fill ? await (async () => {
            const { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsBrowser');
            authored = { definition: { version: 1, defaults: {}, inputs: [], blocks: [{
                kind: 'action', id: 'fill', actionId: BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1,
                input: { locator: { kind: 'literal', value: '#password' },
                    savedSecretReference: { kind: 'literal', value: { ref: 'saved-login' } } },
            }] } };
            const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
            const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
            const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
            const recoverySecret = new Uint8Array(32).fill(91);
            const pqSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
            const homeId = root.serverIdentityId;
            const recipient = installationRecipientAnswerFixture(installation, installationId);
            const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
                homeId, accountId: custodian.accountId, recoverySecret, incumbentSigningSeed: recoverySecret, pqSigningSeed,
            });
            const installationBinding = await signMachineInstallationBindingV1({
                recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(pqSigningSeed), 'base64url'),
                payload: { v: 1, homeId, accountId: custodian.accountId, machineId, installationId,
                    installationMlDsa65Pk: recipient.installationMlDsa65PublicKey, installationXWingPk: recipient.installationXWingPublicKey },
            });
            if (!installationBinding) throw new Error('Expected the signed installation binding');
            return { installationBinding, custodianRecipient };
        })() : undefined;
        const originalInput = { runId: '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d',
            ...(replayWithNewInput ? { inputs: { params: { sessionId: 'own-here' } } } : occurrenceReplay ? { inputs: {} } : {}),
            ...(occurrenceReplayWithNewRoles ? { roleOverrides: [] } : {}), source: { kind: 'inline',
            ...(occurrenceReplay ? { sourceArtifactId: savedWorkflowId, replay: { runId: sourceRunId,
                intent: 'from_occurrence', fromOccurrencePath: { scope: [], blockId: 'accepted-reviewer' },
                sourceAttemptId: 'accepted-reviewer-attempt', targetRevision: savedWorkflow.revision } } : {}),
            ...(exactTestStep ? { sourceArtifactId: savedWorkflowId, testStep: {
                fromOccurrencePath: { scope: [], blockId: 'accepted-reviewer' },
                seed: { seededFromRunId: sourceRunId, sourceAttemptId: 'accepted-reviewer-attempt' },
            } } : {}),
            ...(replay ? { replay: { runId: sourceRunId, ...(reviewReplay ? { intent: 'another_round' } : {}),
                ...(replayWithReplacement ? { reviewers: { 'step-1-reviewer-2': { kind: 'engine', engineId: 'claude',
                    connectedServices: null } } } : {}),
            } } : {}), definition: {
            version: 1, defaults: approvalProfileId ? { approvalProfileId } : {}, inputs: [],
            ...(occurrenceReplay ? { roles: [replayRole] } : {}), blocks: [
                ...(occurrenceReplay ? [] : [{ kind: 'workflow', id: 'child', workflowRef: savedWorkflowId }]),
                ...(occurrenceReplay ? [{ kind: 'step', id: 'accepted-reviewer', document: { text: 'Write it' },
                    execution: { roleId: replayRole.roleId } }] : []),
                { kind: 'step', id: 'ask', document: { text: 'Go' }, input: [], execution: { agentTarget: { kind: 'agent', identity: { pluginId: ownCodex.service.pluginId, localId: 'codex' } }, connectedServices: ownCodex.selection } },
                { kind: 'step', id: 'review', document: { text: 'Review it' }, input: [], execution: { roleId: 'reviewer' } },
                ...['mine', 'borrowed'].map(definitionId => ({ kind: 'step', id: `own-${definitionId}`, document: { text: 'Go' }, input: [],
                    execution: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId } } })),
                ...['pool', 'deleted'].map(groupId => ({ kind: 'step', id: groupId, document: { text: 'Go' }, input: [], execution: { connectedServices: ownCodexPool(groupId) } })),
                ...['own-here', 'own-elsewhere', 'shared-by-carol', 'own-other-key'].map(sessionId => ({ kind: 'action', id: sessionId, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                    input: { sessionId: { kind: 'literal', value: sessionId }, message: { kind: 'literal', value: 'Go' } } }))],
        } } };
        const input = namedModel ? { runId: originalInput.runId, source: { kind: 'saved', definitionId: savedWorkflowId, revision: savedWorkflow.revision } }
            : authored ? { runId: originalInput.runId, source: { kind: 'inline', definition: authored.definition },
            ...(authored.inputs ? { inputs: authored.inputs } : {}) } : originalInput;
        // Four Sessions on the Home. This person owns three of them; Carol owns the fourth and shared it.
        const sessionKeys = new Map(['own-here', 'own-elsewhere', 'shared-by-carol', 'own-not-named', 'own-other-key'].map(id => [id, getRandomBytes(32)] as const));
        const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { computeSessionKeyDigestV1, createSessionOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const { projectSessionAccessCapabilitiesV1 } = await import('@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1');
        const servedSession = async (id: string) => {
            const dataKey = sessionKeys.get(id)!;
            const owner = createSessionOwnerMetadataV1({ metadata: { path: '/repo', host: 'fixture', machineId: id === 'own-elsewhere' ? 'own-laptop' : machineId } });
            if (!owner.ok) throw new Error('Expected owner metadata');
            const { ownerMetadata: _plain, ...row } = createPlainSessionCurrentProjectionRecordFixture({ id });
            return { ...row, encryptionMode: 'e2ee', metadataLayoutVersion: 1, agentState: null,
                metadata: await createSessionDataKeyCipher(dataKey).seal({ v: 1, summary: { text: id, updatedAt: 1 } }),
                dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
                    contentRoot: deriveAccountContentRootV2(secret), dataKey, randomBytes: getRandomBytes })),
                ...(id === 'shared-by-carol' ? { share: { accessLevel: 'edit', canApprovePermissions: false },
                    effectiveAccess: { v: 1, level: 'edit', sources: [{ kind: 'direct', shareId: 'carols-share' }],
                        capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }) } } : { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                    material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                    // The earlier Run named a Session converted from 0.2: its record names the Session's own key, not its id.
                    ownerMetadata: { ...owner.ownerMetadata, ...(id === 'own-not-named' ? {} : { sessionId: id }),
                        sessionKeyDigest: computeSessionKeyDigestV1(id, id === 'own-other-key' ? sessionKeys.get('own-here')! : dataKey) },
                    randomBytes: getRandomBytes }) }) };
        };
        const workflowStoragePath = 'POST /v3/automations/runs/workflow-storage';
        let sourceSnapshot: unknown;
        let lostReplyInput: Pick<import('@happier-dev/protocol/workflows/actionsV1').WorkflowRunStartRequestV1, 'runId' | 'source' | 'inputs'> | undefined;
        const replayReads: string[] = [];
        if (hasReplaySource) {
            const snapshotRunId = lostReply ? input.runId : sourceRunId;
            const { LaunchProfileV2Schema } = await import('@happier-dev/protocol/profiles/v2/schema');
            const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Guest reviewer', createdAt: 1, updatedAt: 2 });
            const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
            const { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
                await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
            const { buildReviewStepsWorkflowV1 } = await import('@happier-dev/protocol/workflows/builtins/reviewAndConverge');
            const { ReviewStartInputSchema } = await import('@happier-dev/protocol/reviews/reviewStart');
            const { ActionIdSchema } = await import('@happier-dev/protocol/actions/actionIds');
            const { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
            const reviewSource = reviewReplay ? buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
                scope: 'repository', instructions: 'Review it.',
                reviewers: [
                    replayWithReplacement ? { kind: 'model', launch: {
                        executionTarget: { serverId: root.serverIdentityId, machineId }, directory: { kind: 'path', path: '/repo' },
                        agentTarget: { kind: 'agent', identity: chosenAgent }, connectedServices: ownCodex.selection,
                    } } : { kind: 'agent', choice: { kind: 'preset', presetId, presetName: 'Guest reviewer' },
                        placement: { executionTarget: { serverId: root.serverIdentityId, machineId }, directory: { kind: 'path', path: '/repo' } } },
                    { kind: 'engine', engineId: 'codex', connectedServices: replayWithReplacement ? null : ownCodex.selection },
                ],
            }), { reviewId: 'previous-review-discussion', roundOrdinal: 1 }) : undefined;
            const accepted = await materializeWorkflowAcceptedSnapshotV1({
                ...(occurrenceReplay ? { roleOverrides: sourceRoleOverrides } : {}),
                definition: reviewSource?.definition ?? { version: 1, defaults: {}, inputs: [{ name: 'params', valueType: 'json', required: true },
                    ...(replayWithParticipant ? [{ name: 'reviewer', valueType: 'json', required: true,
                        inputType: { hostType: 'agentParticipant' } }] : [])],
                    ...(occurrenceReplay ? { roles: [replayRole] } : {}),
                    blocks: [{ kind: 'step', id: 'accepted-reviewer', document: { text: 'Review the comparison' },
                        execution: occurrenceReplay ? { roleId: replayRole.roleId }
                            : replayWithParticipant ? { participant: { kind: 'input', name: 'reviewer' } } : {
                            agentTarget: { kind: 'agent', identity: chosenAgent }, connectedServices: ownCodex.selection, profileId: presetId,
                        } }] },
                context: { source: occurrenceReplay ? { kind: 'saved', definitionId: savedWorkflowId, revision: savedWorkflow.revision, savedBy: null }
                    : { kind: 'inline' }, inputs: reviewSource?.inputs ?? { params: { sessionId: 'own-not-named' },
                    ...(replayWithParticipant ? { reviewer: { kind: 'model', launch: {
                        executionTarget: { serverId: root.serverIdentityId, machineId: sourceMachineId },
                        directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent', identity: chosenAgent },
                        connectedServices: ownCodex.selection, profileId: presetId,
                    } } } : {}) },
                    machineId: sourceMachineId, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId: sourceMachineId, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
                effects: { resolveTargetAvailability: async () => true, readLaunchProfile: async id => id === presetId ? preset : null,
                    readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
                    readDefaultSessionAgentTarget: async () => ({ kind: 'agent', identity: chosenAgent }),
                },
                admission: { kind: 'user' },
            });
            if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
            if (lostReply) {
                const { prepareWorkflowRunStartV1 } = await import('@happier-dev/protocol/workflows/workflowStartPreparationV1');
                const prepared = prepareWorkflowRunStartV1({
                    definition: accepted.snapshot.definition, acceptedContext: accepted.snapshot, replay: { runId: sourceRunId },
                });
                const definition = changedRepeat ? { ...prepared.source.definition,
                    blocks: accepted.snapshot.definition.blocks.map(block => block.kind === 'step'
                        ? { ...block, document: { ...block.document, text: 'Review different work' } } : block),
                } : prepared.source.definition;
                lostReplyInput = { runId: input.runId, source: { ...prepared.source, definition }, inputs: prepared.inputs };
            }
            if (occurrenceReplay) expect(accepted.snapshot).toMatchObject({ roleOverrides: sourceRoleOverrides });
            const contentRoot = deriveAccountContentRootV2(secret);
            const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
                contentRoot, dataKey: sourceKey, randomBytes: getRandomBytes }));
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'e2ee', runDataKey: sourceKey, randomBytes: getRandomBytes, acceptedSnapshot: accepted.snapshot,
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: captured.accountId,
                    runId: variant === 'unreadable encrypted replay' ? input.runId : snapshotRunId },
            }));
            const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
            const run = createWorkflowRunSummaryFixture({ id: snapshotRunId, ownerAccountId: captured.accountId, machineId: sourceMachineId,
                ...(occurrenceReplay || exactTestStep ? { sourceArtifactId: savedWorkflowId } : {}) });
            sourceSnapshot = { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus: {
                runId: snapshotRunId, ownerAccountId: captured.accountId, visibleTeamId: null, encryptionMode: 'e2ee', access: 'owner',
                ownerAccountCurrentness: { mode: 'e2ee', version: 1,
                    contentKeyFingerprint: createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials).contentKeyFingerprint },
                dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [],
            } };
            homes.answer(serverId, workflowStoragePath, lostReply ? { select: body => {
                const { runId } = body as { runId: string };
                replayReads.push(runId);
                return runId === input.runId ? { body: sourceSnapshot } : { status: 404, body: { error: 'run_not_found' } };
            } } : { body: sourceSnapshot });
        }
        const askedSessions = vi.fn();
        const servedSessions = new Map(await Promise.all([...sessionKeys.keys()].map(async id => [id, await servedSession(id)] as const)));
        homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: body => {
            const { sessionIds } = body as { sessionIds: string[] };
            askedSessions([...sessionIds].sort());
            return { body: { results: sessionIds.map(sessionId => ({ sessionId, detail: { status: 200, body: { session: servedSessions.get(sessionId) } } })) } };
        } });
        await installOwnCodexAccount(captured);
        if (requesterContent || reviewWithReceipt || variant === 'signed encrypted' || sharedDefaultPool) {
            await answerRequesterStartContent({
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            }, requesterContent || reviewWithReceipt, true);
        } else {
            await answerChangedReviewer(secret);
        }
        if (requesterContent) await answerOwnProject(machineId, '/guest-project', { PRIVATE_GUEST_VARIABLE: 'private-value' }, secret);
        else homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        let sharedPoolModel: ReturnType<typeof answerBorrowedCodexPool> | undefined;
        if (sharedDefaultPool) {
            await answerSavedCodexDefaultPool({ material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
            sharedPoolModel = answerBorrowedCodexPool({ teamId: 'lending-team', resourceId: 'lent-sign-in' }, 'brokered', poolName);
        } else if (twoReviewers) {
            sharedPoolModel = answerBorrowedCodexPool({ teamId: 'lending-team', resourceId: 'lent-sign-in' }, 'brokered', poolName);
        } else homes.answer(serverId, 'GET /v4/connect/qualified/group', { select: ownCodexPoolAnswer });
        const ownAgents = await answerOwnAgents({ material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
            randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) }, custodian.accountId);
        let savedSecretVersion = { value: savedValue, revision: 2 };
        if (usesSaved) homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { select: () => ({ body: { resources: deleted ? [] : [{
            resourceId: 'preset-launch-secret', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Start', kind: 'token', value: savedSecretVersion.value } },
            entry: { ref: savedRef, source: 'shared_resource', relationship: borrowed ? 'recipient' : 'owner',
                ownerAccountId: borrowed ? 'other-account' : captured.accountId, name: 'Start', kind: 'token',
                revision: savedSecretVersion.revision, materialStatus: 'ready',
                capabilities: { use: true, rename: !borrowed, rotate: !borrowed, manageAccess: !borrowed, delete: !borrowed } },
        }] } }) });
        if (!sharedDefaultPool) homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'absent' } });
        homes.answer(serverId, 'POST /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'updated', revision: 1, cursor: 1 } });
        // Two of this person's rules: one about starting Sessions, one about something else.
        const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
        const { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } = await import('@happier-dev/protocol/automations/automationActionTriggerV1');
        const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
        const rule = (triggerId: string, ruleActionId: string) => ({ kind: 'action' as const, phase: 'before' as const, mode: 'notify' as const,
            actionIds: [ruleActionId], filter: { v: 1 as const, all: [{ op: 'eq' as const, field: '/machineId', value: `private ${triggerId}` }] } });
        const ruleRow = (triggerId: string, ruleActionId: string) => ({ automationId: 'own-rules', triggerId, triggerRevision: 4,
            workflowId: 'rule-workflow', workflowRevision: 1, ownerAccountId: captured.accountId, actionIds: [ruleActionId], phase: 'before', mode: 'notify',
            ownDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                binding: { v: 1, automationId: 'own-rules', triggerId: AutomationTriggerIdSchema.parse(triggerId), triggerRevision: 4, triggerKind: 'action' }, definition: rule(triggerId, ruleActionId) }) });
        homes.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: { v: 1, rows: [
            ruleRow('before-session', 'session.spawn_new'), ruleRow('before-archive', 'session.archive')] } });
        const requesterDisclosure = { custodianAccountId: custodian.accountId, effectiveAccessClass: 'full' as const };
        const actionPath = `/v1/actions/${actionId}`;
        const authorizationPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: predecessor ? null : 1 }),
                material: predecessor ? { type: 'legacy', secret } : { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                payload: { workDepthLimit: 3, actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [] },
                    ...(approvalChoice ? { [stepActionId]: { approvalRequiredSurfaces: approvalChoice === 'chosen Allow' ? ['agent'] : [] } } : {}) } },
                    ...(requesterContent || variant === 'encrypted replay' ? { scmGitIdentity: { email: 'requester@example.com' } } : {}) },
            }) } } });
        homes.answer(serverId, authorizationPath, { select: body => {
            const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (contentKeyChanged) {
                const newCredentials = { token: captured.credentials.token, secret: encodeBase64(new Uint8Array(32).fill(73), 'base64url') };
                homes.answer(serverId, '/v1/account/encryption/currentness', { body: {
                    ...createAccountEncryptionCurrentnessFixtureForCredentials(newCredentials), version: 2, accountScopedWriteV2At: null,
                } });
            }
            return { body: { v: 1, token: 'home-workflow-proof',
                installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
                    accountEncryptionMode: variant === 'signed plain' ? 'plain' : 'e2ee', custodianAccountId: custodian.accountId,
                    fullRequesterStart: true, workflowRequesterConfirmation: variant === 'another Run answered' && workflowRequesterConfirmation
                        ? { ...workflowRequesterConfirmation, runId: 'another-run' } : workflowRequesterConfirmation,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                ...(variant === 'signed plain' ? {} : { installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full',
                    ...fillRecipient, ...(variant === 'other installation key' ? { installationId: 'another-installation' } : {}) } }),
            } };
        } });
        const received = vi.fn();
        homes.answer(serverId, actionPath, { select: body => {
            received(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).executionAuthorization);
            return { body: {} };
        } });

        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input: lostReplyInput ?? input, authority: 'present_user', workflowRequesterDisclosure: requesterDisclosure,
            ...(reviewChild || reviewReplay ? { reviewDiscussionId: reviewId } : {}),
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
        });

        if (sharedPoolModel) {
            expect(received, JSON.stringify(dispatched)).toHaveBeenCalledOnce();
            const authorization = received.mock.calls[0]![0];
            const opened = openExternalActionRequesterAccountContextV1({ authorization, machineId, installationId,
                serverIdentityId: root.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey),
                purpose: { kind: 'external_action' }, includeInvocation: true });
            const signIns = opened?.workflowRunBirth?.signIns;
            if (twoReviewers) {
                const { WorkflowRunStartRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
                const { readWorkflowRunSignInNeedsV1 } = await import('@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1');
                const { projectWorkflowStepPoolSignInV1, selectWorkflowStepSignInGrantsV1 } =
                    await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
                const { poolModelChoices } = readWorkflowRunSignInNeedsV1({ request: WorkflowRunStartRequestV1Schema.parse(input), savedSources: [] });
                const choices = poolModelChoices.filter(choice => choice.connectedServices);
                const projected = choices.map(choice => projectWorkflowStepPoolSignInV1(signIns, choice));
                expect(projected).toMatchObject([
                    { ok: true, teamCredentialModel: sharedPoolModel },
                    { ok: true, connectedServices: ownCodex.selection, teamCredentialModel: undefined },
                ]);
                expect(selectWorkflowStepSignInGrantsV1(signIns, ownCodex.selection)).toMatchObject({
                    ok: true, selected: [{ credential: { service: ownCodex.service, accountId: 'own-account' } }],
                });
                return;
            }
            expect(signIns?.pools).toContainEqual({
                service: ownCodex.service, groupId: 'pool', poolName, models: [
                    { agentTargetKey: sharedPoolModel.agentTargetKey, selection: sharedPoolModel },
                ],
            });
            expect(signIns?.accounts).toEqual([]);
            return;
        }
        if (contentKeyChanged) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 're_link_required' });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        if (lostReply) {
            if (changedRepeat) {
                expect(dispatched).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
            } else {
                expect(dispatched).toMatchObject({ ok: true, result: { admission: 'existing', run: { id: input.runId, ownerAccountId: captured.accountId } } });
            }
            expect(replayReads).toEqual([sourceRunId, input.runId]);
            expect(received).not.toHaveBeenCalled();
            return;
        }
        if (variant === 'unreadable encrypted replay') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        if (variant === 'Review child offered a different record') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'review_record_unavailable', effectAttempted: false });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        if (variant === 'Workflow with a forbidden Preset') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'profile_launch_unavailable', effectAttempted: false,
                details: { profileId: presetId, reason: 'forbidden' } });
            expect(received).not.toHaveBeenCalled();
            const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
                // The Workflow host port forwards the Account transport's response.
                workflowAction: async () => dispatched as Awaited<ReturnType<WorkflowActionExecute>>,
            }), captured.accountId);
            const returned = await executor.executeConfirmed(WORKFLOW_RUN_START_ACTION_ID_V1, input, { surface: 'ui' });
            expect(returned).toMatchObject(dispatched);
            if (returned.ok) throw new Error('Expected Preset refusal');
            const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
            const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
            const { preloadTranslations, t } = await import('@/text');
            await preloadTranslations('en');
            const presented = resolveWorkflowProblemPresentation(new WorkflowActionError({
                message: returned.error, rawCode: returned.errorCode, rawDetails: returned.details, actionFailure: returned,
            }), 'start');
            expect(presented.message).toContain(t('artifacts.teamReferences.kinds.preset'));
            expect(presented.message).toContain(t('artifacts.notFoundReason'));
            expect(presented.message).not.toContain(presetId);
            return;
        }
        if (deleted || borrowed) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', effectAttempted: false,
                details: { name: 'START_TOKEN', reason: deleted ? 'unavailable' : 'not_shareable' } });
            expect(received).not.toHaveBeenCalled();
            expect(JSON.stringify(dispatched).includes(savedValue)).toBe(false);
            return;
        }
        if (variant === 'other installation key') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'target_unavailable',
                failureCause: { errorCode: 'machine_key_changed' }, effectAttempted: false });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        if (variant !== 'signed encrypted' && !approvalChoice && !hasReplaySource && !authored && !namedModel) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        expect(received, JSON.stringify(dispatched)).toHaveBeenCalledOnce();
        const authorization = received.mock.calls[0]![0];
        const address = { authorization, machineId, installationId, serverIdentityId: root.serverIdentityId,
            installationXWing: installationXWingFixture(installation.secretKey), purpose: { kind: 'external_action' as const }, includeInvocation: true as const };
        const opened = openExternalActionRequesterAccountContextV1(address);
        if (!opened?.workflowRunBirth) throw new Error('Expected the Run key');
        if (fill) {
            const { startChoicesReceipt } = opened.workflowRunBirth;
            expect(startChoicesReceipt).toBeTruthy();
            const { readWorkflowRunStartRecipientV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
            const { computeMachineInstallationKeyFingerprintsV1 } = await import('@happier-dev/protocol/machines/identity/installationKeySchemas');
            expect(readWorkflowRunStartRecipientV1(deriveAccountContentRootV2(secret), {
                serverIdentityId: root.serverIdentityId, accountId: root.accountId, installationId, runId: input.runId,
            }, startChoicesReceipt!)).toEqual({ custodianAccountId: custodian.accountId, pin: { machineId,
                ...computeMachineInstallationKeyFingerprintsV1({
                    installationMlDsa65PublicKey: decodeBase64(installationRecipientAnswerFixture(installation, installationId).installationMlDsa65PublicKey, 'base64url'),
                    installationXWingPublicKey: decodeBase64(installationRecipientAnswerFixture(installation, installationId).installationXWingPublicKey, 'base64url'),
                }) } });
            return;
        }
        const { deriveScopedWorkProofKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        expect(opened.guestWorkKey === encodeBase64(deriveScopedWorkProofKeyV1(deriveAccountContentRootV2(secret), {
            homeId: root.serverIdentityId, accountId: root.accountId, installationId,
        }))).toBe(true);
        if (exactTestStep) {
            expect(homes.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(1);
            expect(opened.workflowReplaySourceKey?.runId).toBe(sourceRunId);
            expect(opened.workflowReplaySourceKey?.runDataKey === encodeBase64(sourceKey)).toBe(true);
            expect(opened.workflowRunBirth.runDataKey === encodeBase64(sourceKey)).toBe(false);
            return;
        }
        if (chosenPolicy && approvalProfileId) {
            const { bindApprovalProfileV1 } = await import('@happier-dev/protocol/actions/approvalProfileArtifactV1');
            const { resolveProfiledActionsSettingsV1 } = await import('@happier-dev/protocol/actions/approvalProfiles');
            const { resolveExecutorActionsSettingsV1 } = await import('@/sync/domains/settings/actionsSettings');
            const { settingsParse } = await import('@/sync/domains/settings/settings');
            const { approvalProfiles } = opened.workflowRunBirth;
            const defaultSettings = resolveExecutorActionsSettingsV1(settingsParse((await captured.readRawSettingsSnapshot()).raw));
            expect(approvalProfiles).toEqual([{ id: approvalProfileId, ...chosenPolicy }]);
            expect(defaultSettings.actions[stepActionId]?.approvalRequiredSurfaces ?? []).toEqual(
                approvalChoice === 'chosen Allow' ? ['agent'] : []);
            const binding = bindApprovalProfileV1(approvalProfiles?.map(profile => ({ id: profile.id, profile })) ?? [], approvalProfileId);
            const effective = resolveProfiledActionsSettingsV1(defaultSettings, approvalProfileId, {
                actionId: stepActionId, boundProfile: binding,
            });
            expect(effective.settings.actions[stepActionId]?.approvalRequiredSurfaces ?? []).toEqual(
                approvalChoice === 'chosen Ask' ? ['agent'] : []);
            expect(JSON.stringify(authorization)).not.toContain(chosenPolicy.name);
            return;
        }
        if (requesterContent || reviewWithReceipt) {
            expect(opened.workflowRunBirth.signIns?.startContentOmissions).toEqual(
                requesterContent ? ['skill', 'prompt_library', 'mcp_server', 'git_identity', 'project_setup'] : ['skill', 'prompt_library', 'mcp_server']);
            expect(opened.workflowRunBirth.launchFacts).not.toHaveProperty('skillsIncomplete');
            expect(opened.workflowRunBirth.launchFacts).not.toHaveProperty('promptsIncomplete');
            if (requesterContent) {
                expect(JSON.stringify(opened.workflowRunBirth)).not.toContain('PRIVATE_GUEST_VARIABLE');
                return;
            }
        }
        if (predecessor) {
            const root = deriveAccountContentRootV2(secret);
            const carried = JSON.stringify(opened);
            expect([secret, root].some(key =>
                carried.includes(encodeBase64(key)) || carried.includes(encodeBase64(key, 'base64url')))).toBe(false);
            expect(opened.workflowRunBirth.launchFacts).toMatchObject({ workDepthLimit: 3 });
            if (namedModel) {
                expect(opened.workflowRunSources).toEqual([savedWorkflow]);
                expect(opened.workflowRunBirth.signIns?.providers).toMatchObject([
                    { connectionId: providerConnectionId, content: { catalog: { connections: [{ id: providerConnectionId }] } } },
                ]);
            }
            return;
        }
        if (reviewReplay) {
            expect(opened.workflowRunBirth.reviewKey).toMatchObject({ discussionId: reviewId, reviewDataKey: encodeBase64(reviewDataKey) });
            expect(readReview.mock.calls.map(([id]) => id)).toEqual([reviewId]);
            expect(opened.workflowRunBirth.launchProfiles).toBeUndefined();
            expect(opened.workflowRunBirth.signIns?.accounts).toEqual([
                expect.objectContaining({ account: { service: ownCodex.service, accountId: 'own-account' } }),
            ]);
            expect(opened.workflowReplaySourceKey).toEqual({ runId: sourceRunId, runDataKey: encodeBase64(sourceKey) });
            return;
        }
        if (authored) {
            const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
            const { ActionIdSchema } = await import('@happier-dev/protocol/actions/actionIds');
            const { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
            const { readWorkflowRunLaunchProfileV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
            const { openWorkflowStartEnvironmentsV1, selectWorkflowStepSignInGrantsV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
            const birth = opened.workflowRunBirth;
            const startSecret = typedSecret ?? (usesSaved ? savedValue : undefined);
            const sealedContent = birth.signIns?.startEnvironments;
            const scope = { homeId: root.serverIdentityId, accountId: root.accountId, runId: input.runId, installationId };
            const recipientXWingSeed = installationXWingSeedFixture(installation.publicKey);
            const environments = typeof sealedContent === 'string'
                ? await openWorkflowStartEnvironmentsV1({ sealedContent, scope, recipientXWingSeed }) : undefined;
            if (startSecret) {
                expect(environments?.[0]?.values.START_TOKEN === startSecret).toBe(true);
                expect(JSON.stringify(birth).includes(startSecret)).toBe(false);
                expect(JSON.stringify(birth.launchProfiles ?? []).includes(startSecret)).toBe(false);
                expect(JSON.stringify(authorization).includes(startSecret)).toBe(false);
            }
            if (standalone) {
                expect(birth.launchProfiles).toBeUndefined();
                expect(environments?.[0]?.selection.secretReferenceOverlay?.bindings.START_TOKEN).toEqual({ ref: savedRef, revision: 2 });
                const { parseWorkflowDocumentYamlIngressV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
                const { openRetainedArmedWorkflowV1, sealKeptWorkflowStartV1 } =
                    await import('@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1');
                const { selectRunStartEnvironmentV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
                const { prepareKeptWorkflowPresets } = await import('@/sync/ops/actions/prepareKeptWorkflowPresets');
                const { settingsParse } = await import('@/sync/domains/settings/settings');
                const imported = await parseWorkflowDocumentYamlIngressV1(JSON.stringify({
                    kind: 'happier.workflow', version: 1, definition: authored.definition,
                }));
                if (!imported.ok) throw new Error('The authored Workflow could not be imported');
                const definition = { inlineDefinition: imported.document.definition, executionTarget: { kind: 'session' as const },
                    workspace: { directory: '/repo' } };
                const workflowCopy = { children: {} };
                const { startEnvironments, launchProfiles } = await prepareKeptWorkflowPresets(captured, { triggerId: 'schedule', definition, workflowCopy }, false);
                const holder = { homeId: root.serverIdentityId, accountId: captured.accountId, machineId, installationId,
                    automationId: 'saved-schedule', triggerId: 'schedule' };
                const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials);
                const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
                const { verified: recipient } = await makeSignedAccountResourceRecipient({
                    homeId: root.serverIdentityId, accountId: captured.accountId, recoverySecret: secret });
                const sealedStart = await sealKeptWorkflowStartV1({
                    start: { automationId: holder.automationId, triggerId: holder.triggerId, templateVersion: 1,
                        content: definition, workflowCopy, launchProfiles,
                        signIns: { accounts: [], defaultsByAgentTargetKey: {}, startEnvironments } },
                    contentRoot: deriveAccountContentRootV2(secret), settings: settingsParse({}),
                    computer: { ...holder, installationXWingPublicKey: installationRecipientAnswerFixture(installation, installationId).installationXWingPublicKey },
                    runKeyCensus: { ownerAccountId: captured.accountId, ownerAccountCurrentness: { mode: 'e2ee', version: 1,
                        contentKeyFingerprint: currentness.contentKeyFingerprint },
                        ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipient.publicKey), bindingFingerprint: recipient.bindingFingerprint } },
                    armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', randomBytes: getRandomBytes,
                });
                const kept = await openRetainedArmedWorkflowV1({ sealedStart, holder, installationXWingSeed: recipientXWingSeed });
                const selector = { secretReferenceOverlay: { v: 1 as const, bindings: { START_TOKEN: { ref: savedRef, revision: 2 } } } };
                expect(selectRunStartEnvironmentV1(kept?.signIns?.startEnvironments, selector)?.values.START_TOKEN === savedValue).toBe(true);
                expect(await openRetainedArmedWorkflowV1({ sealedStart, holder: { ...holder, installationId: 'other-installation' },
                    installationXWingSeed: recipientXWingSeed })).toBeNull();
                expect(sealedStart.includes(savedValue)).toBe(false);
                return;
            }
            expect(birth).toMatchObject(reviewChild ? { reviewKey: { discussionId: reviewId,
                reviewDataKey: encodeBase64(reviewDataKey), dataEncryptionKey: reviewDataEncryptionKey } } : {});
            if (reviewChild) {
                const { openRunStartChoicesReceiptV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
                const receipt = birth.startChoicesReceipt;
                if (!receipt) throw new Error('Review start did not carry its start choices receipt');
                const receiptScope = { serverIdentityId: root.serverIdentityId, accountId: captured.accountId, installationId, runId: input.runId };
                const contentRoot = deriveAccountContentRootV2(secret);
                const { deriveRunStartChoicesReceiptKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
                const { decryptSecretStringV1 } = await import('@happier-dev/protocol/crypto/settingsSecretStringsV1');
                const key = deriveRunStartChoicesReceiptKeyV1(contentRoot, receiptScope);
                const plaintext = decryptSecretStringV1({ t: 'enc-v1', c: receipt }, key);
                if (plaintext === null) throw new Error('Review start choices were unreadable');
                expect(JSON.parse(plaintext)).toEqual(expect.arrayContaining([{ reviewId }]));
                expect(openRunStartChoicesReceiptV1(contentRoot, receiptScope, receipt)).toEqual(expect.arrayContaining([
                    expect.objectContaining({ selector: { profileId: presetId,
                        ...(reviewRoundWithEnvironment ? { environmentVariableNames: ['REGION'] } : {}) } }),
                    expect.objectContaining({ reviewId }),
                ]));
                expect(openRunStartChoicesReceiptV1(contentRoot, { ...receiptScope, accountId: custodian.accountId }, receipt)).toBeNull();
                expect(openRunStartChoicesReceiptV1(contentRoot, { ...receiptScope, runId: sourceRunId }, receipt)).toBeNull();
                expect(openRunStartChoicesReceiptV1(contentRoot, { ...receiptScope, installationId: 'other-installation' }, receipt)).toBeNull();
                expect(openRunStartChoicesReceiptV1(contentRoot, { ...receiptScope, serverIdentityId: 'other-home' }, receipt)).toBeNull();
            } else expect(birth).not.toHaveProperty('reviewKey');
            expect(birth.launchProfiles?.map(({ id }) => id)).toEqual([presetId]);
            const carried = JSON.stringify(opened);
            expect([secret, deriveAccountContentRootV2(secret)].some(key =>
                carried.includes(encodeBase64(key)) || carried.includes(encodeBase64(key, 'base64url')))).toBe(false);
            const accepted = await materializeWorkflowAcceptedSnapshotV1({
                definition: authored.definition, admission: { kind: 'user' },
                context: { source: { kind: 'inline' }, inputs: authored.inputs ?? {},
                    machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
                    workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } },
                effects: { resolveTargetAvailability: async () => true,
                    readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
                    readLaunchProfile: async id => readWorkflowRunLaunchProfileV1(birth, id),
                    readSetupConnectedServiceFacts: async () => ({ purposes: [{ purpose, service: ownCodex.service, target: null, teamResource: null }] }) },
            });
            expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, snapshot: { materializedLeaves: expect.arrayContaining([
                expect.objectContaining({ blockId: variant === 'Review child with a chosen Preset' ? 'step-1-reviewer-1' : 'guest-work',
                    selection: expect.objectContaining({ agentTarget: { kind: 'agent', identity: chosenAgent },
                        connectedServices: ownCodex.selection }) }),
            ]) } });
            expect(selectWorkflowStepSignInGrantsV1(birth.signIns, ownCodex.selection)).toMatchObject({
                ok: true, selected: [{ credential: { service: ownCodex.service, accountId: 'own-account' } }],
            });
            if (reviewWithReceipt || replaysPreset) {
                const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
                const { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
                    await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
                if (!accepted.ok || !('origin' in accepted.snapshot) || !birth.startChoicesReceipt) throw new Error('Accepted Workflow start is missing its start choices receipt');
                const runId = input.runId;
                const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials);
                const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: 'e2ee', runDataKey: decodeBase64(birth.runDataKey, 'base64'), randomBytes: getRandomBytes,
                    acceptedSnapshot: { ...accepted.snapshot, startChoicesReceipt: birth.startChoicesReceipt },
                    binding: { v: 1, purpose: 'accepted_snapshot', accountId: captured.accountId, runId },
                }));
                homes.answer(serverId, workflowStoragePath, { body: {
                    run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: captured.accountId, machineId }),
                    acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus: {
                        runId, ownerAccountId: captured.accountId, visibleTeamId: null, encryptionMode: 'e2ee', access: 'owner',
                        ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: currentness.contentKeyFingerprint },
                        dataEncryptionKey: birth.dataEncryptionKey, callerDataEncryptionKey: birth.dataEncryptionKey, recipients: [],
                    },
                } });
                savedSecretVersion = { value: 'fixture-rotated-token', revision: 3 };
                const nextRunId = 'ada793c2-d4ee-4ee9-8938-d4619c526ee0';
                const { prepareWorkflowRunStartV1 } = await import('@happier-dev/protocol/workflows/workflowStartPreparationV1');
                const { readWorkflowRunStartForNewComputer } = await import('@/components/workflows/run/useWorkflowRunNowController');
                const rerunStart = prepareWorkflowRunStartV1({
                    definition: accepted.snapshot.authoredDefinition,
                    acceptedContext: accepted.snapshot,
                    replay: { runId, ...(reviewWithReceipt ? { intent: 'another_round' } : {}) },
                });
                const runAgain = (nextId: string) => executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding: root,
                    input: readWorkflowRunStartForNewComputer({ runId: nextId, ...rerunStart }),
                    authority: 'present_user', workflowRequesterDisclosure: requesterDisclosure,
                    ...(reviewWithReceipt ? { reviewDiscussionId: reviewId } : {}),
                    machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
                });
                const rerunResult = await runAgain(nextRunId);
                expect(received, JSON.stringify(rerunResult)).toHaveBeenCalledTimes(2);
                const nextBirth = openExternalActionRequesterAccountContextV1({ ...address,
                    authorization: received.mock.calls[1]![0] })?.workflowRunBirth;
                if (replaysPreset) {
                    const { prepareRestrictedStartLaunchProfileV1 } = await import('@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1');
                    await expect(prepareRestrictedStartLaunchProfileV1(presetId, async id => readWorkflowRunLaunchProfileV1(nextBirth, id)))
                        .resolves.toMatchObject({ ok: true, launchProfile: { id: presetId, preferredAgentTargetKey: 'agent:happier.agent.codex/codex' } });
                }
                const nextEnvironment = nextBirth?.signIns?.startEnvironments;
                const nextEnvironments = typeof nextEnvironment === 'string' ? await openWorkflowStartEnvironmentsV1({
                    sealedContent: nextEnvironment, scope: { ...scope, runId: nextRunId }, recipientXWingSeed,
                }) : undefined;
                expect(nextEnvironments?.length).toBe(1);
                const { selectRunStartEnvironmentV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
                const step = accepted.snapshot.materializedLeaves.find(leaf => leaf.kind === 'step');
                const stepLaunch = step?.participant?.kind === 'model' ? step.participant.launch : step?.selection;
                expect(stepLaunch).toMatchObject({ profileId: presetId, ...(environmentVariables ? { environmentVariables } : {}) });
                if (!stepLaunch) throw new Error('Expected the accepted step launch');
                expect(selectRunStartEnvironmentV1(environments ?? undefined, stepLaunch)?.values.START_TOKEN === savedValue).toBe(true);
                expect(selectRunStartEnvironmentV1(nextEnvironments ?? undefined, stepLaunch)?.values.START_TOKEN === savedSecretVersion.value).toBe(true);
                if (typeof nextEnvironment !== 'string') throw new Error('Expected sealed start values');
                expect(await openWorkflowStartEnvironmentsV1({ sealedContent: nextEnvironment, scope, recipientXWingSeed })).toBeNull();
                expect(await openWorkflowStartEnvironmentsV1({ sealedContent: nextEnvironment,
                    scope: { ...scope, runId: nextRunId, installationId: 'other-installation' }, recipientXWingSeed })).toBeNull();
                expect(JSON.stringify(received.mock.calls[1]).includes(savedSecretVersion.value)).toBe(false);
                if (replaysPreset) {
                    homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { status: 403, body: { error: 'forbidden' } });
                    await expect(runAgain('5b0c0f7e-8f43-4a53-9f5f-0b2a7a4b8c12')).resolves.toMatchObject({
                        ok: false, errorCode: 'profile_launch_unavailable', effectAttempted: false,
                        details: { profileId: presetId, reason: 'forbidden' },
                    });
                    expect(received).toHaveBeenCalledTimes(2);
                }
            }
            return;
        }
        expect(opened.credentials.token === createOtherComputerSignInTokenForTests(captured.accountId, machineId)).toBe(true);
        expect(opened.credentials.accountXWingPublicKey).toBeDefined();
        const contentRoot = deriveAccountContentRootV2(secret);
        const { runDataKey, dataEncryptionKey } = opened.workflowRunBirth;
        if (otherComputer) {
            const { createWorkflowAccountRunActionOwner } = await import('@happier-dev/protocol/actions/executor/workflowRunActions');
            const { WorkflowRunStartRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
            const { admitHeldWorkflowRunEncryptionV1 } = await import('@happier-dev/protocol/workflows/workflowRunDataKeyV1');
            const encryption = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: { mode: 'e2ee', version: 1,
                contentKeyFingerprint: createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials).contentKeyFingerprint } },
            { runId: input.runId, birth: opened.workflowRunBirth,
                ...(opened.workflowReplaySourceKey ? { replaySourceKey: opened.workflowReplaySourceKey } : {}) });
            if (encryption.kind !== 'available') throw new Error('Expected the held Run');
            const owner = createWorkflowAccountRunActionOwner({
                resolveAccountId: async () => captured.accountId,
                resolveEncryption: async () => encryption,
                storage: { execute: async operation => {
                    if (operation.operation === 'get' && operation.runId === sourceRunId) return sourceSnapshot;
                    throw new Error('Unexpected Run storage operation');
                } },
                definitions: { get: async () => { throw new Error('Unexpected definition read'); } },
                normalizeAbsolutePath: path => path,
                randomBytes: getRandomBytes,
            });
            await expect(owner.execute({ actionId, input: WorkflowRunStartRequestV1Schema.parse(input),
                context: { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default',
                    externalActionTarget: { kind: 'machine', machineId } } })).rejects.toMatchObject({ code: 'waiting_for_keys' });
            expect(opened.workflowReplaySourceKey === undefined).toBe(true);
        } else if (hasReplaySource) {
            if (variant === 'encrypted replay') expect(opened.workflowRunBirth.signIns?.startContentOmissions).toContain('git_identity');
            expect(opened.workflowRunBirth.launchProfiles).toBeUndefined();
            expect(opened).toMatchObject({ workflowReplaySourceKey: { runId: sourceRunId, runDataKey: encodeBase64(sourceKey) } });
            expect(JSON.stringify(authorization).includes(encodeBase64(sourceKey))).toBe(false);
        } else {
            expect(opened).not.toHaveProperty('workflowReplaySourceKey');
        }
        expect(homes.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(hasReplaySource ? 1 : 0);
        expect(encodeBase64(openEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot,
            envelope: decodeBase64(dataEncryptionKey, 'base64') })!) === runDataKey).toBe(true);
        // That computer opens neither the person's Settings nor their saved Workflow, so the start brings both.
        expect(opened.workflowRunBirth.launchFacts).toMatchObject({ workDepthLimit: 3 });
        if (variant === 'signed encrypted') {
            expect(opened.workflowRunBirth.launchFacts).not.toHaveProperty('skillsIncomplete');
            expect(opened.workflowRunBirth.launchFacts).not.toHaveProperty('promptsIncomplete');
        }
        expect(opened.workflowRunSources ?? []).toEqual(replay ? [] : [savedWorkflow]);
        expect(opened.workflowRunBirth.roles).toEqual({ changes: { status: 'ready', overrides: { reviewer: changedReviewer } },
            own: { status: 'ready', entries: [] }, leftOut: [] });
        const accounts = [{ account: { service: ownCodex.service, accountId: 'own-account' },
            content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: ownCodex.revision,
                payload: { v: 1, values: { accessToken: 'own-access', expiresAtMs: ownCodex.expiry } } } }];
        if (replay) {
            expect(opened.workflowRunBirth.signIns?.accounts).toEqual(otherComputer ? undefined : accounts);
        } else {
            const expectedSignIns = {
                defaultsByAgentTargetKey: {}, accounts, ownAgents, pools: [{ service: ownCodex.service, groupId: 'pool', accountId: 'own-account' }],
            };
            if (occurrenceReplay) {
                expect(opened.workflowRunBirth.signIns).toMatchObject({ defaultsByAgentTargetKey: {}, accounts: [] });
                expect(opened.workflowRunBirth.signIns).not.toHaveProperty('ownAgents');
                expect(opened.workflowRunBirth.signIns).not.toHaveProperty('pools');
                if (occurrenceReplayWithNewRoles) expect(opened.workflowRunBirth.signIns?.providers).toBeUndefined();
                else expect(opened.workflowRunBirth.signIns?.providers).toMatchObject([
                    { connectionId: providerConnectionId, content: { catalog: { connections: [{ id: providerConnectionId }] } } },
                ]);
            } else expect(opened.workflowRunBirth.signIns).toMatchObject({
                ...expectedSignIns,
                startContent: { kind: 'workflow', steps: expect.arrayContaining([{ leafPath: ['own-mine'], content: {
                    skills: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:workflows' })]),
                } }]) },
            });
        }
        // That computer checks the person's rule before each step's Session, so only that rule's condition goes along.
        expect(opened.workflowRunBirth.sessionStartRules).toEqual([{ automationId: 'own-rules', triggerId: 'before-session', triggerRevision: 4,
            trigger: rule('before-session', 'session.spawn_new') }]);
        expect(JSON.stringify(opened)).not.toContain('private before-archive');
        // Only the Session this person owns on that same computer brings its key, and the Home never sees that key.
        const namedSessionId = replay && !replayWithNewInput ? 'own-not-named' : 'own-here';
        if (otherComputer) {
            expect(askedSessions).not.toHaveBeenCalled();
            expect(opened.workflowRunBirth.namedSessions).toBeUndefined();
        } else {
            // A replay uses the accepted Workflow with the new input if the person supplied one.
            expect(askedSessions).toHaveBeenCalledExactlyOnceWith(replay || occurrenceReplay
                ? [namedSessionId] : ['own-elsewhere', 'own-here', 'own-other-key', 'shared-by-carol']);
            expect(opened.workflowRunBirth).toMatchObject({ namedSessions: [{ sessionId: namedSessionId,
                dataKey: encodeBase64(sessionKeys.get(namedSessionId)!) }] });
        }
        for (const [id, key] of sessionKeys) {
            expect(JSON.stringify(opened).includes(encodeBase64(key)), id).toBe(!otherComputer && id === namedSessionId);
            expect(JSON.stringify(authorization).includes(encodeBase64(key)), id).toBe(false);
        }
        // It can ask this person under a key only their own devices derive again: the value of this Run alone.
        const { questionKey } = opened.workflowRunBirth;
        const { deriveWorkflowRunQuestionKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        expect(questionKey === encodeBase64(deriveWorkflowRunQuestionKeyV1(contentRoot, { homeId: root.serverIdentityId, runId: input.runId }))).toBe(true);
        if (!occurrenceReplay) {
            // One read for the start itself; creating the missing list of defaults needs no Settings.
            expect(homes.requestsFor('/v2/account/settings')).toHaveLength(1);
        }
        const carried = JSON.stringify(opened);
        // Whoever may read the Run finds the value in nothing the Home was given.
        expect(JSON.stringify(received.mock.calls).includes(questionKey!)).toBe(false);
        expect([secret, contentRoot].some(key => carried.includes(encodeBase64(key)) || carried.includes(encodeBase64(key, 'base64url')))).toBe(false);
    });

    async function readGuestRoundRolesOnComputer(input: {
        authorization: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionExecutionAuthorizationV1;
        installationPrivateKey: Uint8Array;
        currentness: ReturnType<typeof createAccountEncryptionCurrentnessFixtureForCredentials>;
        plainReviewer?: typeof changedReviewer;
    }) {
        const { default: axios } = await import('axios');
        const sockets = await import('../../../../cli/src/api/session/sockets');
        const { prepareRequesterAccountActionContext } = await import('../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection');
        const { readRequesterAccountActionContext, readRequesterReviewRoles } = await import('../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext');
        const { createExecutionRunAccountSettingsSnapshotResolver } = await import('../../../../cli/src/api/machine/resolveExecutionRunAccountSettingsSnapshot');
        const { prepareActiveAccountRoleOverrides } = await import('../../../../cli/src/settings/prompts/hydratePromptLibraryCatalog');
        const { readRequesterRoleOverridesV1 } = await import('@happier-dev/protocol/prompts/roles/requesterRolesV1');
        const { bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
        const { authorization } = input;
        const { accountId, custodianAccountId, machineId, installationId, serverIdentityId, accountEncryptionMode } = authorization.binding;
        if (!custodianAccountId || accountId === custodianAccountId || !installationId || !accountEncryptionMode) throw new Error('Expected a foreign round');
        const signal = new AbortController().signal;
        const serverHttpBaseUrl = 'https://guest-review-round.test';
        // The Home fixture serves HTTP. The daemon uses its fresh HTTP observation without a socket transport.
        const socket = vi.spyOn(sockets, 'createUserScopedSocketConnection').mockImplementation(() => {
            throw new Error('No socket transport in this HTTP fixture');
        });
        const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
            if (path === '/v1/account/encryption/currentness' || path === '/v1/account/encryption/seal-currentness') {
                return { status: 200, data: input.currentness };
            }
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: accountEncryptionMode, updatedAt: 1 } };
            if (input.plainReviewer && path === '/v2/account/settings') {
                return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
            }
            if (input.plainReviewer && path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
                return { status: 200, data: { status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
                    content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: { reviewer: input.plainReviewer } } } },
                }] } };
            }
            throw new Error('Unexpected daemon Home read at ' + path);
        });
        const posts = vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path !== bindExternalActionExecutionAuthorizationVerifyHttpPathV1(authorization.binding.actionId)) {
                throw new Error('Unexpected daemon Home write at ' + path);
            }
            return { status: 200, data: { ok: true } };
        });
        const readCredentials = vi.fn(async () => { throw new Error('The guest round opened the owner’s settings'); });
        const snapshots = createExecutionRunAccountSettingsSnapshotResolver({
            machineId, serverHttpBaseUrl, readCredentials, isOwnerCurrent: () => true, onSettings: () => {},
        });
        try {
            const prepared = await prepareRequesterAccountActionContext({
                authorization, purpose: { kind: 'external_action' }, machineId, installationId,
                installationPrivateKey: input.installationPrivateKey, serverId, serverIdentityId, serverHttpBaseUrl,
                isCurrent: async () => true, isRetainedCustodyCurrent: async () => true, signal,
                createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'Unused test executor' }) }),
            });
            if (!prepared) throw new Error('The computer refused the App request at admission');
            try {
                const invocation = snapshots.forInvocation({ signal, callerInputAuthorization: prepared.authorization,
                    machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId, installationId,
                        role: 'manage', encryptionMode: accountEncryptionMode } });
                if (!invocation.captureForDetachedRun) throw new Error('Expected the requester’s detached Run capture');
                const retained = await invocation.captureForDetachedRun(signal);
                if (!retained.authorization) throw new Error('Expected retained requester authorization');
                try {
                    await prepared.dispose();
                    const requester = readRequesterAccountActionContext(retained.authorization);
                    if (!requester) throw new Error('Expected the retained requester’s ports');
                    expect(requester.authorization.binding.accountId).toBe(accountId);
                    const { createNativeRunHappierMcpBridge } = await import('../../../../cli/src/agent/runtime/bridges/executionRun/nativeRunHappierMcpBridge');
                    const { createUnavailablePluginServices } = await import('../../../../cli/src/plugins/runtime/invocation/services/unavailable');
                    const { admitAgentNativeMcpPlacementForHost, createStablePluginExecService } = await import('../../../../cli/src/plugins/runtime/invocation/services/exec');
                    const { connectSessionMcpClient } = await import('../../../../cli/src/mcp/runtime/sessionMcpLocalClient');
                    const exec = createStablePluginExecService({ signal, isOccurrenceCurrent: () => !signal.aborted,
                        agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true,
                            requester: { serverId, accountId, machineId, installationId } },
                            read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
                        async resolveExecutable() { throw new Error('No Agent process is used'); },
                        async resolvePath() { throw new Error('No path is used'); },
                    });
                    const placement = await admitAgentNativeMcpPlacementForHost(exec, signal);
                    if (!placement) throw new Error('Expected the Run’s tool endpoint');
                    const mcp = await createNativeRunHappierMcpBridge({
                        services: { ...createUnavailablePluginServices(), exec }, placement, signal,
                        directory: process.cwd(), machineId, runId: authorization.binding.requestId,
                        readPermission: () => ({ mode: 'read-only', witness: null }),
                        settingsOperation: retained.read.readOperationContext?.(),
                    });
                    try {
                        const { client, close } = await connectSessionMcpClient(mcp.readContext());
                        try {
                            const { tools } = await client.listTools();
                            expect(tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'action_execute' })]));
                        } finally { await close(); }
                    } finally { await mcp.dispose(); }
                    const carriedRoles = readRequesterReviewRoles(retained.authorization);
                    return carriedRoles ? readRequesterRoleOverridesV1(carriedRoles)
                        : requester.accountSettingsContext ? await prepareActiveAccountRoleOverrides({ operationContext: requester.savedSecretOperationContext, signal })
                        : { status: 'unavailable', reason: 'source-unavailable' };
                } finally { await retained.release(); }
            } finally { await prepared.dispose(); }
        } finally {
            await snapshots.dispose();
            reads.mockRestore();
            posts.mockRestore();
            socket.mockRestore();
            expect(readCredentials).not.toHaveBeenCalled();
        }
    }

    it.each(['personal reviewer sign-in', 'shared pool in a changed reviewer', 'directly lent model in a changed reviewer'] as const)(
    'prepares a detached Review round with a %s', async variant => {
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const secret = new Uint8Array(32).fill(71);
        const captured = await captureEncryptedActionHome(secret, 1);
        if (!captured) throw new Error('Expected captured encrypted Account');
        const machineId = 'machine-1';
        const { mkdtemp, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const home = await mkdtemp(join(tmpdir(), 'happier-guest-review-test-'));
        const previousHome = process.env.HAPPIER_HOME_DIR;
        process.env.HAPPIER_HOME_DIR = home;
        const { reloadConfiguration } = await import('../../../../cli/src/configuration');
        reloadConfiguration();
        onTestFinished(async () => {
            if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
            else process.env.HAPPIER_HOME_DIR = previousHome;
            reloadConfiguration();
            await rm(home, { recursive: true, force: true });
        });
        const { readOrCreateInstallationIdentity } = await import('../../../../cli/src/daemon/identity/store');
        const { readInstallationXWingPublicKey } = await import('../../../../cli/src/daemon/identity/readInstallationXWingPublicKey');
        const daemonIdentity = await readOrCreateInstallationIdentity();
        const installationId = daemonIdentity.installationId;
        const installationPrivateKey = decodeBase64(daemonIdentity.privateKey, 'base64url');
        const installationMlDsa65PublicKey = deriveMachineInstallationMlDsa65PublicKey(installationPrivateKey);
        const installationXWingPublicKey = await readInstallationXWingPublicKey(daemonIdentity);
        const installationRecipient = { installationId, installationMlDsa65PublicKey: encodeBase64(installationMlDsa65PublicKey, 'base64url'),
            installationXWingPublicKey, accessClass: 'full' as const };

        const { createFirstAccountPqEnrollmentFromRecoverySecretV1 } = await import('@happier-dev/protocol/crypto/accountPqEnrollment');
        const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
        const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId: binding.serverIdentityId, accountId: binding.accountId, recoverySecret: secret, randomBytes: getRandomBytes,
        });
        homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials),
            signedXWingRecipient, accountScopedWriteV2At: 1,
        } });
        const custodian = { accountId: 'custodian' };
        const ownerProof = await signGuestComputerFixture({ installation: installationRecipient, homeId: binding.serverIdentityId,
            machineId, custodianAccountId: custodian.accountId });
        const priorStorage = storage.getState();
        onTestFinished(() => storage.setState(priorStorage, true));
        storage.setState({ profileScope: captured.accountLifetime.scope });
        storage.getState().applyMachines([createMachineFixture({
            id: machineId, installationId, storageMode: 'e2ee',
            metadata: createMachineMetadataFixture({ installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installationMlDsa65PublicKey),
                installationXWingKeyFingerprint: computeMachineInstallationKeyFingerprintV1(decodeBase64(installationXWingPublicKey, 'base64url')) }),
        })]);
        const actionId = 'review.new_round';
        const root = { ...binding, actionId, requestId: 'guest-encrypted-review' };
        const actionPath = `/v1/actions/${actionId}`;
        const authorizationPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        const discussionId = 'the-guests-discussion';
        const dataKey = new Uint8Array(32).fill(75);
        const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const dataEncryptionKey = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'review', dataKey,
            contentRoot: deriveAccountContentRootV2(secret), randomBytes: getRandomBytes }));
        vi.spyOn(captured, 'openArtifactForCarriedAsk').mockResolvedValue({
            dataKey, dataEncryptionKey, artifact: { rawHeader: { kind: 'review.v1', v: 1, reviewId: discussionId, title: 'Review' } },
        } as never);

        await installOwnCodexAccount(captured);
        const reviewer = { ...changedReviewer, instructionsOverride: changedReviewer.instructionsOverride.map(block =>
            ({ ...block, text: 'Changed before the second round' })) };
        await answerChangedReviewer(secret, { reviewer });
        const settingsVersion = 7;
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        await homes.setActionPolicy(serverId, REVIEW_START_ACTION_ID_V1, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: settingsVersion, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
                payload: { actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [] }, [REVIEW_START_ACTION_ID_V1]: { approvalRequiredSurfaces: [] } } } },
            }) } } });
        homes.answer(serverId, authorizationPath, { select: body => {
            const { envelope, requesterRunTeamModel } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-review-proof',
                binding: { ...root, machineId, installationId, admittedMachineRole: 'manage',
                    accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
                    fullRequesterStart: true,
                    ...(requesterRunTeamModel ? { requesterRunTeamModel: { selection: requesterRunTeamModel, expiresAt: Date.now() + 60_000 } } : {}),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: { ...installationRecipient,
                    ...(variant !== 'personal reviewer sign-in' ? ownerProof : {}) },
            } };
        } });
        const first = { ...root, actionId: REVIEW_START_ACTION_ID_V1, requestId: 'guest-first-review-press' };
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(first.actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-review-proof',
                binding: { ...first, machineId, installationId, admittedMachineRole: 'manage',
                    accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
                    restrictedReviewStartCodec: true,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: { ...installationRecipient, ...ownerProof },
            } };
        } });
        const { openInstalledRequesterAccountContext } = await import('../../../../cli/src/daemon/externalActions/openInstalledControllerCodec');
        const { deriveExecutionRunIdFromActionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
        const chosenReviewer = { kind: 'engine', engineId: 'codex', connectedServices: ownCodex.selection,
            runnerAgentTarget: { kind: 'agent', identity: { pluginId: ownCodex.service.pluginId, localId: 'codex' } } };
        const directory = '/review-at-first-press';
        const project = await answerOwnProject(machineId, directory, { PROJECT_TOKEN: 'guest-project-before-deletion' }, secret);
        const [before] = project.rows.workspaceRefs;
        homes.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });
        const firstPacket = vi.fn<(receipt: string | undefined) => void>();
        homes.answer(serverId, `/v1/actions/${first.actionId}`, { select: async body => {
            const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization) throw new Error('Expected the Home-admitted first press');
            const { openInstalledControllerCodec } = await import('../../../../cli/src/daemon/externalActions/openInstalledControllerCodec');
            const opened = await openInstalledControllerCodec({
                authorization: executionAuthorization, machineId, installationId, installationPrivateKey,
                serverIdentityId: first.serverIdentityId,
            });
            if (!opened?.runSignIns) throw new Error('Expected the installation to open the first reviewer sign-ins');
            expect(opened.runSignIns.startContent).toMatchObject({ kind: 'direct', content: {
                project: { grant: { secrets: { PROJECT_TOKEN: 'guest-project-before-deletion' } } },
            } });
            firstPacket(opened.runSignIns.reviewChoicesReceipt);
            return { body: {} };
        } });
        const custody = { accountMode: 'e2ee' as const, installationId, installationMlDsa65PublicKey: installationRecipient.installationMlDsa65PublicKey, custodian };
        await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: first, input: { target: { kind: 'detached' }, cwd: directory, instructions: 'Review the change.', reviewers: [chosenReviewer] },
            authority: 'present_user', machineCustody: custody });
        expect(firstPacket).toHaveBeenCalledOnce();
        expect(firstPacket).toHaveBeenCalledWith(expect.any(String));

        homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [] } });
        const hostHeader = {
            runId: deriveExecutionRunIdFromActionRequestId(first.requestId),
            reviewChoicesReceipt: firstPacket.mock.calls[0]?.[0],
            resolvedSelection: { connectedServices: { v: 2, bindingsByServiceId: {
                [Object.keys(ownCodex.selection.bindingsByServiceId)[0]!]: { source: 'connected', selection: 'profile', profileId: 'other-guest-connection' },
            } } },
        };
        const carried = vi.fn();
        let roundAuthorization: Parameters<typeof readGuestRoundRolesOnComputer>[0]['authorization'] | undefined;
        homes.answer(serverId, actionPath, { select: async body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the Home-admitted encrypted new round');
            const { openInstalledRequesterAccountContext, withInstallationXWing } = await import('../../../../cli/src/daemon/externalActions/openInstalledControllerCodec');
            const requestMaterial = await withInstallationXWing({ installationId, installationPrivateKey }, installationXWing =>
                openExternalActionInvocationTransportKeyV1({ authorization: executionAuthorization,
                    machineId, installationId, serverIdentityId: root.serverIdentityId, installationXWing }));
            if (!requestMaterial) throw new Error('Expected the new round request key');
            const request = openExternalActionRequestV2({ envelope, binding: root, material: requestMaterial,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            if (!request) throw new Error('Expected the installation to open the new round request');
            const opened = await openInstalledRequesterAccountContext({
                authorization: executionAuthorization, machineId, installationId, installationPrivateKey,
                serverIdentityId: root.serverIdentityId, purpose: { kind: 'external_action' },
            });
            if (!opened) throw new Error('Expected the Daemon to open its continuation packet');
            const { readRequesterRoleOverridesV1 } = await import('@happier-dev/protocol/prompts/roles/requesterRolesV1');
            roundAuthorization = executionAuthorization;
            carried({
                input: request.input,
                discussionId: opened.reviewRunKey?.discussionId,
                overrides: readRequesterRoleOverridesV1(opened.reviewRoles),
                accounts: opened.runSignIns?.accounts.flatMap(row => 'kind' in row.content ? [row.account.accountId] : []),
                teamModel: opened.runSignIns?.teamModel,
                receipt: opened.runSignIns?.reviewChoicesReceipt,
                startContent: opened.runSignIns?.startContent,
                omissions: opened.runSignIns?.startContentOmissions,
            });
            return { body: {} };
        } });
        const { takeNamedReviewV1 } = await import('@happier-dev/protocol/reviews/reviewRoundBindingV1');
        const changedReviewerSelection = { ...chosenReviewer, connectedServices: ownCodexPool('pool') };
        const launchRound = (runId: string, reviewChoicesReceipt?: string, reviewer?: unknown) =>
            executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding: root,
                ...takeNamedReviewV1(actionId, { target: { kind: 'detached' }, runId, continuedReviewId: discussionId,
                    ...(reviewer ? { reviewer } : {}) }),
                reviewNewRoundChoicesReceipt: reviewChoicesReceipt,
                authority: 'present_user', machineCustody: { ...custody, accessClass: 'full' } });
        for (const [runId, receipt] of [[hostHeader.runId, undefined], ['another-run', hostHeader.reviewChoicesReceipt]] as const) {
            await expect(launchRound(runId, receipt)).resolves.toMatchObject({
                ok: false, errorCode: 'requester_agent_credential_isolation_unavailable', effectAttempted: false,
            });
        }
        expect(carried).not.toHaveBeenCalled();
        const borrowed = variant === 'shared pool in a changed reviewer'
            ? answerBorrowedCodexPool({ teamId: 'lending-team', resourceId: 'lent-sign-in' })
            : undefined;
        const lent = variant === 'directly lent model in a changed reviewer' ? await answerDirectlyLentModel(secret, root.requestId) : undefined;
        const sharedModel = borrowed ?? lent?.model;
        const expectedReviewer = sharedModel ? {
            kind: chosenReviewer.kind, engineId: chosenReviewer.engineId, runnerAgentTarget: chosenReviewer.runnerAgentTarget,
            connectedServices: null, teamCredentialModel: sharedModel, modelId: sharedModel.modelId,
        } : chosenReviewer;
        await launchRound(hostHeader.runId, hostHeader.reviewChoicesReceipt, borrowed ? changedReviewerSelection : lent ? expectedReviewer : undefined);
        expect(homes.requestsFor(authorizationPath).at(-1)?.input).toMatchObject({ reviewNewRoundId: discussionId });
        expect(carried.mock.calls).toEqual([[{
            input: { runId: hostHeader.runId, target: { kind: 'detached' }, ...(sharedModel ? { reviewer: expectedReviewer } : {}) },
            discussionId, overrides: expect.objectContaining({ status: 'ready' }),
            accounts: sharedModel ? [] : ['own-account'],
            teamModel: lent ? { selection: lent.model, payload: lent.payload, directAdmission: lent.directAdmission } : undefined, receipt: expect.any(String),
            startContent: expect.objectContaining({ kind: 'direct', content: expect.objectContaining({
                project: { directory, grant: { rows: expect.objectContaining({ workspaceRefs: [before] }) } },
            }) }),
            omissions: expect.arrayContaining(['project_setup']),
        }]]);
        expect(JSON.stringify(carried.mock.calls[0]?.[0].startContent)).not.toContain('guest-project-before-deletion');
        expect(JSON.stringify(carried.mock.calls[0]?.[0].overrides)).toContain('Changed before the second round');
        const { openRunStartChoicesReceiptV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
        const currentRoot = deriveAccountContentRootV2(secret);
        const receipt = carried.mock.calls[0]?.[0].receipt;
        expect(openRunStartChoicesReceiptV1(currentRoot, { ...root, installationId, runId: hostHeader.runId }, receipt)).toBeNull();
        expect(openRunStartChoicesReceiptV1(currentRoot, { ...root, installationId,
            runId: deriveExecutionRunIdFromActionRequestId(root.requestId) }, receipt)).toEqual([{ reviewer: expectedReviewer, start: { cwd: directory } }]);
        if (!roundAuthorization) throw new Error('Expected the App’s admitted encrypted round');
        await expect(readGuestRoundRolesOnComputer({ authorization: roundAuthorization, installationPrivateKey,
            currentness: createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials) }))
            .resolves.toMatchObject({ status: 'ready', overrides: { reviewer } });
        if (lent) {
            await answerDirectlyLentModel(secret, root.requestId, true);
            const refused = ActionExecuteFailureSchema.parse(await launchRound(hostHeader.runId, hostHeader.reviewChoicesReceipt, expectedReviewer));
            const { projectReviewNewRoundStart } = await import('@/components/reviews/detail/ReviewNewRoundDialog');
            expect(projectReviewNewRoundStart(refused)).toEqual({ ok: false, message: t('session.startFailure.teamCredentialBinding.access_removed') });
            expect(carried).toHaveBeenCalledTimes(1);
        }
    });

    it('uses the plain guest’s current Reviewer Role after the computer captures a detached round', async () => {
        if (!account) throw new Error('Expected the plain Account');
        const { readOrCreateInstallationIdentity } = await import('../../../../cli/src/daemon/identity/store');
        const { readInstallationXWingPublicKey } = await import('../../../../cli/src/daemon/identity/readInstallationXWingPublicKey');
        const { takeNamedReviewV1 } = await import('@happier-dev/protocol/reviews/reviewRoundBindingV1');
        const { mkdtemp, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { reloadConfiguration } = await import('../../../../cli/src/configuration');
        const home = await mkdtemp(join(tmpdir(), 'happier-plain-review-test-'));
        const previousHome = process.env.HAPPIER_HOME_DIR;
        process.env.HAPPIER_HOME_DIR = home;
        reloadConfiguration();
        onTestFinished(async () => {
            if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
            else process.env.HAPPIER_HOME_DIR = previousHome;
            reloadConfiguration();
            await rm(home, { recursive: true, force: true });
        });
        const installed = await readOrCreateInstallationIdentity();
        const { installationId } = installed;
        const installationPrivateKey = decodeBase64(installed.privateKey, 'base64url');
        const installationMlDsa65PublicKey = encodeBase64(deriveMachineInstallationMlDsa65PublicKey(installationPrivateKey), 'base64url');
        const installationXWingPublicKey = await readInstallationXWingPublicKey(installed);
        const machineId = 'machine-1';
        const custodian = { accountId: 'custodian' };
        const actionId = 'review.new_round';
        const root = { ...binding, actionId, requestId: 'guest-plain-review' };
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-plain-review-proof', binding: { ...root, machineId, installationId,
                custodianAccountId: custodian.accountId, admittedMachineRole: 'manage', accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
            installationRecipient: { installationId, installationMlDsa65PublicKey, installationXWingPublicKey,
                accessClass: 'full' },
            } };
        } });
        let roundAuthorization: Parameters<typeof readGuestRoundRolesOnComputer>[0]['authorization'] | undefined;
        const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(account.credentials);
        homes.answer(serverId, `/v1/actions/${actionId}`, { select: async body => {
            const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization) throw new Error('Expected the App’s admitted plain round');
            roundAuthorization = executionAuthorization;
            return { body: {} };
        } });
        await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: root,
            ...takeNamedReviewV1(actionId, { target: { kind: 'detached' }, runId: 'prior-plain-round', continuedReviewId: 'plain-discussion' }),
            authority: 'present_user', machineCustody: { accountMode: 'plain', installationId,
                installationMlDsa65PublicKey, custodian } });
        if (!roundAuthorization) throw new Error('Expected the App’s admitted plain round');
        await expect(readGuestRoundRolesOnComputer({ authorization: roundAuthorization, installationPrivateKey,
            currentness, plainReviewer: changedReviewer })).resolves.toMatchObject({
            status: 'ready', overrides: { reviewer: changedReviewer },
        });
    });

    it('starts a Run with an older Account key and a secret Preset', async () => {
        const { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
        const secret = new Uint8Array(32).fill(70);
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
        const captured = await captureEncryptedActionHome(secret, null, undefined, machineKey);
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials),
            accountScopedWriteV2At: null, pqEnrollmentAvailable: true,
        } });
        const sealing = { mode: 'e2ee' as const, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey' as const, machineKey } };
        const profileId = 'guest-preset';
        const value = 'fixture-start-token';
        const profile = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [], secretBindings: {},
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Guest Preset',
                createdAt: 1, updatedAt: 2, preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
                extraEnvironmentVariables: [{ name: 'API_KEY', value, isSecret: true }],
            } },
        });
        homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 7, content: {
            t: 'encrypted', c: sealAccountScopedBlobCiphertext({ ...sealing, kind: 'account_settings', payload: {} }),
        } } });
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: {
            row: { status: 'present', revision: 1, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                ...sealing, kind: 'account_profile_record', payload: profile,
            }) } },
            transferControl: { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...sealing,
                record: { v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [] } }) },
        } });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        homes.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });
        const machineId = 'machine-1';
        const installationId = 'guest-run-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(22));
        const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: 'guest-older-key-run' };
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-run-proof', binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
                accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId, fullRequesterStart: true,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
            installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full' } } };
        } });
        const received = vi.fn();
        homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
            received(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).executionAuthorization);
            return { body: {} };
        } });
        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, authority: 'present_user',
            input: { machineId, launchProfileId: profileId, intent: 'agent', instructions: 'Check this',
                connectedServices: { v: 2, bindingsByServiceId: {} },
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
        });

        expect(received, JSON.stringify(dispatched)).toHaveBeenCalledOnce();
        const opened = openExternalActionRequesterAccountContextV1({ authorization: received.mock.calls[0]![0], machineId, installationId,
            serverIdentityId: root.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey),
            purpose: { kind: 'external_action' }, includeInvocation: true });
        const environments = opened?.runSignIns?.startEnvironments;
        const start = Array.isArray(environments) ? environments[0] : undefined;
        expect(start).toMatchObject({ selection: { profileId }, values: { API_KEY: value } });
        expect(start).not.toHaveProperty('receipt');
    });

    it.each(['readable selection', 'another installation', 'another Run', 'this Run',
        'named Preset', 'disabled Preset', 'deleted Preset', 'changed Preset secret source'] as const)(
        'opens a Resume choice for this Run (%s)', async variant => {
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const secret = new Uint8Array(32).fill(71);
        const captured = await captureEncryptedActionHome(secret, 1);
        await homes.setActionPolicy(serverId, EXECUTION_RUN_SEND_ACTION_ID_V1, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, payload: {} }) } } });
        if (!captured) throw new Error('Expected captured encrypted Account');
        const machineId = 'machine-1';
        const installationId = 'guest-run-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const actionId = EXECUTION_RUN_SEND_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: 'guest-encrypted-resume' };
        const runId = 'guest-run';
        const ref = formatSharedSavedSecretRefV1('another-saved-secret');
        homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [{
            resourceId: 'another-saved-secret', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Another Saved Secret', kind: 'token', value: 'another-value' } },
            entry: { ref, source: 'shared_resource', relationship: 'owner', ownerAccountId: captured.accountId,
                name: 'Another Saved Secret', kind: 'token', revision: 2, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] } });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-run-proof', binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
                accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId, fullRequesterStart: true,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
            installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full' } } };
        } });
        const received = vi.fn();
        homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
            received(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).executionAuthorization);
            return { body: {} };
        } });

        const profileId = 'resume-preset';
        const ordinaryValue = { name: 'RUN_ENDPOINT', value: 'https://runner.example', isSecret: false };
        const namedPreset = variant.includes('Preset');
        if (namedPreset) {
            const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
            const profile = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: variant !== 'disabled Preset', promptStack: [],
                secretBindings: { API_KEY: variant === 'changed Preset secret source' ? formatSharedSavedSecretRefV1('different-secret') : ref },
                definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Resume Preset',
                    createdAt: 1, updatedAt: 2, extraEnvironmentVariables: [ordinaryValue],
                    envVarRequirements: [{ name: 'API_KEY', kind: 'secret', required: true }],
                } } });
            const sealing = { mode: 'e2ee' as const, randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
            const transferControl = { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...sealing,
                record: { v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [] } }) };
            homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: { transferControl,
                row: variant === 'deleted Preset' ? { status: 'deleted', revision: 2 }
                    : { status: 'present', revision: 1, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                        ...sealing, kind: 'account_profile_record', payload: profile,
                    }) } },
            } });
            if (variant === 'deleted Preset') {
                const { PROFILE_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
                const { AUTHORING_MEMORY_ROUTE_V1 } = await import('@happier-dev/protocol/account/authoringMemory');
                homes.answer(serverId, `GET ${PROFILE_ROWS_ROUTE_V1}`, { body: { status: 'listed', rows: [{ id: profileId, revision: 2, content: null }],
                    nextCursor: null, complete: true, referenceGuardRevision: 'absent', transferControl, diagnostics: [] } });
                homes.answer(serverId, `GET ${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`, { body: { status: 'absent' } });
            }
        }
        const selector = namedPreset ? { profileId } : { secretReferenceOverlay: { v: 1 as const, bindings: { API_KEY: { ref, revision: 1 } } } };
        const { sealRunStartChoicesReceiptV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
        const receipt = sealRunStartChoicesReceiptV1(deriveAccountContentRootV2(secret), {
            ...root, installationId: variant === 'another installation' ? 'other-installation' : installationId,
            runId: variant === 'another Run' ? 'other-run' : runId,
        }, [{ selector, sources: { API_KEY: ref } }], getRandomBytes);
        const machineAnswer = variant === 'readable selection' ? { runResumeSelection: selector } : { runResumeReceipt: receipt };
        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input: { machineId, runId, message: 'Continue', delivery: 'prompt', resume: true }, authority: 'present_user',
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
            ...machineAnswer,
        });

        if (variant === 'disabled Preset' || variant === 'deleted Preset') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'profile_launch_unavailable',
                details: { profileId, reason: variant === 'disabled Preset' ? 'disabled' : 'profile-not-found' } });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        if (variant === 'changed Preset secret source') {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', details: { name: 'API_KEY', reason: 'unavailable' } });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        expect(received, JSON.stringify(dispatched)).toHaveBeenCalledOnce();
        const opened = openExternalActionRequesterAccountContextV1({ authorization: received.mock.calls[0]![0], machineId, installationId,
            serverIdentityId: root.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey),
            purpose: { kind: 'external_action' }, includeInvocation: true });
        expect(opened).not.toBeNull();
        if (variant === 'named Preset') {
            expect(opened?.runSignIns?.startEnvironments).toMatchObject([{ selection: selector, receipt, values: { API_KEY: 'another-value' },
                launchProfile: { id: profileId, extraEnvironmentVariables: [ordinaryValue] } }]);
        } else if (variant === 'this Run') {
            expect(opened?.runSignIns?.startEnvironments).toEqual([{ selection: selector, receipt, values: { API_KEY: 'another-value' } }]);
        } else {
            expect(opened?.runSignIns?.startEnvironments).toBeUndefined();
            expect(homes.requestsFor('/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
        }
    });

    it.each(['start', 'reopen', 'unreadable saved prompt'] as const)(
        'seals the requester’s Voice prompts for another person’s Machine (%s)', async (variant) => {
        const { EXECUTION_RUN_ENSURE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { sealPromptLibraryContentV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
        const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const secret = new Uint8Array(32).fill(71);
        const contentRoot = deriveAccountContentRootV2(secret);
        const sealing = { material: { type: 'contentRoot' as const, contentRoot }, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) };
        const captured = await captureEncryptedActionHome(secret, 1);
        if (!captured) throw new Error('Expected captured encrypted Account');
        const machineId = 'machine-1';
        const installationId = 'voice-run-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const reopening = variant === 'reopen';
        const actionId = reopening ? EXECUTION_RUN_ENSURE_ACTION_ID_V1 : EXECUTION_RUN_START_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: 'guest-voice-run' };
        const sessionId = 'requester-voice-carrier';
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => captured.accountId, encryptionMode: 'e2ee' });
        const promptKey = new Uint8Array(32).fill(25);
        const codec = new ArtifactEncryption(promptKey);
        const voiceText = 'Speak in short sentences.';
        const records = (['voice', 'coding'] as const).map(key => {
            const artifactId = `private-${key}-prompt`;
            const entries = [{ id: key, ref: { kind: 'doc' as const, artifactId }, enabled: true, placement: 'system_append' as const }];
            return { key, revision: 1, content: sealPromptLibraryContentV1({ mode: 'e2ee', ...sealing,
                record: key === 'voice' ? { key, value: { v: 1, scope: { kind: 'voice' }, entries } }
                    : { key, value: { v: 1, scope: { kind: 'coding' }, entries } } }) };
        });
        if (variant !== 'unreadable saved prompt') {
            artifacts.replaceStoredRow({ id: 'private-voice-prompt', kind: 'other', ownerAccountId: captured.accountId, access: 'owner',
                encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                header: await codec.encryptHeader({ v: 1, kind: 'prompt_doc.v2', title: 'Voice prompt' }),
                body: await codec.encryptBody({ body: JSON.stringify({ v: 1, markdown: voiceText, createdAtMs: 1, updatedAtMs: 1 }) }),
                dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'artifact', dataKey: promptKey,
                    contentRoot, randomBytes: getRandomBytes })) });
        }
        answerPromptLibraryRows(records);
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [] } });
        homes.answer(serverId, 'POST /v1/artifacts/read', { select: async body => ({
            body: await (await artifacts.handle('/v1/artifacts/read', { method: 'POST', body: JSON.stringify(body) }))!.json(),
        }) });
        await homes.setActionPolicy(serverId, actionId, 'voice', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }) } } });
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-run-proof', binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
                accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId, fullRequesterStart: true,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
            installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full' } } };
        } });
        const received = vi.fn();
        homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
            received(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).executionAuthorization);
            return { body: {} };
        } });
        const { readBackendTargetRefV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        const input = reopening ? { sessionId, runId: 'existing-voice-run', resume: true }
            : { sessionId, intent: 'voice_agent', backendTarget: readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'codex' }),
                permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' };
        const beforeDispatch = homes.requests.length;
        const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input, authority: 'present_user', invocation: { caller: { kind: 'host' }, surface: 'voice', authority: 'present_user' },
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
        });
        expect(received, JSON.stringify({ dispatched,
            routes: homes.requests.slice(beforeDispatch).map(({ method, path }) => [method, path]) })).toHaveBeenCalledOnce();
        const authorization = received.mock.calls[0]![0];
        const opened = openExternalActionRequesterAccountContextV1({ authorization, machineId, installationId,
            serverIdentityId: root.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey),
            purpose: { kind: 'external_action' }, includeInvocation: true });
        expect(opened?.credentials.token === createOtherComputerSignInTokenForTests(captured.accountId, machineId)).toBe(true);
        const missing = variant === 'unreadable saved prompt';
        expect(opened?.runSignIns?.startContent).toEqual({ kind: 'direct', content: { prompts: {
            inheritedBlocks: missing ? [] : [voiceText], sessionBlocks: [], ...(missing ? { incomplete: true } : {}),
        } } });
        expect(opened?.runSignIns?.startContentOmissions).toEqual(missing ? ['prompt_library'] : undefined);
        expect(JSON.stringify(authorization)).not.toContain(voiceText);
        expect([secret, contentRoot, promptKey].some(key => {
            const plaintext = JSON.stringify(opened);
            return plaintext.includes(encodeBase64(key)) || plaintext.includes(encodeBase64(key, 'base64url'));
        })).toBe(false);
    });

    it.each(['named account', 'directly lent model', 'withdrawn directly lent model', 'saved default', 'unreadable Git name', 'named Pool', 'borrowed Pool', 'borrowed Pool retry', 'borrowed Pool with Automatic model', 'saved borrowed Pool', 'saved borrowed Pool retry', 'saved borrowed Pool on Restricted', 'saved withdrawn Pool', 'saved personal Pool', 'Direct-only Pool', 'deleted Pool', 'named Provider', 'reopen Provider Run', 'send to kept Provider Run', 'own Agent', "own Agent with somebody else's secret", "own Agent with that computer owner's secret"] as const)(
        'lends an encrypted background Run on another person’s Machine only the account it uses (%s)', async variant => {
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
        const { getBundledAgentDeclaration } = await import('@/agents/catalog/catalog');
        const secret = new Uint8Array(32).fill(71);
        const contentRoot = deriveAccountContentRootV2(secret);
        const sealing = { material: { type: 'contentRoot' as const, contentRoot }, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) };
        const restricted = variant === 'saved borrowed Pool on Restricted';
        const savedBorrowedPool = restricted || variant === 'saved borrowed Pool' || variant === 'saved borrowed Pool retry' || variant === 'saved withdrawn Pool';
        const savedPersonalPool = variant === 'saved personal Pool';
        const savedPool = savedBorrowedPool || savedPersonalPool;
        const omitted = variant === 'named account';
        const captured = await captureEncryptedActionHome(secret, 1);
        if (!captured) throw new Error('Expected captured encrypted Account');
        onTestFinished(async () => {
            const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
            publishAppliedActiveServerSnapshot({ serverId: '', serverUrl: '', generation: 0 }, false);
        });
        await answerRequesterStartContent(sealing, omitted);
        // The account's own settings go with it; a secret one stays home like the refresh token.
        const settings = variant === 'named account' ? { values: { region: 'global' } } : undefined;
        await installOwnCodexAccount(captured, 'e2ee', settings && { ...settings, secretValues: { clientSecret: 'own-client-secret' }, secretRefs: {} });
        const machineId = 'machine-1';
        const installationId = 'guest-run-installation';
        const custodian = { accountId: 'custodian' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const isResume = variant === 'reopen Provider Run' || variant === 'send to kept Provider Run';
        const actionId = variant === 'reopen Provider Run' ? EXECUTION_RUN_ENSURE_ACTION_ID_V1
            : variant === 'send to kept Provider Run' ? EXECUTION_RUN_SEND_ACTION_ID_V1 : EXECUTION_RUN_START_ACTION_ID_V1;
        const root = { ...binding, actionId, requestId: 'guest-encrypted-run' };
        const account = { service: ownCodex.service, accountId: 'own-account' };
        const codex = getBundledAgentDeclaration('codex')!;
        homes.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'present', revision: 1,
            content: sealConnectedAccountCatalogContentV1({ mode: 'e2ee', ...sealing,
                record: { key: 'purposes', value: { v: 1, bindings: [{
                    target: savedPool ? { kind: 'group', service: account.service, groupId: 'pool' } : { kind: 'account', account },
                    purpose: { consumer: codex.identity, purpose: codex.connectedAccounts![0]!.purpose } }] } } }) } });
        const isDirectOnlyPool = variant === 'Direct-only Pool';
        const isPoolRetry = variant === 'borrowed Pool retry' || variant === 'saved borrowed Pool retry';
        const automaticModel = variant === 'borrowed Pool with Automatic model';
        const isBorrowedPool = variant === 'borrowed Pool' || isPoolRetry || automaticModel || isDirectOnlyPool || savedBorrowedPool;
        const lent = variant === 'directly lent model' || variant === 'withdrawn directly lent model'
            ? await answerDirectlyLentModel(secret, root.requestId, variant === 'withdrawn directly lent model') : undefined;
        const sessionConfigOptionOverrides = { v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: 'high', updatedAt: 1 } } };
        const borrowedResource = { teamId: 'lending-team', resourceId: 'lent-sign-in' };
        const poolName = variant === 'saved withdrawn Pool' ? 'Night Shift' : undefined;
        const borrowedModel = isBorrowedPool ? answerBorrowedCodexPool(borrowedResource, isDirectOnlyPool ? 'direct' : 'brokered', poolName) : undefined;
        if (!isBorrowedPool) homes.answer(serverId, 'GET /v4/connect/qualified/group', { select: ownCodexPoolAnswer });
        if (variant === 'saved withdrawn Pool') homes.answer(serverId, `POST ${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`,
            { body: { resources: [], nextCursor: null, failures: [] } });
        const projectCipher = createProjectAccountRowCipherV1({ mode: 'e2ee', ...sealing });
        const [here, elsewhere] = [machineId, 'machine-own'].map(id => ({ id: `project-on-${id}`, serverId: binding.serverIdentityId, machineId: id, rootPath: '/project', createdAtMs: 1 }));
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [here!, elsewhere!].map(value => {
            const key = { kind: 'workspace-ref' as const, serverId: binding.serverIdentityId, id: value.id };
            return { key, revision: 0, content: projectCipher.seal({ key, value }) };
        }) } });
        const consent = { project: { serverId: binding.serverIdentityId, projectId: here!.id }, reviewedEffectDigest: 'steps-they-agreed-to', approvedAtMs: 1 };
        homes.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [{ project: consent.project, revision: 1, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, ...sealing, payload: consent }) } }] } });
        // Two Agents of this person; the Run names one. The other one's key belongs to somebody else.
        const ownAgent = variant.startsWith('own Agent');
        const ownersKey = variant === "own Agent with that computer owner's secret";
        const [mine, borrowed] = await answerOwnAgents(sealing, ownersKey ? custodian.accountId : undefined);
        const providerConnectionId = 'pc_guest';
        const namesProvider = variant === 'named Provider' || isResume;
        const modelSelection = {
            agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse(providerConnectionId),
            modelId: 'fixture-model' };
        if (namesProvider) {
            const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
                connections: [{ v: 1, id: providerConnectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                    role: 'named', displayName: 'Guest connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
                machineGrants: [{ v: 1, connectionId: providerConnectionId, machineId,
                    connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }],
            });
            homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
                content: sealProviderConnectionsContentV1({ mode: 'e2ee', catalog, ...sealing }),
            } });
        }
        const signedRecipient = restricted ? await (async () => {
            const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
            const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
            const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
            const recoverySecret = new Uint8Array(32).fill(91);
            const pqSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
            const installationIdentity = installationRecipientAnswerFixture(installation, installationId);
            const homeId = binding.serverIdentityId;
            const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
                homeId, accountId: custodian.accountId, recoverySecret, incumbentSigningSeed: recoverySecret, pqSigningSeed,
            });
            const installationBinding = await signMachineInstallationBindingV1({
                recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(pqSigningSeed), 'base64url'),
                payload: { v: 1, homeId, accountId: custodian.accountId, machineId, installationId,
                    installationMlDsa65Pk: installationIdentity.installationMlDsa65PublicKey, installationXWingPk: installationIdentity.installationXWingPublicKey },
            });
            if (!installationBinding) throw new Error('Expected the signed installation fixture');
            homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
            return { ...installationIdentity, accessClass: 'restricted' as const, installationBinding, custodianRecipient };
        })() : undefined;
        const input = isResume ? { machineId, sessionId: null, runId: 'kept-provider-run', resume: true,
            ...(actionId === EXECUTION_RUN_SEND_ACTION_ID_V1 ? { message: 'Continue', delivery: 'prompt' } : {}) }
            : { machineId, intent: 'delegate', instructions: 'Go', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
            ...(variant === 'saved default' ? { cwd: '/project' } : {}),
            ioMode: 'request_response', backendTarget: ownAgent ? { kind: 'configuredAcpBackend', backendId: variant === 'own Agent' ? 'mine' : 'borrowed' } : { kind: 'backend', backendId: 'codex' },
            ...(variant === 'named Provider' ? { modelSelection } : {}),
            ...(automaticModel ? { modelId: 'default', sessionConfigOptionOverrides } : {}),
            ...(lent ? { connectedServices: null, teamCredentialModel: lent.model, modelId: lent.model.modelId } : {}),
            ...(lent || savedPool || variant === 'saved default' || variant === 'unreadable Git name' || variant === 'named Provider' || ownAgent ? {} : { connectedServices: variant === 'named account' ? ownCodex.selection : ownCodexPool(variant === 'named Pool' || isBorrowedPool ? 'pool' : 'deleted') }) };
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing,
                payload: variant === 'unreadable Git name' ? { scmGitIdentity: { email: 'requester@example.com' } } : {} }) } } });
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope, requesterRunTeamModel } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-run-proof', binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
                accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
                ...(requesterRunTeamModel ? { requesterRunTeamModel: { selection: requesterRunTeamModel, expiresAt: Date.now() + 60_000 } } : {}),
                ...(restricted ? { restrictedTarget: true } : { fullRequesterStart: true }),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
            installationRecipient: signedRecipient ?? { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full' } } };
        } });
        const received = vi.fn();
        homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
            const { executionAuthorization, envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            received(executionAuthorization, envelope);
            return { body: {} };
        } });

        const sentRequest = isPoolRetry ? {} : undefined;
        const dispatch = () => executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
            binding: root, input, authority: 'present_user', sentRequest,
            ...(isResume ? { runResumeModelSelection: modelSelection } : {}),
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian,
                ...(restricted ? { accessClass: 'restricted', sessionStart: 'scoped', role: 'use' } as const : lent ? { accessClass: 'full' } as const : {}) },
        });
        const dispatched = await dispatch();

        if (variant === "own Agent with somebody else's secret") {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', details: { name: 'API_KEY', reason: 'not_shareable' } });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        if (variant === 'withdrawn directly lent model') {
            expect(dispatched).toMatchObject({ ok: false });
            expect(readTeamCredentialRefusalCodeV1(ActionExecuteFailureSchema.parse(dispatched).errorCode)).toBe('access_removed');
            expect(received).not.toHaveBeenCalled();
            const { resolveActionExecutionErrorMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
            expect(resolveActionExecutionErrorMessage(dispatched, t('common.error'))).toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
            return;
        }
        if (variant === 'saved withdrawn Pool') {
            expect(dispatched).toMatchObject({ ok: false, effectAttempted: false, details: { poolName } });
            expect(readTeamCredentialRefusalCodeV1(ActionExecuteFailureSchema.parse(dispatched).errorCode)).toBe('access_removed');
            const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
            const reason = resolveActionExecutionFailureMessage(dispatched, 'Fallback', { closedCodesOnly: true });
            expect(reason).toContain(poolName);
            expect(received).not.toHaveBeenCalled();
            expect(homes.requests.filter(({ path }) => path.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
            expect(homes.requests.filter(({ path }) => path.startsWith('/v4/connect/qualified/credential?'))).toHaveLength(0);
            return;
        }
        if (variant === 'deleted Pool' || isDirectOnlyPool) {
            expect(dispatched).toMatchObject({ ok: false, errorCode: 'connected_account_not_lendable' });
            expect(received).not.toHaveBeenCalled();
            return;
        }
        expect(received, JSON.stringify(dispatched)).toHaveBeenCalledOnce();
        const address = { authorization: received.mock.calls[0]![0], machineId, installationId, serverIdentityId: root.serverIdentityId,
            installationXWing: installationXWingFixture(installation.secretKey), purpose: { kind: 'external_action' as const }, includeInvocation: true as const };
        const requester = openExternalActionRequesterAccountContextV1(address);
        const codec = restricted ? openManagedControllerActionCodecV1(address) : undefined;
        if (restricted) {
            expect(requester).toBeNull();
            expect(codec).toBeTruthy();
        } else {
            expect(requester?.credentials.token === createOtherComputerSignInTokenForTests(captured.accountId, machineId)).toBe(true);
        }
        const opened = codec ?? requester;
        if (!opened) throw new Error('Expected the sign-in for that computer');
        const omissions = omitted ? ['skill', 'prompt_library']
            : variant === 'unreadable Git name' ? ['git_identity'] : undefined;
        expect(opened.runSignIns?.startContentOmissions).toEqual(omissions);
        if (lent) {
            expect(received.mock.calls[0]![0].binding.requesterRunTeamModel.selection).toEqual(lent.model);
            expect(opened.runSignIns?.teamModel).toEqual({ selection: lent.model, payload: lent.payload, directAdmission: lent.directAdmission });
            expect(opened.runSignIns?.accounts).toEqual([]);
            expect(homes.requestsFor(lent.path)).toHaveLength(1);
            expect(JSON.stringify(received.mock.calls)).not.toContain('fixture-lent-model-key');
            return;
        }
        if (isBorrowedPool) {
            const transportMaterial = codec?.material ?? openExternalActionInvocationTransportKeyV1(address);
            if (!transportMaterial) throw new Error('Expected the requester’s invocation key');
            const envelope = ExternalActionRequestEnvelopeV2Schema.parse(received.mock.calls[0]![1]);
            const encryptionBinding = projectExternalActionEncryptionBindingV2(address.authorization.binding);
            const request = openExternalActionRequestV2({ envelope, binding: encryptionBinding, material: transportMaterial,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            expect(request?.input).toMatchObject({ teamCredentialModel: borrowedModel, connectedServices: null });
            if (isPoolRetry) {
                answerBorrowedCodexPool({ ...borrowedResource, resourceId: 'next-lent-sign-in' });
                const retried = await dispatch();
                expect(received, JSON.stringify(retried)).toHaveBeenCalledTimes(2);
                expect(received.mock.calls[1]![1]).toEqual(envelope);
            }
            if (automaticModel) {
                const workspace = fileURLToPath(new URL('../../../../../', import.meta.url));
                const parsed = execFileSync(process.execPath, ['--conditions=happier-source',
                    '--import', './packages/cli-common/registerSourceRuntime.mjs', '--input-type=module', '-e', `
                        import { readFileSync } from 'node:fs';
                        import { resolveExecutionRunChildSelection } from './apps/cli/src/agent/runtime/bridges/executionRun/runtime/openInputs.ts';
                        const input = JSON.parse(readFileSync(0, 'utf8'));
                        try {
                            const { modelId, teamCredentialModel } = resolveExecutionRunChildSelection({ ...input, lifecycle: 'independent' });
                            process.stdout.write(JSON.stringify({ modelId, teamCredentialModel }));
                        } catch (error) {
                            process.stdout.write(JSON.stringify({ error: error.message }));
                        }
                    `], { cwd: workspace, env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../../apps/cli/tsconfig.json', import.meta.url)) }, input: JSON.stringify(request?.input), encoding: 'utf8' });
                expect(JSON.parse(parsed)).toEqual({ modelId: borrowedModel!.modelId, teamCredentialModel: borrowedModel });
                expect(request?.input).not.toHaveProperty('modelId');
                expect(request?.input).toHaveProperty('sessionConfigOptionOverrides', sessionConfigOptionOverrides);
            }
            expect(homes.requests.filter(({ path }) => path.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
            expect(captured.accountId).not.toBe(custodian.accountId);
            expect(homes.requests.filter(({ path }) => path.startsWith('/v4/connect/qualified/credential?'))).toHaveLength(0);
            expect(opened.runSignIns?.accounts ?? []).toEqual([]);
            return;
        }
        if (namesProvider) {
            expect(homes.requestsFor('/v4/connect/qualified/credential')).toHaveLength(0);
            expect(homes.requestsFor('/v1/account/entity-rows/connected-accounts/purposes')).toHaveLength(0);
            expect(opened.runSignIns).toMatchObject({ defaultsByAgentTargetKey: {}, accounts: [],
                providers: [{ connectionId: providerConnectionId, content: { catalog: { connections: [{ id: providerConnectionId }] } } }],
            });
            return;
        }
        // The Agent this Run names goes with its key beside it, and nothing of the other one.
        expect(JSON.stringify(received.mock.calls)).not.toMatch(/mine-key|somebody-elses-key/u);
        expect(JSON.stringify(opened)).not.toMatch(ownersKey ? /mine-key|guest\/mine/u : /somebody-elses-key|guest\/borrowed/u);
        if (omitted) {
            expect(JSON.stringify(received.mock.calls)).not.toContain('private-guest-command');
            expect(opened.runSignIns?.startContent).toMatchObject({ kind: 'direct', content: {
                mcp: { servers: [{ name: 'guest-tool', entry: { stdio: { command: 'private-guest-command' } } }] },
            } });
        }
        if (ownAgent) expect(opened.runSignIns).toMatchObject({ defaultsByAgentTargetKey: {}, accounts: [], ownAgents: [ownersKey ? borrowed : mine] });
        else expect(opened.runSignIns).toMatchObject({
            ...(omissions ? { startContentOmissions: omissions } : {}),
            defaultsByAgentTargetKey: savedPersonalPool ? { 'agent:happier.agent.codex/codex': ownCodexPool('pool') }
                : variant === 'saved default' || variant === 'unreadable Git name'
                    ? { 'agent:happier.agent.codex/codex': ownCodex.selection } : {},
            ...(variant === 'named Pool' || savedPersonalPool ? { pools: [{ service: account.service, groupId: 'pool', accountId: account.accountId }] } : {}),
            accounts: [{ account, content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: ownCodex.revision,
                payload: { v: 1, values: { accessToken: 'own-access', expiresAtMs: ownCodex.expiry } }, ...(settings ? { configuration: { ...settings, secretValues: {} } } : {}) } }] });
        if (savedPersonalPool) expect(homes.requests.filter(({ path }) => path.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
        // The computer finds this person's Project of the folder with the setup steps they agreed to, and hears of no other computer's.
        expect(requester?.invocation?.requesterPolicy?.projectRows).toEqual({ workspaceRefs: [here], setups: [{
            key: { kind: 'project-organization', serverId: binding.serverIdentityId, projectKey: here!.id }, value: { trustedSetup: 'steps-they-agreed-to' } }] });
        if (variant === 'saved default') {
            expect(opened.runSignIns?.startContent).toMatchObject({ kind: 'direct', content: {
                project: { directory: '/project', grant: { rows: { workspaceRefs: [here] } } },
            } });
            // A Service they start there also learns where they saved that it runs. Unread, the request says nothing about it.
            const { buildWorkspaceExecutionConfigRowIdV1, WORKSPACE_EXECUTION_CONFIG_ROUTE_V1 } = await import('@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1');
            const { sealWorkspaceExecutionConfigContentV1 } = await import('@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1');
            const { createDefaultWorkspaceExecutionSettingsV1 } = await import('@happier-dev/protocol/workspaces/projectWorkerPreferencesV1');
            const { readProjectRequestRowsOnDevice } = await import('@/sync/api/projects/projectRequestDevice');
            const saved = { ...createDefaultWorkspaceExecutionSettingsV1(), services: { web: { runsOn: { kind: 'primary' as const }, unavailable: 'fail' as const } } };
            const rowId = buildWorkspaceExecutionConfigRowIdV1({ serverId: here!.serverId, refId: here!.id });
            const start = () => readProjectRequestRowsOnDevice(captured, machineId, { actionId: 'localServices.launcher.start', input: {}, workspaceRefId: here!.id });
            homes.answer(serverId, `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`, { body: { status: 'present', revision: 1,
                content: sealWorkspaceExecutionConfigContentV1({ mode: 'e2ee', ...sealing, rowId, value: saved }) } });
            expect((await start()).setups?.map(({ value }) => value)).toEqual([{ trustedSetup: 'steps-they-agreed-to', executionSettings: { [here!.id]: saved } }]);
            homes.answer(serverId, `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`, { status: 503, body: { error: 'internal' } });
            expect((await start()).setups?.map(({ value }) => value)).toEqual([{ trustedSetup: 'steps-they-agreed-to' }]);
        }
        const carried = JSON.stringify(opened);
        expect(['own-refresh', 'own-client-secret', ...[secret, contentRoot].flatMap(key => [encodeBase64(key), encodeBase64(key, 'base64url')])]
            .some(value => carried.includes(value))).toBe(false);
    });

    it('authenticates the reply to a request sealed under the switched Home policy', async () => {
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const secret = new Uint8Array(32).fill(71);
        const captured = await captureEncryptedActionHome(secret, 1);
        const material = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) };
        const input = { machineId: 'machine-1', pluginId: 'example.plugin' };
        homes.answer(serverId, path, { select: body => {
            const request = ExternalActionRequestEnvelopeV2Schema.parse(body);
            expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                envelope: request, binding, material })).toMatchObject({ input });
            return { body: prepareExternalActionResponseV2({ binding, request, material, randomBytes: getRandomBytes,
                executedMachineId: 'machine-1', execution: { ok: true, result: 'accepted' } }).response };
        } });
        await expect(executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding, input }))
            .resolves.toEqual({ ok: true, result: 'accepted' });
        expect(homes.requestsFor(path)).toHaveLength(1);
    });
    it.each(['caller retirement', 'Account retirement', 'lost acknowledgement'] as const)(
        'settles a non-custodian Resume through Home HTTP after %s', async phase => {
            const caller = new AbortController();
            const signal = caller.signal;
            const captured = await captureLazyActionAccountContext(serverId, signal);
            const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
            const row = { ...createPlainMachineRowFixture({ id: 'machine-1', accountId: 'custodian' }),
                installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), accessClass: 'full' as const,
                access: { custodian: { accountId: 'custodian', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } };
            homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
                body: await createMachineReadBatchResponseFixture(body, id => id === row.id ? row : null).json(),
            }) });
            const actionId = 'session.open';
            const requestId = 'guest-resume';
            const actionPath = `/v1/actions/${actionId}`;
            homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
                const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'resume-proof', installationRecipient: installationRecipientAnswerFixture(installation, row.installationId), binding: {
                    ...binding, actionId, requestId, target: envelope.target, machineId: row.id,
                    installationId: row.installationId, custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
                    admittedMachineRole: 'use', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                } }) };
            } });
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            let reached!: () => void;
            const entered = new Promise<void>(resolve => { reached = resolve; });
            const resumed = { status: 'opened', sessionId: 'retained-session' };
            homes.answer(serverId, actionPath, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(request.envelope).toMatchObject({ input: { sessionId: 'retained-session', intent: 'resume' } });
                expect(request.executionAuthorization?.requesterAccountContext).toBeDefined();
                reached();
                return { respondAfter: held, ...(phase === 'lost acknowledgement' ? { status: 502 }
                    : { body: { v: 1, actionId, requestId, execution: { ok: true, result: resumed } } }) };
            } });
            const pending = executeOriginalAccountMachineAction({ account: captured, actionId, requestId,
                machineId: row.id, foreignTargetOnly: true,
                input: { sessionId: 'retained-session', intent: 'resume' }, signal });
            try {
                await entered;
                caller.abort();
                if (phase === 'Account retirement') await TokenStorage.removeCredentialsForServerUrl(captured.endpointUrl, { serverId });
                release();
                expect(await pending).toMatchObject(phase === 'caller retirement'
                    ? { ok: true, result: resumed } : { ok: false, errorCode: 'outcome_unknown' });
                expect(homes.requestsFor(actionPath)).toHaveLength(1);
            } finally { release(); await pending; captured.dispose(); }
        },
    );

    it.each(['effect-issued', 'effect-before-issuance', 'read-issued'] as const)(
        'keeps the catalog lifetime at the HTTP issuance boundary (%s)', async phase => {
            const caller = new AbortController();
            const actionId = phase === 'read-issued' ? 'plugins.list' : 'plugins.enable';
            const effectBinding = { ...binding, actionId, requestId: 'catalog-lifetime' };
            const effectPath = `/v1/actions/${actionId}`;
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            let reached!: () => void;
            const entered = new Promise<void>(resolve => { reached = resolve; });
            const captured = await captureLazyActionAccountContext(serverId, caller.signal,
                phase === 'effect-before-issuance' ? async () => { reached(); await held; return undefined; } : undefined);
            homes.answer(serverId, effectPath, { select: () => {
                reached();
                return { respondAfter: held, body: { v: 1, actionId, requestId: effectBinding.requestId,
                    execution: { ok: true, result: { completed: true } } } };
            } });
            const pending = executeOriginalAccountActionTransport({ account: captured, accountMode: 'plain', binding: effectBinding,
                input: { machineId: 'machine-1', pluginId: 'example.plugin' } });
            const settled = pending.then(result => ({ result }), error => ({ error }));
            try {
                await entered;
                caller.abort();
                release();
                // An issued effect is never reported as cancelled: its receipt settles. A read has no effect to
                // reconcile (a0c320ac33f reports a lost read reply as a network failure, not an unknown outcome),
                // so the caller's own cancellation of an issued read stays its cancellation.
                expect(await settled).toMatchObject(phase === 'effect-before-issuance' || phase === 'read-issued'
                    ? { error: { name: 'AbortError' } }
                    : { result: { ok: true, result: { completed: true } } });
                expect(homes.requestsFor(effectPath)).toHaveLength(phase === 'effect-before-issuance' ? 0 : 1);
            } finally { release(); await settled; captured.dispose(); }
        },
    );

    it.each(['before issuance', 'late refusal', 'Account retirement'] as const)(
        'uses issuance as the Send cancellation boundary (%s)', async phase => {
            const cancellation = new AbortController();
            const sendBinding = { ...binding, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requestId: 'send-1' };
            const sendPath = `/v1/actions/${sendBinding.actionId}`;
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            let reached!: () => void;
            const boundaryReached = new Promise<void>(resolve => { reached = resolve; });
            const captured = await captureLazyActionAccountContext(serverId, cancellation.signal,
                phase === 'before issuance' ? async () => { reached(); await held; return undefined; } : undefined);
            let requestSignal: AbortSignal | null | undefined;
            homes.answer(serverId, sendPath, { select: (_body, request) => {
                requestSignal = request.signal;
                reached();
                return { ...(phase === 'late refusal' ? { respondAfter: held } : { bodyAfter: held }),
                    body: { v: 1, actionId: sendBinding.actionId, requestId: sendBinding.requestId,
                        execution: { ok: false, errorCode: 'permission_denied', error: 'Unavailable' } } };
            } });
            const pending = executeOriginalAccountActionTransport({ account: captured, accountMode: 'plain', binding: sendBinding,
                input: { sessionId: 'session-1', message: 'Hello', localId: sendBinding.requestId } });
            const settled = pending.then(result => ({ result }), error => ({ error }));
            try {
                await boundaryReached;
                cancellation.abort();
                if (phase !== 'before issuance') expect(requestSignal?.aborted).toBe(false);
                if (phase === 'Account retirement') {
                    await TokenStorage.removeCredentialsForServerUrl(captured.endpointUrl, { serverId });
                    expect(requestSignal?.aborted).toBe(true);
                }
                release();
                if (phase === 'before issuance') {
                    expect(await settled).toMatchObject({ error: { name: 'AbortError' } });
                    expect(homes.requestsFor(sendPath)).toHaveLength(0);
                } else {
                    expect(await settled).toMatchObject({ result: { ok: false,
                        errorCode: phase === 'late refusal' ? 'permission_denied' : 'outcome_unknown' } });
                    expect(homes.requestsFor(sendPath)).toHaveLength(1);
                }
            } finally {
                release();
                await settled;
                captured.dispose();
            }
        },
    );

    it.each([
        { captureDefaults: true, observeCommit: false, additiveCurrentness: false },
        { captureDefaults: true, observeCommit: true, additiveCurrentness: false },
        { captureDefaults: false, observeCommit: true, additiveCurrentness: false },
        { captureDefaults: true, observeCommit: false, additiveCurrentness: true },
    ])('transports the signed UI Session caller without a review marker (defaults=$captureDefaults, observation=$observeCommit, additive=$additiveCurrentness)', async ({ captureDefaults, observeCommit, additiveCurrentness }) => {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const input = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
            creationKey: 'ordinary-ui-capture', executionTarget: { serverId: binding.serverIdentityId, machineId: 'machine-1' },
            directory: { kind: 'path', path: '/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            ...(observeCommit ? { observeSessionCommit: true } : {}),
        }));
        const sessionCreationDefaults = { context: buildManagedSessionDefaultsContext({
            personalDefaultsRow: { defaultAgentTarget: input.agentTarget, settings: { coordinationWorkAtOnce: { limit: 4 } } },
        }), authoredChoices: { executionTarget: input.executionTarget, agentTarget: input.agentTarget } };
        let receivedCapture: unknown;
        let receivedInput: unknown;
        homes.answer(serverId, 'POST /v1/home/governance/get', { body: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) });
        homes.answer(serverId, 'GET /v1/machines/machine-1/access', { body: {
            machineId: 'machine-1', custodian: { accountId: 'owner', displayName: 'Owner' },
            access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        await answerExternalActionAccountForHome(homes, serverId, { machineId: 'machine-1',
            tokenEpoch: 0, actionId: 'session.spawn_new', execute: (received, context) => {
                receivedInput = received;
                receivedCapture = context.invocation.sessionCreationDefaults;
                return projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId: 'created-session',
                    executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'notRequested' } });
            }, failure: value => {
                const parsed = ActionExecuteFailureSchema.safeParse(value);
                return parsed.success ? parsed.data : null;
            },
        });
        const currentnessPath = '/v1/account/encryption/currentness';
        const initialReadCount = homes.requestsFor(currentnessPath).length;
        if (additiveCurrentness) {
            homes.answer(serverId, `GET ${currentnessPath}`, { body: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' }, laterCurrentnessHint: true,
            } });
            const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
            invalidateAccountEncryptionModeCache({ serverId, reason: 'account-changes' });
        }
        const result = await createDefaultActionExecutor().execute('session.spawn_new', input, {
            surface: 'ui', authority: 'present_user', ...(captureDefaults ? { sessionCreationDefaults } : {}),
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sessionId: 'created-session' } });
        if (captureDefaults) expect(receivedCapture).toEqual({
            ...sessionCreationDefaults,
            multiProviderPool: null,
            quietReport: {
                status: 'available', value: { afterMinutes: 10 }, source: 'default', lock: null, groupConflict: false,
            },
            sessionMessageCollect: {
                status: 'available', value: { afterMinutes: 2 }, source: 'default', lock: null, groupConflict: false,
            },
            startSettingsApplied: {
                coordinationWorkAtOnce: { value: { limit: 4 }, source: 'personal-project' },
            },
        });
        else expect(receivedCapture).toMatchObject({ authoredChoices: {
            executionTarget: input.executionTarget, agentTarget: input.agentTarget,
        } });
        expect(receivedInput).toMatchObject(input);
        if (additiveCurrentness) {
            expect(homes.requestsFor(currentnessPath).length).toBeGreaterThan(initialReadCount);
            const sent = homes.requestsFor('/v1/actions/session.spawn_new');
            expect(sent).toHaveLength(1);
            expect(JSON.stringify(sent[0]?.input)).not.toContain('laterCurrentnessHint');
        }
    });
    it.each(['voice', 'api'] as const)('keeps the sealed %s Session caller terminal despite an observation preference', async surface => {
        account?.dispose();
        // R135's payload after the existing catalog binder selected Codex.
        const input = {
            executionTarget: { serverId: 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN', machineId: 'ea391815-b2f8-4485-903c-145019cbe76d' },
            directory: { kind: 'path', path: '.' },
            initialInput: { text: 'Create a file named teal containing the text blue.' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            observeSessionCommit: true,
        };
        const serverUrl = 'https://r135-spawn.test';
        serverId = await homes.addHome({ name: 'R135 spawn', serverUrl, serverIdentityId: input.executionTarget.serverId,
            accountId: 'owner', currentAccount: true, active: false });
        account = await captureLazyActionAccountContext(serverId);
        const receipt = projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId: 'created-session',
            executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: 'notRequested' } });
        let boundInput: unknown;
        await answerExternalActionAccountForHome(homes, serverId, { machineId: input.executionTarget.machineId,
            tokenEpoch: 0, actionId: 'session.spawn_new',
            execute: async (received, context) => {
                const bound = await bindCallerInput(getActionSpec('session.spawn_new'), received, {
                    surface: context.invocation.surface, actionCaller: context.invocation.caller,
                    serverId: input.executionTarget.serverId, externalActionTarget: context.target,
                });
                if (!bound.ok) return bound;
                boundInput = bound.input;
                return { ...receipt, newerPresentation: true };
            },
            failure: value => {
                const parsed = ActionExecuteFailureSchema.safeParse(value);
                return parsed.success ? parsed.data : null;
            },
        });
        if (!account) throw new Error('Expected captured R135 Account');
        const result = await executeOriginalAccountMachineAction({ account, input, actionId: 'session.spawn_new',
            requestId: `r135-spawn-${surface}`, machineId: input.executionTarget.machineId,
            authority: 'account_automation', invocation: { caller: { kind: 'host' }, surface, authority: 'account_automation' } });
        const { observeSessionCommit: _observer, ...terminalInput } = input;
        expect(boundInput).toEqual(terminalInput);
        expect(result, JSON.stringify(result)).toEqual({ ok: true, result: receipt });
    });
    it.each([
        { creator: true, intent: 'delete', accountMode: 'plain' },
        { creator: true, intent: 'delete', accountMode: 'e2ee' },
        { creator: false, intent: 'delete', accountMode: 'e2ee' },
        { creator: false, intent: 'stop', accountMode: 'e2ee' },
    ] as const)('runs admitted $intent without sharing Account material ($accountMode, creator=$creator)', async ({ creator, intent, accountMode }) => {
        if (!account) throw new Error('Expected captured Account');
        if (accountMode === 'e2ee') {
            const credentials = { ...account.credentials, secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url') };
            account.dispose();
            serverId = await homes.addHome({ name: 'Encrypted plugin transport', serverUrl: 'https://encrypted-plugin-transport.test',
                serverIdentityId: binding.serverIdentityId, accountId: 'owner', currentAccount: true,
                accountEncryptionMode: 'e2ee', credentials });
            homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
            account = await captureLazyActionAccountContext(serverId);
        }
        const { encryption } = await account.resolveAccountEncryption();
        const material = encryption ? { type: 'dataKey' as const, machineKey: encryption.getContentPrivateKey() } : undefined;
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(37));
        const actionId = intent === 'delete' ? 'machines.managed.delete' : 'machines.managed.power.set';
        const requestId = 'managed-control';
        const input = { homeId: binding.serverIdentityId, managedId: 'created-guest', when: 'now',
            expectedRevision: 0, intent, ...(intent === 'delete' ? { reviewedDependencies: true } : {}) };
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            if (!parsed.success) throw parsed.error;
            const request = parsed.data;
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-delete-proof', installationRecipient: installationRecipientAnswerFixture(keys, 'installation-1'), binding: {
                ...binding, actionId, requestId, machineId: 'machine-1', installationId: 'installation-1',
                custodianAccountId: 'custodian', accountEncryptionMode: accountMode,
                managedAdmission: { ...projectExternalActionManagedAdmissionV1(actionId, input),
                    ...(creator ? { authority: 'creator_recovery' } : {}) },
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
            } }) };
        } });
        let boundaryFailure: unknown;
        homes.answer(serverId, actionPath, { select: body => {
            try {
            const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            if (!parsed.success) throw parsed.error;
            const request = parsed.data;
            const authorization = request.executionAuthorization;
            if (!authorization) throw new Error('Missing admitted managed control');
            const recipient = { authorization, serverIdentityId: binding.serverIdentityId, machineId: 'machine-1',
                installationId: 'installation-1', installationXWing: installationXWingFixture(keys.secretKey) };
            const codec = openManagedControllerActionCodecV1(recipient);
            expect(codec).not.toBeNull();
            if (codec && material) expect(codec.machineKey).not.toEqual(material.machineKey);
            if (request.envelope.v === 2) expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                envelope: request.envelope, binding: { ...binding, actionId, requestId }, material: codec ?? material! })).toEqual({ input });
            const requester = openExternalActionRequesterAccountContextV1({ ...recipient, purpose: { kind: 'external_action' } });
            expect(requester).toBeNull();
            const execution = { ok: true as const, result: { kind: 'accepted', managedId: input.managedId, intentRevision: 1 } };
            return { body: request.envelope.v === 2 ? prepareExternalActionResponseV2({ binding: { ...binding, actionId, requestId },
                request: request.envelope, material: codec ?? material!, randomBytes: getRandomBytes, executedMachineId: 'machine-1', execution }).response
                : { v: 1, actionId, requestId, execution } };
            } catch (error) { boundaryFailure = error; throw error; }
        } });
        const requestParse = vi.spyOn(ExternalActionExecutionAuthorizationRequestV1Schema, 'parse');
        const result = await executeOriginalAccountActionTransport({ account, accountMode, binding: { ...binding, actionId, requestId }, input,
            authority: 'present_user', invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
            machineCustody: { accountMode, installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
                custodian: { accountId: 'custodian' } },
        }).finally(() => {
            const parsedRequestCount = requestParse.mock.calls.length;
            requestParse.mockRestore();
            expect(parsedRequestCount).toBe(1);
        });
        expect(boundaryFailure).toBeUndefined();
        expect(result).toMatchObject({ ok: true, result: { kind: 'accepted', managedId: input.managedId } });
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
    });
    it.each([undefined, 'mounted-session'])('sends an unbound host Action to Home with Session %s in its requester context', async sessionId => {
        const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
        const boundary = await answerExternalActionAccountForHome(homes, serverId, {
            actionId: 'action.invoke', machineId: 'machine-1', tokenEpoch: 0,
            execute: (input, { invocation }) => {
                expect(ActionInvokeInputSchema.parse(input)).toEqual({ action: { pluginId: 'happier.machine.crabbox', localId: 'install' },
                    expectedContributorOccurrenceId: 'crabbox-current', input: {} });
                expect(invocation).toMatchObject({ surface: 'ui', authority: 'present_user',
                    presentUserConfirmation: { actionId: 'action.invoke' } });
                expect(invocation?.defaultSessionId).toBe(sessionId);
                return { installed: true };
            },
        });
        expect(await machinePluginStructuredMessageActionExecute(boundary.machine.id, { serverId,
            qualifiedActionId: 'happier.machine.crabbox/install', expectedContributorOccurrenceId: 'crabbox-current',
            executionSurface: 'ui', input: {}, presentUserIntent: 'confirmed', sessionId,
        })).toEqual({ supported: true, result: { ok: true, result: { installed: true } } });
        expect(homes.requestsFor('/v1/actions/action.invoke')).toHaveLength(1);
    });
    it('refuses a prepared placement on another Machine before requesting execution authority', async () => {
        if (!account) throw new Error('Expected captured Account');
        answerOwnedMachine();
        const selectedTarget = { serverId, machineId: 'another-machine' };
        await expect(executeOriginalAccountMachineAction({ account, actionId: 'session.spawn_new',
            requestId: 'placement-mismatch', authority: 'present_user', machineId: 'machine-1',
            input: { executionTarget: selectedTarget, sessionPlacement: { kind: 'machine', target: selectedTarget },
                directory: { kind: 'path', path: '/tmp' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        })).rejects.toMatchObject({ issues: [expect.objectContaining({ path: ['sessionPlacement'] })] });
        expect(homes.requestsFor('/v1/actions/session.spawn_new/execution-authorization')).toEqual([]);
        expect(homes.requestsFor('/v1/actions/session.spawn_new')).toEqual([]);
    });
    it.each([
        { accessClass: 'restricted', olderAsk: false },
        { accessClass: 'full', olderAsk: false },
        { accessClass: 'restricted', olderAsk: true },
    ] as const)('reviews the plain Session with $accessClass access (older Ask=$olderAsk)', async ({ accessClass, olderAsk }) => {
        const plainBinding = { ...binding, serverIdentityId: 'srv_plain_approval_transport' };
        account?.dispose();
        serverId = await homes.addHome({ name: 'Plain Action Home', serverUrl: 'https://plain-action.test',
            serverIdentityId: plainBinding.serverIdentityId, accountId: plainBinding.accountId, currentAccount: true });
        const captured = account = await captureLazyActionAccountContext(serverId);
        answerNoAgentDefaults();
        const machineId = 'machine-1';
        const installationId = 'installation-1';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const installationSeed = installationXWingSeedFixture(installation.publicKey);
        const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: 'custodian' }), accessClass, installationId,
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            access: { custodian: { accountId: 'custodian', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
                ...(accessClass === 'restricted' ? { sessionStart: 'scoped' as const } : {}) } };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? row : null).json(),
        }) });
        homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {} } } });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        const skillId = 'picked-skill';
        const files = [{ path: 'SKILL.md', contentKind: 'utf8',
            contentBase64: encodeBase64(new TextEncoder().encode('---\nname: guest-check\ndescription: Check the release\n---\nThe exact picked Skill')) }];
        await captured.workflowArtifacts.create({ artifactId: skillId,
            header: { v: 1, kind: 'prompt_bundle.v2', title: 'Release check', bundleSchemaId: 'skills.skill_md_v1' },
            body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: files }),
        });
        const tool = { id: 'tool', name: 'picked-tool', transport: 'stdio' as const, stdio: { command: 'private-command', args: [] },
            env: {}, createdAt: 1, updatedAt: 1 };
        homes.answer(serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { v: 1, servers: [tool], bindings: [] } } } });
        const requestId = 'approved-plain-start';
        const sessionId = 'created-by-approval';
        const actionId = 'session.spawn_new';
        const actionPath = `/v1/actions/${actionId}`;
        const actionArgs = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
            creationKey: requestId, executionTarget: { serverId: plainBinding.serverIdentityId, machineId }, directory: { kind: 'path', path: '/tmp' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            capabilitySelection: { skills: { v: 1, forceIncludeSkillIds: [skillId], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
                mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [tool.id], forceExcludeServerIds: [] } },
        }));
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-approved-start', installationRecipient: installationRecipientAnswerFixture(installation, installationId),
                binding: { ...plainBinding, actionId, requestId, machineId, installationId, accountEncryptionMode: 'plain',
                    custodianAccountId: 'custodian', ...(accessClass === 'restricted' ? { restrictedTarget: true } : {}),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), machineRuntimeDemand: 'required' } } };
        } });
        homes.answer(serverId, actionPath, { select: async body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(envelope).toMatchObject({ v: 1, requestId, target: { kind: 'machine', machineId },
                input: { capabilitySelection: { skills: { forceIncludeSkillIds: [skillId] }, mcp: { forceIncludeServerIds: [tool.id] } } },
                ...(accessClass === 'restricted' ? { startValues: { mcp: { servers: [{ id: tool.id, name: tool.name }] } } } : {}) });
            expect(JSON.stringify(body)).not.toContain(tool.stdio.command);
            expect(JSON.stringify(body)).not.toContain(files[0]!.contentBase64);
            expect(executionAuthorization?.binding.requestEnvelopeDigest).toBe(computeExternalActionRequestEnvelopeDigestV1(envelope));
            if (accessClass === 'restricted') expect(executionAuthorization?.requesterAccountContext).toBeUndefined();
            return { body: { v: 1, actionId, requestId, execution: { ok: true, result: accessClass === 'restricted'
                ? { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId }
                : projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId,
                    executionTarget: { serverId: plainBinding.serverIdentityId, machineId },
                    organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } }) } } };
        } });
        homes.answer(serverId, `POST /v1/access-keys/${sessionId}/${machineId}`, { body: { success: true } });
        homes.answer(serverId, `POST /v1/sessions/${sessionId}/machine-secret-grants`, { select: async body => {
            const grants = SessionSecretGrantRequestV1Schema.parse(body);
            if (grants.operation !== 'set') throw new Error('Expected only the picked Skill');
            expect(grants.grants.map(grant => grant.credential)).toEqual([{ kind: 'startSkills' }]);
            await expect(openMachineSessionSecretGrantV1({ sessionCipher: null, issuer: { homeId: plainBinding.serverIdentityId, accountId: plainBinding.accountId },
                grant: grants.grants[0]!, machineId, installationId, sessionId, installationXWingSeed: installationSeed }))
                .resolves.toEqual({ kind: 'startSkills', skills: [{ skillId, files }] });
            return { body: { ok: true, grants: [] } };
        } });
        const { Modal } = await import('@/modal');
        const firstUse = vi.mocked(Modal.alertAsync);
        firstUse.mockClear();
        const result = await approveGuestSessionStart({ captured, row, actionArgs, requestId, olderAsk });
        expect(firstUse).not.toHaveBeenCalled();
        expect(result, JSON.stringify({ failure: result.ok ? (result.result as { execution?: unknown }).execution : result, routes: homes.requests.map(row => row.path) })).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
        expect(homes.requestsFor(`/v1/sessions/${sessionId}/machine-secret-grants`)).toHaveLength(accessClass === 'restricted' ? 1 : 0);
    });

    it.each(['preset', 'shared', 'shared-unclassified', 'full-guest', 'owned-spawn', 'delegated-accepted', 'delegated-automation', 'delegated-unclassified'] as const)('dispatches Home-admitted finite custody without controller inventory or a consent step (%s)', async recipient => {
        if (!account) throw new Error('Expected captured Account');
        const guestKeys = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const controllerKeys = installationKeyPairFixture(new Uint8Array(32).fill(29));
        const guestSeed = installationXWingSeedFixture(guestKeys.publicKey);
        const guest = recipient === 'shared' || recipient === 'shared-unclassified' || recipient === 'full-guest';
        const row = { ...createPlainMachineRowFixture({ id: 'machine-1', accountId: guest ? 'custodian' : 'owner' }),
            accessClass: recipient === 'shared' ? 'restricted' as const : recipient === 'shared-unclassified' ? undefined : 'full' as const,
            installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(guestKeys.publicKey, 'base64url'),
            ...(recipient === 'owned-spawn' ? { managedMachineRef: { homeId: binding.serverIdentityId, managedId: 'managed-guest' } } : {}),
            access: { custodian: { accountId: guest ? 'custodian' : 'owner', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
                ...(recipient === 'shared' ? { sessionStart: 'scoped' as const } : {}) } };
        const noticeRows = new Map<string, string>();
        homes.answer(serverId, 'POST /v1/kv', { select: body => {
            const mutation = (body as { mutations: Array<{ key: string; value: string; version: number }> }).mutations[0];
            if (!mutation) throw new Error('Expected one notice mutation');
            const exists = noticeRows.get(mutation.key);
            if (exists) return { status: 409,
                body: { success: false, errors: [{ key: mutation.key, error: 'version-mismatch', version: 0, value: exists }] } };
            expect(mutation.version).toBe(-1);
            noticeRows.set(mutation.key, mutation.value);
            return { body: { success: true, results: [{ key: mutation.key, version: 0 }] } };
        } });
        retirePresentationNotice();
        const notices: string[] = [];
        const stopNotices = subscribePresentationNotices(() => { const notice = readPresentationNotice(); if (notice) notices.push(notice.key); });
        if (recipient === 'shared-unclassified') {
            const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            deleteServerFeaturesSnapshot({ serverId });
            const features = createRootLayoutFeaturesResponse({
                features: { machines: { enabled: true, accessClassRead: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: binding.serverIdentityId } },
            });
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
        }
        let controllerReads = 0;
        const machineAccessClassHeaders: Array<string | null> = [];
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async (body, { init }) => {
            machineAccessClassHeaders.push(new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1));
            return { body: await createMachineReadBatchResponseFixture(body, id => {
                if (id === row.id && recipient !== 'preset') return row;
                controllerReads++;
                return null; // Can use on the guest grants no access to its controller.
            }).json() };
        } });
        const spawn = guest || recipient === 'owned-spawn' || recipient === 'preset';
        const actionId = spawn ? 'session.spawn_new' : 'projects.script.run';
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const sync = request.envelope.v === 1 ? projectWorkspaceSyncAdmissionInputV1(actionId, request.envelope.input)
                : request.envelope.workspaceSyncAdmission;
            const minted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-spawn-proof', installationRecipient: installationRecipientAnswerFixture(guestKeys, row.installationId), binding: { ...binding, actionId,
                target: request.envelope.target,
                machineId: row.id, installationId: row.installationId,
                custodianAccountId: row.access.custodian.accountId, accountEncryptionMode: 'plain',
                ...(request.envelope.sessionSpawnAdmission?.managedPresetAcquisition
                    ? { sessionPresetAcquisition: request.envelope.sessionSpawnAdmission.managedPresetAcquisition } : {}),
                machineRuntimeDemand: 'required',
                ...(sync ? { workspaceSyncAdmission: { relationshipId: sync.relationshipId ?? deriveWorkspaceSyncRelationshipId(binding.requestId),
                    sourceWorkspaceRefId: sync.sourceWorkspaceRefId,
                    source: { actorAccountId: 'owner', custodianAccountId: row.access.custodian.accountId,
                        machineId: sync.sourceMachineId, installationId: row.installationId, role: 'use', encryptionMode: 'plain' } } } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
                ...(recipient !== 'shared' ? { managedFiniteWake: { target: { homeId: binding.serverIdentityId, managedId: 'managed-guest',
                    enrolledMachineId: row.id, expectedIntentRevision: 0,
                    controller: { machineId: 'private-controller', installationId: 'controller-installation' },
                    reason: 'admitted-work', origin: { kind: 'finite-command', actionRequestId: binding.requestId } },
                    ...installationKeysAnswerFixture(controllerKeys, 'controller-installation'),
                    ...(recipient !== 'delegated-unclassified' ? { accessClass: 'full' } : {}),
                    ...(!guest ? { requesterCredentialDisclosure: { accountId: 'custodian', displayName: 'Custodian' } } : {}) } } : {}),
            });
            expect(isExternalActionAuthorizationBoundToEnvelope(minted.binding, { actionId, machineId: row.id, envelope: request.envelope }),
                JSON.stringify({ binding: minted.binding, envelope: request.envelope })).toBe(true);
            return { body: minted };
        } });
        homes.answer(serverId, actionPath, { select: body => {
            return { body: { v: 1, actionId, requestId: binding.requestId,
                execution: { ok: true, result: recipient === 'shared'
                    ? { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId: 'created-session' }
                    : spawn ? projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId: 'created-session',
                        executionTarget: { serverId: binding.serverIdentityId, machineId: row.id },
                        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } })
                    : { type: 'success', sessionId: 'created-session' } } } };
        } });
        const accessKeyPath = `/v1/access-keys/created-session/${row.id}`;
        homes.answer(serverId, `POST ${accessKeyPath}`, { select: body => {
            expect(body).toEqual({ data: expect.any(String) });
            return { body: { success: true } };
        } });
        const presetId = 'typed-secret-preset';
        if (recipient === 'shared') homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: {
            row: { status: 'present', revision: 4, content: { t: 'plain', v: ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true,
                promptStack: [], secretBindings: {}, definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: presetId,
                    name: 'Typed secret', createdAt: 1, updatedAt: 2, envVarRequirements: [],
                    extraEnvironmentVariables: [{ name: 'TYPED_TOKEN', value: 'typed-into-the-preset', isSecret: true }] } } }) } },
            transferControl: { status: 'present', revision: 1, content: { t: 'plain', v: {
                v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [] } } } } });
        const selectedReference = 'happier:shared-secret:v1:selected-for-session';
        const skillFiles = [{ path: 'SKILL.md', contentKind: 'utf8',
            contentBase64: encodeBase64(new TextEncoder().encode('---\nname: release-notes\ndescription: Writes them\n---\nSteps of the own Skill')) }];
        const skillRules: SkillRulesRecordV1 = { v: 1, rules: [
            { id: 'on:rule-skill', skillId: 'rule-skill', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 },
            // This rule applies only when the folder belongs to the named Project.
            { id: 'on:project-skill', skillId: 'project-skill', target: { t: 'project', projectKey: 'other-project' },
                enabled: true, createdAt: 1, updatedAt: 1 },
        ] };
        homes.answer(serverId, '/v2/account/settings', { body: { version: 0, content: { t: 'plain', v: {} } } });
        answerPromptLibraryRows([{ key: 'skill-rules', revision: 1,
            content: { t: 'plain', v: { key: 'skill-rules', value: skillRules } } }]);
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        if (recipient === 'shared') for (const id of ['own-skill', 'rule-skill']) {
            const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
            const seeded = await homes.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
                header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: 'Release notes', bundleSchemaId: 'skills.skill_md_v1' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: skillFiles }) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
            expect(seeded?.status).toBe(200);
        }
        const grantPath = '/v1/sessions/created-session/machine-secret-grants';
        homes.answer(serverId, '/v1/account/saved-secrets/resources/materials?resourceId=selected-for-session&expectedRevision=2', {
            body: { resources: [{ resourceId: 'selected-for-session', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Selected', kind: 'password', value: 'launch-only-value' } },
                entry: { ref: selectedReference, source: 'shared_resource', relationship: 'owner', name: 'Selected', kind: 'password',
                    revision: 2, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] },
        });
        homes.answer(serverId, `POST ${grantPath}`, { select: async body => {
            const grantRequest = SessionSecretGrantRequestV1Schema.parse(body);
            expect(grantRequest).toMatchObject({ operation: 'set', machineId: row.id, installationId: row.installationId, sessionId: 'created-session' });
            if (grantRequest.operation !== 'set') throw new Error('Expected requester grant publication');
            expect(grantRequest.grants.map(({ credential }) => credential)).toEqual([
                { kind: 'savedSecret', resourceId: 'selected-for-session', resourceRevision: 2 }, { kind: 'startEnvironment' }, { kind: 'startSkills' }]);
            await expect(Promise.all(grantRequest.grants.map(grant => openMachineSessionSecretGrantV1({ sessionCipher: null,
                issuer: { homeId: binding.serverIdentityId, accountId: binding.accountId },
                grant, machineId: row.id, installationId: row.installationId, sessionId: 'created-session', installationXWingSeed: guestSeed,
            })))).resolves.toEqual([{ kind: 'savedSecret', value: 'launch-only-value' },
                { kind: 'startEnvironment', values: { TYPED_TOKEN: 'typed-into-the-preset' } },
                // The Skill this person turned on everywhere comes like the one chosen for this start.
                { kind: 'startSkills', skills: ['rule-skill', 'own-skill'].map(skillId => ({ skillId, files: skillFiles })) }]);
            return { body: { ok: true, grants: [] } };
        } });
        const run = () => executeOriginalAccountMachineAction({ account: account!, actionId, requestId: binding.requestId,
            ...(recipient === 'preset' ? { invocation: { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const,
                sessionCreationDefaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {},
                    managedPresetAcquisition: { selection: { kind: 'preset' as const, homeId: binding.serverIdentityId, id: 'selected-preset', revision: 1 },
                        controller: { machineId: row.id, installationId: row.installationId } },
                    managedPresetControllerAccess: { installationMlDsa65PublicKey: encodeBase64(guestKeys.publicKey, 'base64url'), custodian: { accountId: row.access.custodian.accountId } },
                } } } : {}),
            authority: recipient === 'delegated-automation' ? 'account_automation' : 'present_user',
            machineId: row.id, input: !spawn ? { workspace: { serverId, workspaceId: 'workspace', machineId: row.id, rootPath: '/tmp' },
                selection: { kind: 'named', name: 'test' } } : projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                creationKey: 'shared-guest-spawn', executionTarget: { serverId, machineId: row.id },
                ...(recipient === 'shared' ? { sessionPlacement: { kind: 'machine', target: { serverId, machineId: row.id } },
                    profileId: presetId,
                    capabilitySelection: { skills: { v: 1, forceIncludeSkillIds: ['own-skill'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } },
                    secretReferenceOverlay: { v: 1, bindings: { LAUNCH_SECRET: { ref: selectedReference, revision: 2 } } } } : {}),
                ...(recipient === 'preset' ? { sessionPlacement: { kind: 'preset', homeId: binding.serverIdentityId, presetId: 'selected-preset' } } : {}),
                directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            })) });
        try {
            const result = await run();
            if (recipient === 'shared-unclassified') {
                expect(machineAccessClassHeaders).toEqual([null, '1']);
                expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false });
                const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
                const { resolveSessionSpawnNewActionFailureMessage } = await import('@/sync/ops/actions/sessionSpawnFailurePresentation');
                expect(resolveActionExecutionFailureMessage(result, 'fallback')).toBe(t('machines.sharing.upgradeRequired', {
                    machine: t('machines.sharing.accessClass.thisMachine'),
                }));
                if (!result || result.ok) throw new Error('Expected the foreign spawn to refuse');
                expect(resolveSessionSpawnNewActionFailureMessage(result, 'details', { displayName: 'Devbox' }))
                    .toBe(t('machines.sharing.upgradeRequired', { machine: 'Devbox' }));
                expect(homes.requestsFor(`${actionPath}/execution-authorization`)).toEqual([]);
                expect(homes.requestsFor(actionPath)).toEqual([]);
                expect(notices).toEqual([]);
                return;
            }
            expect(homes.requestsFor(`${actionPath}/execution-authorization`), JSON.stringify(result)).toHaveLength(1);
            expect(controllerReads).toBe(0);
            // Owner ruling 2026-11-23 "tell once, never block": no consent step on any path.
            expect(disclosureConsent).not.toHaveBeenCalled();
            if (recipient === 'delegated-automation') {
                expect(homes.requestsFor(actionPath)).toHaveLength(0);
                expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
                expect(notices).toEqual([]);
                return;
            }
            const effect = homes.requestsFor(actionPath)[0];
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(effect?.input);
            const authorization = request.executionAuthorization;
            if (!authorization) throw new Error('Expected admitted spawn or wake custody');
            if (recipient === 'shared') {
                expect(authorization).not.toHaveProperty('requesterAccountContext');
                expect(authorization).not.toHaveProperty('managedFiniteWake');
                expect(JSON.stringify(effect?.input)).not.toContain('typed-into-the-preset');
                expect(JSON.stringify(effect?.input)).not.toContain(skillFiles[0]!.contentBase64);
                expect(result).toMatchObject({ ok: true, result: { sessionId: 'created-session' } });
                expect(homes.requestsFor(accessKeyPath)).toHaveLength(1);
                expect(homes.requestsFor(grantPath)).toHaveLength(1);
                expect(homes.requestsFor('/v1/kv')).toHaveLength(0);
                expect(notices).toEqual([]);
                return;
            }
            if (!authorization.managedFiniteWake) throw new Error('Expected admitted wake custody');
            for (const destination of [
                { machineId: row.id, installationId: row.installationId, installationXWing: installationXWingFixture(guestKeys.secretKey),
                    purpose: { kind: 'external_action' } as const },
                { machineId: 'private-controller', installationId: 'controller-installation', installationXWing: installationXWingFixture(controllerKeys.secretKey),
                    purpose: { kind: 'managed_finite_wake', target: authorization.managedFiniteWake.target } as const },
            ].filter(target => target.machineId !== row.id || row.access.custodian.accountId !== 'owner')) {
                const opened = openExternalActionRequesterAccountContextV1({ authorization, serverIdentityId: binding.serverIdentityId, ...destination });
                expect(opened).toMatchObject({ token: createOtherComputerSignInTokenForTests(account!.accountId, destination.machineId) });
            }
            expect(JSON.stringify(effect?.input)).not.toContain(account?.credentials.token);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sessionId: 'created-session' } });
            expect(homes.requestsFor(accessKeyPath)).toHaveLength(0);
            expect(homes.requestsFor(grantPath)).toHaveLength(0);
            // The machine is absent from the app inventory, so the notice uses the unnamed copy.
            const told = guest ? row.id : 'private-controller';
            await vi.waitFor(() => expect(notices).toEqual([`machine-requester-use:${binding.serverIdentityId}:${told}`]));
            expect(noticeRows.size).toBe(1);
            expect(readPresentationNotice()).toMatchObject({ severity: 'info', sticky: true,
                message: expect.stringContaining(t('machineRequester.runsOnSomeoneElses', { machine: keepHyphenatedNameTogether(told) })) });
            retirePresentationNotice();
            // A second use of the same Machine proceeds and says nothing.
            expect(await run()).toMatchObject({ ok: true, result: { sessionId: 'created-session' } });
            expect(homes.requestsFor(actionPath)).toHaveLength(2);
            await vi.waitFor(() => expect(homes.requestsFor('/v1/kv')).toHaveLength(2));
            expect(notices).toHaveLength(1);
            expect(readPresentationNotice()).toBeNull();
        } finally { stopNotices(); }
    });
    it("sends a Team Preset's start with the member's own Action settings and no sign-in", async () => {
        if (!account) throw new Error('Expected captured Account');
        const controllerKeys = installationKeyPairFixture(new Uint8Array(32).fill(29));
        const actionId = 'session.spawn_new';
        const actionPath = `/v1/actions/${actionId}`;
        const homeId = binding.serverIdentityId;
        const controller = { machineId: 'team-controller', installationId: 'controller-installation' };
        const acquisition = { selection: { kind: 'preset' as const, homeId, id: 'team-preset', revision: 1 }, controller };
        const launch = { provider: { pluginId: 'acme.cloud', localId: 'computer' }, schemaVersion: 1, name: 'Team computer', choices: {} };
        const { sealManagedMachinePresetContentV1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const presetContent = sealManagedMachinePresetContentV1({ presetId: 'team-preset', mode: 'plain', content: { v: 1, name: launch.name, launch } });
        homes.answer(serverId, '/v2/account/settings', { body: { version: 5, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } } } } } });
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-preset-proof', installationRecipient: installationRecipientAnswerFixture(controllerKeys, controller.installationId), binding: { ...binding, actionId,
                target: request.envelope.target, ...controller, custodianAccountId: 'custodian', accountEncryptionMode: 'plain', restrictedTarget: true,
                sessionPresetAcquisition: { ...acquisition, admission: { delegated: true, presetContent, preset: { id: 'team-preset', homeId, revision: 1,
                    owner: { kind: 'team', teamId: 'team' }, controller, teamAcquireDelegated: true, contentEncryptionMode: 'plain',
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } },
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } });
            return { body: { ...authorization, futureField: true,
                installationRecipient: { ...authorization.installationRecipient, futureField: true } } };
        } });
        homes.answer(serverId, actionPath, { body: { v: 1, actionId, requestId: binding.requestId,
            execution: { ok: true, result: projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created',
                sessionId: 'member-session', executionTarget: { serverId: homeId, machineId: controller.machineId },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } }) } } });
        const result = await executeOriginalAccountMachineAction({ account, actionId, requestId: binding.requestId, authority: 'present_user',
            machineId: controller.machineId, invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
                sessionCreationDefaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {}, managedPresetAcquisition: acquisition,
                    managedPresetControllerAccess: { installationMlDsa65PublicKey: encodeBase64(controllerKeys.publicKey, 'base64url'),
                        custodian: { accountId: 'custodian' } } } },
            input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey: 'member-start',
                executionTarget: { serverId, machineId: controller.machineId }, directory: { kind: 'managed' }, permissionMode: 'default',
                sessionPlacement: { kind: 'preset', homeId, presetId: 'team-preset' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } })) });
        expect(result).toMatchObject({ ok: true, result: { sessionId: 'member-session' } });
        const effect = homes.requestsFor(actionPath)[0];
        const { executionAuthorization: authorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(effect?.input);
        if (!authorization) throw new Error('Expected the admitted start');
        expect(authorization.installationRecipient).toBeUndefined();
        const opened = openManagedControllerActionCodecV1({ authorization, serverIdentityId: homeId, ...controller,
            installationXWing: installationXWingFixture(controllerKeys.secretKey), includeInvocation: true });
        expect(opened?.invocation?.requesterPolicy).toMatchObject({ actionId, requestId: binding.requestId, approvalRequired: true,
            // The computer that takes the start decides its later steps by these, too.
            actionChoices: { settings: { actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }, settingsVersion: 5 } });
        expect(JSON.stringify([effect?.input, opened?.invocation])).not.toContain(account.credentials.token);
    });
    it.each(['legacy named Machine', 'legacy missing Machine', 'new pending row'] as const)('shows an Agent-originated first use on app startup and records it for other clients (%s)', async scenario => {
        if (!account) throw new Error('Expected captured Account');
        const machineId = scenario === 'legacy missing Machine' ? 'missing-destination' : 'agent-destination';
        const key = requesterMachineNoticeKey(machineId);
        const encoded = (value: unknown) => encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: value })));
        const owner = scenario === 'legacy missing Machine' ? null : 'Home Custodian';
        if (owner) {
            storage.getState().applyMachines([createHydratedPlainMachineFixture({
                id: machineId, accountId: 'custodian',
                machine: { metadata: null, access: { custodian: { accountId: 'custodian', displayName: owner },
                    role: 'use', resourceMode: 'plain', accessState: 'ready' } },
            })], false, { sourceServerId: serverId, sourceAccountId: 'owner' });
        }
        const machine = keepHyphenatedNameTogether(machineId);
        let row = { key, version: 0, value: encoded(scenario === 'new pending row' ? {} : { owner: 'Forged Custodian' }) };
        homes.answer(serverId, 'GET /v1/kv', { select: (_body, { url }) => ({
            body: { items: new URL(url).searchParams.has('afterKey') ? [] : [row] },
        }) });
        homes.answer(serverId, 'POST /v1/kv', { select: body => {
            expect(body).toEqual({ mutations: [{ ...row, value: encoded(true) }] });
            row = { ...row, version: 1, value: encoded(true) };
            return { body: { success: true, results: [{ key, version: row.version }] } };
        } });
        retirePresentationNotice();
        const dispose = observeRequesterMachineNotices(account);
        try {
            await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
                key: `machine-requester-use:${binding.serverIdentityId}:${machineId}`,
                emphasis: owner ? t('machineRequester.runsOn', { owner, machine }) : t('machineRequester.runsOnSomeoneElses', { machine }),
                message: expect.stringContaining(t('machineRequester.toldOnce')),
            }));
            expect(row).toEqual({ key, version: 1, value: encoded(true) });
        } finally { dispose(); retirePresentationNotice(); }
    });
    it.each(['matching', 'mismatched'] as const)('preserves the Machine availability cause and remedy with %s request correlation', async correlation => {
        const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
        const refusal = { error: 'invalid_request', code: 'target_unavailable',
            requestId: correlation === 'matching' ? binding.requestId : 'other-request', diagnostic };
        homes.answer(serverId, path, { status: 409, body: refusal });
        expect(await execute()).toMatchObject(correlation === 'matching'
            ? { ok: false, errorCode: 'target_unavailable', effectAttempted: false, details: diagnostic }
            : { ok: false, errorCode: 'invalid_action_output' });
    });
    it('marks an authenticated pre-open refusal as having attempted no effect', async () => {
        const refusal = projectExternalActionHttpError('credential_scope_denied');
        homes.answer(serverId, path, { status: refusal.statusCode, body: refusal.payload });
        expect(await execute()).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
    });
    it.each(['mint', 'effect'] as const)('preserves the Machine Manage cause at %s before credential disclosure', async stage => {
        if (!account) throw new Error('Expected captured Account');
        const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
            errorCode: 'machine_manage_required', httpStatus: null } as const;
        const refusal = projectExternalActionHttpError('credential_scope_denied', undefined, undefined,
            undefined, undefined, undefined, failureCause);
        homes.answer(serverId, stage === 'mint' ? `${path}/execution-authorization` : path,
            { status: refusal.statusCode, body: refusal.payload });
        const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding, input: {}, authority: 'present_user',
            ...(stage === 'mint' ? { machineCustody: { accountMode: 'plain' as const,
                installationId: 'installation-1', custodian: { accountId: 'foreign-owner' },
                installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') } } : {}) });
        expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false, failureCause });
        expect(disclosureConsent).not.toHaveBeenCalled();
        if (stage === 'mint') expect(homes.requestsFor(path)).toHaveLength(0);
    });
    it('mints retained managed follow-up authorization even for the requester own ordinary Machine', async () => {
        if (!account) throw new Error('Expected captured Account');
        answerOwnedMachine();
        const actionId = 'machines.setup.plan';
        const requestId = 'retained-setup-1';
        const actionPath = `/v1/actions/${actionId}`;
        const managedContinuation = { managedId: 'managed-1', creationRequestId: 'create-1', expectedIntentRevision: 0 };
        let admittedContinuation: unknown;
        let forwardedEnvelope: unknown;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            admittedContinuation = request.managedContinuation;
            return { body: { v: 1, token: 'home-managed-follow-up-proof', binding: {
                ...binding, actionId, requestId, machineId: 'machine-1', installationId: 'installation-1',
                custodianAccountId: 'owner', accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                managedContinuation: { ...managedContinuation,
                    acquireRequestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
            } } };
        } });
        homes.answer(serverId, actionPath, { select: body => {
            forwardedEnvelope = body;
            return { body: { v: 1, actionId, requestId, execution: { ok: true, result: { accepted: true } } } };
        } });
        const request = { account, machineId: 'machine-1', actionId, requestId,
            input: { homeId: binding.serverIdentityId, machineId: 'machine-1' }, managedContinuation };
        expect(await executeOriginalAccountMachineAction(request)).toEqual({ ok: true, result: { accepted: true } });
        expect(admittedContinuation).toEqual(managedContinuation);
        expect(forwardedEnvelope).toMatchObject({ executionAuthorization: { token: 'home-managed-follow-up-proof' } });
    });
    it('does not dispatch retained managed follow-up when Home refuses authorization', async () => {
        if (!account) throw new Error('Expected captured Account');
        answerOwnedMachine();
        const actionId = 'machines.setup.plan';
        const requestId = 'refused-managed-setup';
        const actionPath = `/v1/actions/${actionId}`;
        const refusal = projectExternalActionHttpError('action_not_admitted', requestId);
        homes.answer(serverId, `${actionPath}/execution-authorization`, { status: refusal.statusCode, body: refusal.payload });
        expect(await executeOriginalAccountMachineAction({ account, actionId, requestId, machineId: 'machine-1',
            input: { homeId: binding.serverIdentityId, machineId: 'machine-1' },
            managedContinuation: { managedId: 'managed-1', creationRequestId: 'create-1', expectedIntentRevision: 0 } }))
            .toMatchObject({ ok: false, errorCode: 'action_not_admitted' });
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
    });
    it.each(['target-active', 'another-active'] as const)('keeps the mounted Services list loading until an admitted empty or unavailable answer settles (%s)', async focus => {
        const { storage } = await import('@/sync/domains/state/storage');
        const runtime = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const priorStorage = storage.getState();
        const priorSnapshot = runtime.getAppliedActiveServerSnapshot();
        const priorAvailable = runtime.isAppliedActiveServerRuntimeAvailable();
        await initializeRealAppRuntimeForTests();
        installHomeGovernanceBoundaries(homes);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        const focusedHome = focus === 'target-active' ? serverId : await homes.addHome({
            name: 'Other focused Home', serverUrl: 'https://other-services-home.test',
            serverIdentityId: 'srv_other_services', accountId: 'other-owner', currentAccount: true, active: false,
        });
        await setActiveServerId(focusedHome, { scope: 'device' });
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://plugin-transport.test', { serverId });
        if (!credentials) throw new Error('Services list Home credentials unavailable');
        const focusedCredentials = focusedHome === serverId ? credentials : await TokenStorage.getCredentialsForServerUrl(
            'https://other-services-home.test', { serverId: focusedHome });
        if (!focusedCredentials) throw new Error('Focused Home credentials unavailable');
        await restoreConnectionToActiveServer(focusedCredentials);
        const actionId = 'machines.services.list';
        const actionPath = `/v1/actions/${actionId}`;
        const input = { serverId, machineId: 'machine-1' };
        // The front door carries a requester invocation for machine services (82d48c39aab), which seals to the installation key.
        const row = { ...createPlainMachineRowFixture({ id: input.machineId, accountId: 'owner' }), installationId: 'installation-1',
            installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() };
        answerOwnedMachine();
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => row).json(),
        }) });
        let finishRead!: () => void;
        const readGate = new Promise<void>(resolve => { finishRead = resolve; });
        let heldReads = 0;
        let resourceReads = 0;
        let checkingAddressedFrontDoor = true;
        // The mounted list's answer is admitted by this mint (the follow stream opens after it), so holding it keeps the list loading.
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: async body => {
            if (!checkingAddressedFrontDoor) { heldReads++; await readGate; }
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            return { body: { v: 1, token: 'home-list-loading-proof', installationRecipient: servedMachineActionRelayInstallationRecipient(row.installationId), binding: { ...binding, actionId, requestId: envelope.requestId,
                machineId: input.machineId, installationId: row.installationId, custodianAccountId: 'owner', accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
        } });
        let current: { kind: 'snapshot'; services: [] } | { kind: 'unavailable'; reason: 'admission_unavailable' } = { kind: 'snapshot', services: [] };
        const content = () => { const bytes = Buffer.from(JSON.stringify(current)); return { contentType: 'application/json',
            digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, bytesBase64: bytes.toString('base64') }; };
        if (!account) throw new Error('Captured Services list Account unavailable');
        // The mounted list follows its Resource over the daemon's host Resource follow stream (5db64ab785b); Home HTTP
        // keeps the finite Action and Resource reads.
        const follow = createHostResourceFollowSocketBoundary({ readBaseline: content });
        const socketBoundary = installDisconnectedServerSocketBoundary(follow.configure,
            { serverUrl: 'https://plugin-transport.test', token: credentials.token });
        homes.answer(serverId, actionPath, { select: async (body, request) => {
            const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
            const reply = (result: unknown) => ({ body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } } });
            const continuation = envelope.resourceContinuation;
            if (!continuation) {
                if (checkingAddressedFrontDoor) return reply(current);
                heldReads++;
                await readGate;
                return reply(current);
            }
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                heldReads++; resourceReads++; await readGate; return reply({ ok: true, resource: continuation.params.resource, ...content() });
            }
            return reply({ ok: true, closed: true });
        } });
        const { useMachineServicesList } = await import('@/components/machines/services/useMachineServices');
        const observations: Array<ReturnType<typeof useMachineServicesList>> = [];
        let unmount = async () => {};
        try {
            // An explicitly addressed Home remains reachable while another Home
            // owns focused Sync. The Resource cannot narrow that existing contract.
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            expect(await createFrontDoorActionExecute()(actionId, input,
                { surface: 'ui', authority: 'present_user', serverId })).toMatchObject({ ok: true, result: current });
            checkingAddressedFrontDoor = false;
            const hook = await renderHook(() => { const value = useMachineServicesList({ ...input, active: true });
                observations.push(value); return value; });
            unmount = () => hook.unmount();
            await vi.waitFor(() => expect(heldReads, JSON.stringify({
                states: observations.map(value => ({ pending: value.pending, errorCode: value.error?.code, unavailable: value.unavailable })),
                requests: homes.requests.map(request => ({ method: request.method, path: request.path })),
            })).toBeGreaterThan(0));
            expect(observations.length).toBeGreaterThan(0);
            expect(observations.every(value => value.pending && value.rows === null && value.unavailable === null)).toBe(true);
            await act(async () => { finishRead(); });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ rows: [], unavailable: null, pending: false }));
            await vi.waitFor(() => expect(follow.opened).toBeGreaterThan(0));
            const beforeInvalidation = resourceReads;
            current = { kind: 'unavailable', reason: 'admission_unavailable' };
            await act(async () => { follow.invalidate(content().digest); });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ rows: null, unavailable: 'admission_unavailable', pending: false }));
            // This is the client READ half of the existing digest-then-READ transport.
            expect(resourceReads).toBe(beforeInvalidation + 1);
        } finally {
            finishRead();
            await unmount();
            socketBoundary.dispose();
            await disconnectActiveServerConnection();
            storage.setState(priorStorage, true);
            runtime.publishAppliedActiveServerSnapshot(priorSnapshot, priorAvailable);
        }
    });
    it('does no hidden first-read work and never exposes a prior generation in a mounted logs hook', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const runtime = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const priorStorage = storage.getState();
        const priorSnapshot = runtime.getAppliedActiveServerSnapshot();
        const priorAvailable = runtime.isAppliedActiveServerRuntimeAvailable();
        await initializeRealAppRuntimeForTests();
        installHomeGovernanceBoundaries(homes);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await setActiveServerId(serverId, { scope: 'device' });
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://plugin-transport.test', { serverId });
        if (!credentials) throw new Error('Log generation Home credentials unavailable');
        await restoreConnectionToActiveServer(credentials);
        const actionId = 'machines.services.logs.read';
        const input = { serverId, machineId: 'machine-1', serviceId: 'worker' };
        const row = { ...createPlainMachineRowFixture({ id: input.machineId, accountId: 'owner' }), installationId: 'installation-1',
            installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => row).json(),
        }) });
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            return { body: { v: 1, token: 'home-hook-log-generation', installationRecipient: servedMachineActionRelayInstallationRecipient(row.installationId), binding: {
                ...binding, actionId, requestId: envelope.requestId, machineId: input.machineId,
                installationId: row.installationId, custodianAccountId: 'owner', accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        let logText = 'old generation output';
        homes.answer(serverId, actionPath, { select: body => {
            const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
            return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: {
                kind: 'page', page: { sourceRevision: 'source', text: logText, nextCursor: null, truncated: false },
            } } } };
        } });
        const { useMachineServiceFirstLogRead } = await import('@/components/machines/services/useMachineServices');
        const observations: Array<{ generation: string | null; state: ReturnType<typeof useMachineServiceFirstLogRead>['state'] }> = [];
        const hook = await renderHook<ReturnType<typeof useMachineServiceFirstLogRead>, Parameters<typeof useMachineServiceFirstLogRead>[0]>(props => {
            const value = useMachineServiceFirstLogRead(props);
            observations.push({ generation: props.expectedGeneration, state: value.state });
            return value;
        }, { initialProps: { ...input, expectedGeneration: 'generation-1', active: false } });
        try {
            await act(async () => { await hook.getCurrent().read(); });
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
            await hook.rerender({ ...input, expectedGeneration: 'generation-1', active: true });
            await act(async () => { await hook.getCurrent().read(); });
            expect(hook.getCurrent().state).toMatchObject({ kind: 'read', value: { page: { text: 'old generation output' } } });
            await hook.rerender({ ...input, expectedGeneration: 'generation-2', active: true });
            expect(observations.filter(value => value.generation === 'generation-2').every(value => value.state.kind !== 'read')).toBe(true);
            expect(homes.requestsFor(actionPath)).toHaveLength(1);
            await act(async () => { await hook.getCurrent().read(); });
            expect(hook.getCurrent().state).toMatchObject({ kind: 'read' });
            await hook.rerender({ ...input, expectedGeneration: null, active: true });
            expect(observations.filter(value => value.generation === null).every(value => value.state.kind !== 'read')).toBe(true);
            await act(async () => { await hook.getCurrent().read(); });
            expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
            expect(homes.requestsFor(actionPath)).toHaveLength(2);
            await hook.rerender({ ...input, expectedGeneration: 'generation-2', active: true });
            expect(hook.getCurrent().state).toMatchObject({ kind: 'read' });
            const retiredLifetime = hook.getCurrent().accountLifetime;
            if (!retiredLifetime) throw new Error('Expected the requested Home credential lifetime');
            // Retire the requested Home through its real credential owner, not
            // ambient focused-runtime publications that this binding ignores.
            await act(async () => {
                expect(await TokenStorage.removeCredentialsForServerUrl('https://plugin-transport.test', { serverId })).toBe(true);
            });
            expect(retiredLifetime.isCurrent()).toBe(false);
            await vi.waitFor(() => expect(hook.getCurrent().accountLifetime).toBeNull());
            expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
            expect(JSON.stringify(hook.getCurrent().state)).not.toContain('old generation output');
            await hook.rerender({ ...input, expectedGeneration: 'generation-2', active: false });
            await act(async () => { await hook.getCurrent().read(); });
            expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
            expect(homes.requestsFor(actionPath)).toHaveLength(2);
            logText = 'fresh credential output';
            await act(async () => { await homes.switchAccount(serverId, 'owner', { currentAccount: true }); });
            await vi.waitFor(() => expect(hook.getCurrent().accountLifetime?.isCurrent()).toBe(true));
            expect(hook.getCurrent().accountLifetime).not.toBe(retiredLifetime);
            expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
            expect(homes.requestsFor(actionPath)).toHaveLength(2);
            await hook.rerender({ ...input, expectedGeneration: 'generation-2', active: true });
            await act(async () => { await hook.getCurrent().read(); });
            expect(hook.getCurrent().state).toMatchObject({ kind: 'read', value: { page: { text: 'fresh credential output' } } });
            expect(homes.requestsFor(actionPath)).toHaveLength(3);
        } finally {
            await hook.unmount();
            await disconnectActiveServerConnection();
            storage.setState(priorStorage, true);
            runtime.publishAppliedActiveServerSnapshot(priorSnapshot, priorAvailable);
        }
    });

    it.each(['matching', 'receipt', 'mismatched', 'malformed'] as const)('preserves the Machine availability mint refusal through the UI logs Action (%s)', async reply => {
        if (!account) throw new Error('Expected captured Account');
        const actionId = 'machines.services.logs.read';
        const input = { serverId, machineId: 'machine-1', serviceId: 'worker' };
        const diagnostic = { reason: 'machine_installation_missing', requiredFact: 'machine_installation', remedy: 'register_machine' };
        const row = { ...createPlainMachineRowFixture({ id: input.machineId, accountId: 'owner' }), installationId: 'installation-1' };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => row).json(),
        }) });
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { status: 409, body: { error: 'invalid_request', code: 'target_unavailable',
                requestId: reply === 'mismatched' ? 'another-request' : request.envelope.requestId,
                ...(reply === 'receipt' ? { managedAdmission: { managedId: 'managed-machine' } } : {}),
                diagnostic: reply === 'malformed' ? { ...diagnostic, reason: 'unrecognized_reason' } : diagnostic } };
        } });
        const result = await executeOriginalAccountMachineAction({ account, actionId, input,
            requestId: 'ui-machine-availability-mint', machineId: input.machineId,
            machineServiceLogsGeneration: { expectedGeneration: 'selected-native-generation' } });
        expect(result).toMatchObject(reply === 'matching' || reply === 'receipt'
            ? { ok: false, errorCode: 'target_unavailable', effectAttempted: false, details: reply === 'receipt'
                ? { error: 'invalid_request', code: 'target_unavailable', requestId: 'ui-machine-availability-mint',
                    managedAdmission: { managedId: 'managed-machine' }, diagnostic } : diagnostic }
            : { ok: false, errorCode: 'admission_unavailable' });
        if (reply === 'mismatched' || reply === 'malformed') expect(result).not.toHaveProperty('details');
        expect(homes.requestsFor(`${actionPath}/execution-authorization`)).toHaveLength(1);
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
    });

    it('keeps the selected native generation through the real UI logs front door', async () => {
        const actionId = 'machines.services.logs.read';
        const input = { serverId, machineId: 'machine-1', serviceId: 'worker' };
        const machineServiceLogsGeneration = { expectedGeneration: 'selected-native-generation' };
        const row = { ...createPlainMachineRowFixture({ id: input.machineId, accountId: 'owner' }),
            installationId: 'installation-1', installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => row).json(),
        }) });
        const actionPath = `/v1/actions/${actionId}`;
        let receivedEnvelope: unknown;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            return { body: { v: 1, token: 'home-selected-log-generation', installationRecipient: servedMachineActionRelayInstallationRecipient(row.installationId), binding: {
                ...binding, actionId, requestId: envelope.requestId, machineId: input.machineId,
                installationId: row.installationId, custodianAccountId: 'owner', accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        const page = { kind: 'page', page: { sourceRevision: 'source', text: 'current output', nextCursor: null, truncated: false } };
        homes.answer(serverId, actionPath, { select: body => {
            const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
            receivedEnvelope = envelope;
            return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: page } } };
        } });
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        expect(await createFrontDoorActionExecute()(actionId, input, { surface: 'ui', serverId,
            expectedAccountId: 'owner', machineServiceLogsResource: machineServiceLogsGeneration }))
            .toEqual({ ok: true, result: page });
        expect(receivedEnvelope).toMatchObject({ input: { ...input, serverId: binding.serverIdentityId }, machineServiceLogsGeneration });
        expect(receivedEnvelope).not.toHaveProperty('resourceContinuation');
    });

    it('routes a native host Resource read through its original Account logs Action', async () => {
        const actionId = 'machines.services.logs.read';
        const resource = { hostRead: 'machines.services.logs' as const,
            input: { serverId, machineId: 'machine-1', serviceId: 'worker' },
            expectedGeneration: 'generation', sourceRevision: 'source' };
        const row = { ...createPlainMachineRowFixture({ id: 'machine-1', accountId: 'owner' }),
            installationId: 'installation-1' };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => row).json(),
        }) });
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            return { body: { v: 1, token: 'home-resource-proof', binding: {
                ...binding, actionId, requestId: envelope.requestId, machineId: 'machine-1', installationId: 'installation-1',
                custodianAccountId: 'owner', accountEncryptionMode: 'plain',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        const result = { ok: true, resource, contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`,
            bytesBase64: 'e30=' };
        homes.answer(serverId, actionPath, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } } };
        } });
        expect(await machinePluginUiResourceRead('machine-1', { serverId, accountId: 'owner', resource }))
            .toEqual({ supported: true, result });
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
    });

    it('answers a Machine Home no longer shows this Account as access loss, not a retryable admission', async () => {
        // Home's exact read cannot tell a withdrawn grant from a Machine that does not exist; neither can the answer.
        const resource = { hostRead: 'machines.services.list' as const, input: { serverId, machineId: 'machine-withdrawn' } };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => null).json(),
        }) });
        const before = homes.requests.length;
        expect(await machinePluginUiResourceRead('machine-withdrawn', { serverId, accountId: 'owner', resource }))
            .toMatchObject({ supported: true, result: { ok: false, code: 'access_denied' } });
        expect(homes.requests.slice(before).map(request => new URL(request.path, 'https://plugin-transport.test').pathname))
            .toEqual(['/v1/machines/read-batch']);
    });

    it('binds native logs continuation and generation into the exact Home-minted original invocation', async () => {
        if (!account) throw new Error('Expected captured Account');
        const logsBinding = { ...binding, actionId: 'machines.services.logs.read', requestId: 'logs-resource-read' };
        const input = { serverId, machineId: 'machine-1', serviceId: 'worker',
            cursor: { sourceRevision: 'native-source-1', token: 'selected-cursor' } };
        const resource = { hostRead: 'machines.services.logs' as const, input,
            expectedGeneration: 'generation-1', sourceRevision: 'native-source-1' };
        const resourceContinuation = { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ,
            params: { machineId: input.machineId, resource } };
        const machineServiceLogsGeneration = { expectedGeneration: resource.expectedGeneration };
        const actionPath = `/v1/actions/${logsBinding.actionId}`;
        const installation = installationKeyPairFixture();
        let mintedEnvelope: unknown;
        let receivedEnvelope: unknown;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            mintedEnvelope = envelope;
            return { body: { v: 1, token: 'home-native-logs-proof', installationRecipient: installationRecipientAnswerFixture(installation, 'installation-1'), binding: {
                ...logsBinding, machineId: 'machine-1', installationId: 'installation-1', custodianAccountId: 'owner',
                accountEncryptionMode: 'plain', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        homes.answer(serverId, actionPath, { select: body => {
            receivedEnvelope = typeof body === 'object' && body !== null && 'envelope' in body ? body.envelope : body;
            return { body: { v: 1, actionId: logsBinding.actionId, requestId: logsBinding.requestId,
                execution: { ok: true, result: { accepted: true } } } };
        } });
        const request = { account, accountMode: 'plain' as const, binding: logsBinding, input, resourceContinuation, machineServiceLogsGeneration,
            machineCustody: { accountMode: 'plain' as const, installationId: 'installation-1',
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian: { accountId: 'owner' } } };
        expect(await executeOriginalAccountActionTransport(request)).toEqual({ ok: true, result: { accepted: true } });
        expect(mintedEnvelope).toMatchObject({ input, resourceContinuation, machineServiceLogsGeneration });
        expect(receivedEnvelope).toEqual(mintedEnvelope);
    });

    it('checks the app demand in Home proof before forwarding requester custody', async () => {
        if (!account) throw new Error('Expected captured Account');
        const appBinding = { ...binding, actionId: 'registries.updates.check', requestId: 'app-update' };
        const input = { kind: 'app', environments: [{ environmentId: 'selected', expectedRevision: 3 }] };
        const actionPath = '/v1/actions/registries.updates.check';
        const keys = installationKeyPairFixture();
        let variant: 'missing' | 'substituted' | 'current' = 'missing';
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            const demand = projectExternalActionRegistryAppUpdateEnvelopeAdmissionV1({ actionId: appBinding.actionId, envelope });
            return { body: { v: 1, token: 'home-app-proof', installationRecipient: installationRecipientAnswerFixture(keys, 'installation-1'), binding: {
                ...appBinding, machineId: 'machine-1', installationId: 'installation-1', custodianAccountId: 'custodian',
                accountEncryptionMode: 'plain', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(variant === 'missing' ? {} : { registryAppUpdateAdmission: variant === 'current' ? demand
                    : { environments: [{ environmentId: 'another', expectedRevision: 3 }] } }),
            } } };
        } });
        homes.answer(serverId, actionPath, { body: { v: 1, actionId: appBinding.actionId,
            requestId: appBinding.requestId, execution: { ok: true, result: { checkedAt: 1, results: [] } } } });
        const captured = account;
        const call = () => executeOriginalAccountActionTransport({ account: captured, accountMode: 'plain', binding: appBinding, input,
            machineCustody: { accountMode: 'plain', installationId: 'installation-1', installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
                custodian: { accountId: 'custodian' } } });
        for (const invalid of ['missing', 'substituted'] as const) {
            variant = invalid;
            expect(await call()).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        }
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        variant = 'current';
        expect(await call()).toMatchObject({ ok: true, result: { checkedAt: 1, results: [] } });
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
    });

    it('reads the encrypted Send Machine once and observes its removal before the next admission', async () => {
        const captured = await captureEncryptedActionHome(new Uint8Array(32).fill(81));
        const machineId = 'send-machine';
        const sessionId = 'send-session';
        const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId, machineId, sessionId, installationId: 'send-installation', tokenEpoch: 0,
            execute(_input, { requestId }) {
                return { status: 'accepted', localId: requestId };
            },
        });
        const send = (localId: string) => executeOriginalAccountMachineAction({
            account: captured, actionId, requestId: localId, machineId, sessionTarget: { kind: 'session', sessionId },
            input: { sessionId, message: 'Hello', localId, reply: 'none' }, authority: 'present_user',
            invocation: { caller: { kind: 'host' }, authority: 'present_user', surface: 'ui' },
        });

        await expect(send('first-send')).resolves.toEqual({ ok: true, result: { status: 'accepted', localId: 'first-send' } });
        expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);

        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => null).json(),
        }) });
        await expect(send('second-send')).resolves.toMatchObject({ ok: false, errorCode: 'access_denied' });
        expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(2);
        expect(homes.requestsFor(bindExternalActionExecutionAuthorizationHttpPathV1(actionId))).toHaveLength(1);
    });

    it('batches exact Action admission without requesting Machine bodies', async () => {
        const machines = Array.from({ length: 100 }, (_, index) => createPlainMachineRowFixture({ id: `machine-${index}`, accountId: 'owner' }));
        const actionProjection = 'application/json;happier-machine-projection=action-bootstrap';
        const representations: Array<string | null> = [];
        let installation = installationKeyPairFixture(new Uint8Array(32).fill(34));
        homes.answer(serverId, '/v1/machines', { body: machines });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async (body, { init }) => {
            const projection = new Headers(init?.headers).get('accept');
            representations.push(projection);
            return { body: await createMachineReadBatchResponseFixture(body, id => {
                const machine = machines.find(candidate => candidate.id === id);
                if (!machine) return null;
                return projection === actionProjection ? { ...machine, metadata: null, daemonState: null,
                    installationId: 'same-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') } : machine;
            }).json() };
        } });
        if (!account?.readTransport) throw new Error('Expected captured Account');
        const { readMachineRows } = await import('./machines/machineRowsApi');
        const siblingAccount = await captureLazyActionAccountContext(serverId);
        onTestFinished(() => siblingAccount.dispose());
        const [first, duplicate, second, full] = await Promise.all([
            readOriginalAccountActionMachine(account, 'machine-42'),
            readOriginalAccountActionMachine(siblingAccount, 'machine-42'),
            readOriginalAccountActionMachine(account, 'machine-43'),
            readMachineRows({ readTransport: account.readTransport, machineIds: ['machine-42'] }),
        ]);
        expect(first).toMatchObject({ id: 'machine-42', installationId: 'same-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') });
        expect(duplicate).toEqual(first);
        expect(second).toMatchObject({ id: 'machine-43' });
        expect(full.get('machine-42')).toMatchObject({ metadata: expect.any(String) });
        expect(homes.requests.filter(request => new URL(request.path, 'https://plugin-transport.test').pathname === '/v1/machines')).toHaveLength(0);
        const requests = homes.requestsFor('/v1/machines/read-batch').map(({ input }, index) => [representations[index], input]);
        expect(requests).toHaveLength(2);
        expect(requests).toContainEqual([actionProjection, { machineIds: ['machine-42', 'machine-43'] }]);
        expect(requests).toContainEqual(['application/json;happier-machine-projection=presence-events-v1', { machineIds: ['machine-42'] }]);

        installation = installationKeyPairFixture(new Uint8Array(32).fill(35));
        expect(await readOriginalAccountActionMachine(account, 'machine-42')).toMatchObject({
            installationId: 'same-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
        });
        expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(3);
    });

    it('refuses private Machine discovery without a captured Account read transport', async () => {
        if (!account) throw new Error('Expected captured Account');
        const before = homes.requests.length;
        expect(await readOriginalAccountActionMachine({ ...account, readTransport: undefined }, 'machine-1')).toBeNull();
        expect(homes.requests.slice(before)).toHaveLength(0);
    });

    it('preserves Account page source and version through the real Machine Action envelope', async () => {
        answerOwnedMachine();
        const mountedBinding = { pluginId: 'com.acme.portable', contributionLocalId: 'page', occurrenceId: 'account-custody',
            pluginVersion: '1.0.0', sourceCustody: { kind: 'bundled_first_party' as const,
                packagedRuntime: { kind: 'source_declaration' as const, packageName: '@acme/portable' } } };
        homes.answer(serverId, path, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(envelope.pluginInvocation).toEqual({ kind: 'mountedPluginSurface', mountedBinding });
            return { body: { v: 1, actionId: binding.actionId, requestId: envelope.requestId,
                execution: { ok: true, result: { completed: true } } } };
        } });
        if (!account) throw new Error('Expected captured Account');
        expect(await executeOriginalAccountMachineAction({ account, machineId: 'machine-1', actionId: binding.actionId,
            requestId: binding.requestId, input: {}, actionCaller: { kind: 'plugin', ...mountedBinding } })).toMatchObject({ ok: true, result: { completed: true } });
    });
    it('carries an Account surface declaration through Action dispatch and the canonical executor into the Machine envelope', async () => {
        const { createActionExecutor } = await import('@happier-dev/protocol/actions');
        const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
        const { dispatchAppPageAction: dispatchPluginSurfaceAction } = await import('@/dev/testkit/harness/appPluginPage');
        const capturedAccount = account;
        if (!capturedAccount) throw new Error('Expected captured Account');
        answerOwnedMachine();
        const mountedBinding = { pluginId: 'com.acme.portable', contributionLocalId: 'page', occurrenceId: 'account-custody',
            pluginVersion: '1.0.0', sourceCustody: { kind: 'bundled_first_party' as const,
                packagedRuntime: { kind: 'source_declaration' as const, packageName: '@acme/portable' } } };
        let receivedInvocation: unknown;
        homes.answer(serverId, '/v1/actions/plugins.list', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            receivedInvocation = envelope.pluginInvocation;
            return { body: { v: 1, actionId: 'plugins.list', requestId: envelope.requestId,
                execution: { ok: true, result: { ok: true, kind: 'plugins_list', plugins: [] } } } };
        } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            // The native plugin-management effect leaves through its real HTTP adapter.
            pluginsDevLoopAction: async ({ actionId, input, context }) => {
                const result = await executeOriginalAccountMachineAction({ account: capturedAccount, machineId: 'machine-1',
                    requestId: 'page-dispatch', actionId, input, actionCaller: context.actionCaller });
                return result.ok ? result.result : result;
            },
        }));
        expect(await dispatchPluginSurfaceAction({ callerPluginId: mountedBinding.pluginId, callerContributionLocalId: 'page',
            callerBinding: mountedBinding, action: 'plugins.list', input: {}, hostAction: { execute: executor.execute } }))
            .toEqual({ ok: true, result: { ok: true, kind: 'plugins_list', plugins: [] } });
        expect(receivedInvocation).toEqual({ kind: 'mountedPluginSurface', mountedBinding });
    });
    it.each(['action_not_admitted', 'action_outcome_unknown'] as const)('preserves request correlation for %s and refuses a mismatched reply', async code => {
        const refusal = projectExternalActionHttpError(code, binding.requestId);
        homes.answer(serverId, path, { status: refusal.statusCode, body: refusal.payload });
        expect(await execute()).toMatchObject({ ok: false, errorCode: code, details: { requestId: binding.requestId } });
        homes.answer(serverId, path, { status: refusal.statusCode,
            body: projectExternalActionHttpError(code, 'another-request').payload });
        if (!account) throw new Error('Expected captured Account');
        expect(await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding, input: {} }))
            .toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    });

    it('projects native optional members before the strict envelope for other app Action families', async () => {
        homes.answer(serverId, path, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(envelope.input).toEqual({ machineId: 'machine-1', pluginId: 'example.plugin',
                options: { enabled: false, selection: null } });
            return { body: { v: 1, actionId: binding.actionId, requestId: binding.requestId,
                execution: { ok: true, result: { completed: true } } } };
        } });
        if (!account) throw new Error('Expected captured Account');
        expect(await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding, input: {
            machineId: 'machine-1', pluginId: 'example.plugin', optional: undefined,
            options: { optional: undefined, enabled: false, selection: null },
        } })).toEqual({ ok: true, result: { completed: true } });
        expect(homes.requestsFor(path)).toHaveLength(1);
    });

    it.each([new Map(), [undefined], { callback: () => true }])('refuses genuinely non-JSON input before HTTP issuance (%j)', async invalid => {
        if (!account) throw new Error('Expected captured Account');
        const onTransportIssued = vi.fn();
        expect(await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding,
            input: { invalid }, onTransportIssued })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(homes.requestsFor(path)).toEqual([]);
        expect(onTransportIssued).not.toHaveBeenCalled();
    });

    it('keeps non-spawn Action lifetime independent from the Session startup budget', async () => {
        let release!: () => void;
        homes.answer(serverId, path, { respondAfter: new Promise<void>(resolve => { release = resolve; }),
            body: { v: 1, actionId: binding.actionId, requestId: binding.requestId,
                execution: { ok: true, result: { completed: true } } } });
        if (!account) throw new Error('Expected captured Account');
        vi.useFakeTimers();
        let settled = false;
        const pending = executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding,
            input: { machineId: 'machine-1', pluginId: 'example.plugin' }, authority: 'present_user' })
            .finally(() => { settled = true; });
        await waitForHomeGovernance(() => expect(homes.requestsFor(path)).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(readSpawnSessionRpcTimeoutMsFromEnv() + 1);
        expect(settled).toBe(false);
        release();
        await expect(pending).resolves.toEqual({ ok: true, result: { completed: true } });
    });

    it('preserves the typed daemon refusal while keeping the effect outcome uncertain', async () => {
        const diagnostic = { reason: 'daemon_rpc_refused', errorCode: 'RPC_FORBIDDEN' };
        homes.answer(serverId, path, { status: 502, body: { error: 'invalid_request', code: 'action_outcome_unknown',
            requestId: binding.requestId, diagnostic } });
        expect(await execute()).toMatchObject({ ok: false, errorCode: 'action_outcome_unknown', details: { diagnostic } });
    });

    describe('protected approval decision HTTP responses', () => {
        const decisionBinding = { ...binding, actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, requestId: 'decision-1' };
        const decisionPath = `/v1/actions/${decisionBinding.actionId}`;
        let material: { type: 'dataKey'; machineKey: Uint8Array };
        beforeEach(async () => {
            const captured = await captureEncryptedActionHome(new Uint8Array(32).fill(19));
            const { encryption } = await captured.resolveAccountEncryption();
            if (!encryption) throw new Error('Expected protected decision material');
            material = { type: 'dataKey', machineKey: encryption.getContentPrivateKey() };
        });

        function decide() {
            if (!account) throw new Error('Expected captured Account');
            return executeOriginalAccountActionTransport({ account, accountMode: 'e2ee', binding: decisionBinding,
                input: { artifactId: 'approval-1', decision: 'approve' }, authority: 'present_user' });
        }

        const plainText = 'upstream connection failed';
        const html = '<html><body>internal gateway error</body></html>';
        const gatewayReplies = [502, 503, 504].flatMap(status => [
            { status, contentType: 'text/plain', body: plainText },
            { status, contentType: 'text/html', body: html },
        ]);

        it.each([...gatewayReplies, { status: 200, contentType: 'text/plain', body: plainText }])(
            'classifies HTTP $status with a $contentType body after a protected decision', async ({ status, contentType, body }) => {
                setRuntimeFetch((input, init) => String(input) === `${encryptedHomeUrl}${decisionPath}`
                    ? Promise.resolve(new Response(body, { status, headers: { 'content-type': contentType } }))
                    : homes.request(input, init));
                try {
                    const result = await decide();
                    expect(result).toMatchObject({ ok: false, errorCode: status === 200 ? 'invalid_action_output' : 'outcome_unknown' });
                    if (status !== 200) {
                        expect(result).toMatchObject({ failureCause: { httpStatus: status } });
                        expect(result).not.toHaveProperty('effectAttempted');
                        expect(JSON.stringify(result)).not.toContain(body);
                        expect(readActionOutputDiagnostic(result)?.exception).toBeUndefined();
                    }
                } finally {
                    installHomeGovernanceBoundaries(homes);
                }
            },
        );

        it('still opens the protected decision response', async () => {
            const execution = { ok: true as const, result: { status: 'executed' } };
            homes.answer(serverId, decisionPath, { select: body => {
                const envelope = ExternalActionRequestEnvelopeV2Schema.parse(body);
                return { body: prepareExternalActionResponseV2({ binding: decisionBinding, request: envelope,
                    material, randomBytes: getRandomBytes, executedMachineId: 'machine-1', execution }).response };
            } });
            expect(await decide()).toEqual(execution);
        });
    });

    it('keeps the server’s empty post-dispatch 502 acknowledgement loss uncertain', async () => {
        // An older loaded Home sends this exact empty response after its daemon
        // dispatcher reports submitted_unknown, without a retry.
        homes.answer(serverId, path, { status: 502 });
        expect(await execute()).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    });

    it('returns a typed refusal when an effect cannot reach Home before issuance', async () => {
        if (!account) throw new Error('Expected captured Account');
        const disconnected = { ...account, requestEffectReceipt: async () => { throw new TypeError('Failed to fetch'); } };
        const result = await executeOriginalAccountActionTransport({ account: disconnected, accountMode: 'plain', binding,
            input: { machineId: 'machine-1', pluginId: 'example.plugin' }, authority: 'present_user' });
        expect(result).toMatchObject({ ok: false, errorCode: 'server_unreachable', effectAttempted: false,
            failureCause: { phase: 'external_action.http.execute', errorClass: 'TypeError' } });
        expect(homes.requestsFor(path)).toHaveLength(0);
    });

    it('keeps an issued Action uncertain when its HTTP observer loses the response', async () => {
        homes.answer(serverId, path, { dispatchThenFail: true });
        const result = await execute();
        expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown',
            failureCause: { phase: 'external_action.http.execute', errorClass: 'TypeError', errorCode: null, httpStatus: null } });
        expect(readActionOutputDiagnostic(result)).toMatchObject({
            exception: { errorClass: 'TypeError', message: expect.any(String) },
        });
        expect(JSON.stringify(result)).not.toContain('Failed to fetch');
    });

    it.each(['deploy', 'promote', 'rollback', 'wizard'] as const)('recovers a Team %s result published after the first lookup', async kind => {
        if (!account) throw new Error('Expected captured Account');
        const captured = account;
        const { recoverUiDeploymentActionResult } = await import('./deployments/deploymentActions');
        const { readDeploymentActionOperationRequestIdV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        const { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_PROMOTE_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } =
            await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
        const { publishHomeAccountChange, publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { buildDeploymentAccountChangeV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        const { buildDeploymentReceiptCompletionWakeV1 } = await import('@happier-dev/protocol/plugins/events/hostReferencesV1');
        const { ACTION_OPERATION_LIST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/operations/actionIdsV1');
        const actionId = kind === 'rollback' ? DEPLOYMENT_ROLLBACK_ACTION_ID_V1
            : kind === 'promote' ? DEPLOYMENT_PROMOTE_ACTION_ID_V1 : DEPLOYMENT_DEPLOY_ACTION_ID_V1;
        const machineId = 'team-controller';
        const requestId = `team-${kind}-press`;
        const operationId = `admitted-team-${kind}`;
        const route = `/v1/actions/${actionId}`;
        const rollout = { ...binding, actionId, requestId, target: { kind: 'machine', machineId } } as const;
        const environment = { serverId: rollout.serverIdentityId, environmentId: 'env' };
        const native = { ...environment, requestKey: 'native-request' };
        const input = kind === 'rollback' ? { ...native, deploymentId: 'old' }
            : kind === 'promote' ? { ...native, sourceEnvironmentId: 'staging', sourceDeploymentId: 'old', artifact: 'image' }
            : kind === 'wizard' ? { ...environment, targetLinkId: 'target' }
            : { ...native, targetLinkId: 'target', sha: 'a'.repeat(40) };
        const nativeRequestId = readDeploymentActionOperationRequestIdV1(actionId, input);
        if (kind === 'wizard') expect(nativeRequestId).toBeUndefined();
        else expect(nativeRequestId).toEqual(expect.any(String));
        const requestIdentity = { actionId, requestId: nativeRequestId ?? requestId };
        const failure = { errorCode: 'private_scope_unenforceable', error: 'private_scope_unenforceable' };
        const scope = { accountId: captured.accountId, machineId };
        const receipt = { ok: true, environmentId: 'env', revision: 2, deploymentId: 'receipt',
            deploymentRevision: 3, state: 'succeeded' };
        const terminal = { version: 1, revision: 2, operationId, ...requestIdentity, scope,
            title: 'Rollout', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'unsupported',
            ...(kind === 'rollback' ? { state: 'failed', error: failure } : { state: 'succeeded', result: receipt }) };
        const firstRead = createDeferred<'empty'>();
        let published = false;
        const list = vi.fn((request: unknown) => {
            expect(request).toMatchObject({ machineId, requestIdentity });
            if (published) return { items: [terminal], nextCursor: null };
            firstRead.resolve('empty');
            return { items: [], nextCursor: null };
        });
        await answerExternalActionAccountForHome(homes, serverId, { actionId: ACTION_OPERATION_LIST_ACTION_ID_V1,
            machineId, tokenEpoch: 0, requesterInvocation: 'none', execute: list });
        await answerExternalActionAccountForHome(homes, serverId, { actionId: ACTION_OPERATION_GET_ACTION_ID_V1,
            machineId, tokenEpoch: 0, requesterInvocation: 'none', execute: () => ({ kind: 'found', operation: terminal }) });
        homes.answer(serverId, route, { dispatchThenFail: true });
        const execution = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'plain', binding: rollout, input });
        expect(execution).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => event === SOCKET_RPC_EVENTS.CALL
                ? { ok: false, error: 'Forbidden', errorCode: 'Forbidden' } : { ok: true });
        }, { serverUrl: captured.endpointUrl, token: captured.credentials.token });
        const controller = new AbortController();
        onTestFinished(() => controller.abort());
        try {
            const recovery = recoverUiDeploymentActionResult({ account: captured, actionId, input, machineId, requestId,
                context: { signal: controller.signal }, execution });
            await expect(Promise.race([firstRead.promise, recovery])).resolves.toBe('empty');
            published = true;
            if (kind === 'wizard') {
                const change = buildDeploymentAccountChangeV1({ environmentId: receipt.environmentId,
                    deploymentId: receipt.deploymentId, revision: receipt.deploymentRevision, projectSourceId: 'source' });
                const completed = buildDeploymentReceiptCompletionWakeV1(receipt.environmentId, receipt.deploymentId,
                    { revision: receipt.deploymentRevision, state: 'succeeded', occurredAt: 4 });
                publishHomeAccountChangeWake(serverId,
                    { t: 'account-change', changeKinds: ['account'], entityIds: [change.entityId, completed] }, 'catch-up-pending');
            } else {
                publishHomeAccountChange(serverId, undefined, { source: 'connected' });
            }
            await expect(recovery).resolves.toMatchObject(kind === 'rollback'
                ? { ok: false, ...failure } : { ok: true, result: receipt });
            expect(list).toHaveBeenCalledTimes(2);
            expect(homes.requestsFor(route)).toHaveLength(1);
        } finally {
            socketBoundary.dispose();
        }
    });

    it('rejoins the same signed rollback request after losing the first response', async () => {
        if (!account) throw new Error('Expected captured Account');
        const rollback = { ...binding, actionId: 'deployments.rollback', requestId: 'rollback-press' } as const;
        const route = '/v1/actions/deployments.rollback';
        const recovery: import('./externalActionAccountTransport').UiActionResponseRecovery = {};
        let issued: unknown;
        const refusal = { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' };
        homes.answer(serverId, route, { select: body => {
            if (issued === undefined) {
                issued = body;
                return { dispatchThenFail: true };
            }
            expect(body).toEqual(issued);
            return { body: { v: 1, actionId: rollback.actionId, requestId: rollback.requestId, execution: refusal } };
        } });
        expect(await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: rollback,
            input: { serverId: rollback.serverIdentityId, environmentId: 'env', deploymentId: 'old', requestKey: 'rollback-press' },
            responseRecovery: recovery })).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        expect(homes.requestsFor(route)).toHaveLength(1);
        account.dispose();
        account = await captureLazyActionAccountContext(serverId);
        const readApproval = vi.fn(async () => null);
        expect(await recovery.resume?.({ account, readApproval })).toMatchObject(refusal);
        expect(readApproval).toHaveBeenCalledTimes(1);
        expect(homes.requestsFor(route)).toHaveLength(2);
    });

    it('returns an admitted rollback approval from the owner with no second Action POST', async () => {
        if (!account) throw new Error('Expected captured Account');
        const rollback = { ...binding, actionId: 'deployments.rollback', requestId: 'rollback-press' } as const;
        const route = '/v1/actions/deployments.rollback';
        const recovery: import('./externalActionAccountTransport').UiActionResponseRecovery = {};
        homes.answer(serverId, route, { dispatchThenFail: true });
        expect(await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: rollback,
            input: { serverId: rollback.serverIdentityId, environmentId: 'env', deploymentId: 'old' },
            responseRecovery: recovery })).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        const { deriveApprovalRequestSourceIdFromIdentityV1 } = await import('@happier-dev/protocol/approvals/creation');
        const { deriveAccountScopedArtifactIdV1 } = await import('@happier-dev/protocol/artifacts/idScope');
        const artifactId = deriveAccountScopedArtifactIdV1(rollback.accountId, deriveApprovalRequestSourceIdFromIdentityV1({
            homeId: rollback.serverIdentityId, accountId: rollback.accountId, requesterId: rollback.accountId,
            actionId: rollback.actionId, requestId: rollback.requestId, target: rollback.target,
        }));
        const accepted = { ok: true, result: { kind: 'approval_request_created', artifactId, actionId: rollback.actionId } } as const;
        const readApproval = vi.fn(async () => accepted);
        expect(await recovery.resume?.({ account, readApproval })).toEqual(accepted);
        expect(readApproval).toHaveBeenCalledExactlyOnceWith(artifactId, rollback.requestId);
        expect(homes.requestsFor(route)).toHaveLength(1);
    });

    it('retains the response body read failure after an Action was issued', async () => {
        let rejectBody!: (error: unknown) => void;
        const bodyAfter = new Promise<void>((_resolve, reject) => { rejectBody = reject; });
        homes.answer(serverId, path, { bodyAfter,
            body: { v: 1, actionId: binding.actionId, requestId: binding.requestId,
                execution: { ok: true, result: { completed: true } } } });
        const pending = execute();
        await waitForHomeGovernance(() => expect(homes.requestsFor(path)).toHaveLength(1));
        rejectBody(new TypeError('Failed to read Action response'));
        const result = await pending;
        expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown',
            failureCause: { phase: 'external_action.http.execute', errorClass: 'TypeError', errorCode: null, httpStatus: null } });
        expect(readActionOutputDiagnostic(result)).toMatchObject({
            exception: { errorClass: 'TypeError', message: expect.any(String) },
        });
        expect(JSON.stringify(result)).not.toContain('Failed to read Action response');
    });

    it('retains canonical uncertainty when an issued write exhausts its caller-owned budget', async () => {
        let release!: () => void;
        homes.answer(serverId, path, { respondAfter: new Promise<void>(resolve => { release = resolve; }),
            body: { v: 1, actionId: binding.actionId, requestId: binding.requestId,
                execution: { ok: true, result: { completed: true } } } });
        if (!account) throw new Error('Expected captured Account');
        vi.useFakeTimers();
        const timeoutMs = readSpawnSessionRpcTimeoutMsFromEnv();
        const pending = executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding,
            input: { machineId: 'machine-1', pluginId: 'example.plugin' }, authority: 'present_user', timeoutMs });
        try {
            await waitForHomeGovernance(() => expect(homes.requestsFor(path)).toHaveLength(1));
            await vi.advanceTimersByTimeAsync(timeoutMs + 1);
            await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
            expect(homes.requestsFor(path)).toHaveLength(1);
        } finally { release(); }
    });

    it.each([
        { status: 200 },
        { status: 502, body: { notAnActionResponse: true } },
    ])('does not reinterpret another malformed response as known acknowledgement loss (%j)', async answer => {
        homes.answer(serverId, path, answer);
        expect(await execute()).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    });

    it.each(['invalid_envelope', 'project_requester_home_unavailable'] as const)('preserves a schema-valid pre-dispatch refusal (%s) instead of making it uncertain', async code => {
        const refusal = projectExternalActionHttpError(code, binding.requestId);
        homes.answer(serverId, path, { status: refusal.statusCode, body: refusal.payload });
        expect(await execute()).toMatchObject({ ok: false, errorCode: code });
    });
});


it.each([{ code: 'target_not_local', stage: 'effect' }, { code: 'credential_scope_denied', stage: 'effect' },
    { code: 'target_not_local', stage: 'mint' }, { code: 'credential_scope_denied', stage: 'mint' }] as const)('keeps closed cause, phase and request correlation for $code at $stage', async ({ code, stage }) => {
    const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'RPC_FORBIDDEN', httpStatus: 403 } as const;
    const refusal = code === 'credential_scope_denied'
        ? projectExternalActionHttpError(code, binding.requestId, undefined, { admissionStage: 'daemon_rpc', errorCode: 'RPC_FORBIDDEN', failureCause })
        : projectExternalActionHttpError(code, binding.requestId, undefined, undefined, 'target_installation', undefined, failureCause);
    homes.answer(serverId, stage === 'mint' ? `${path}/execution-authorization` : path, { status: refusal.statusCode, body: refusal.payload });
    if (!account) throw new Error('Expected captured Account');
    const result = stage === 'mint' ? await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding, input: {}, authority: 'present_user',
        machineCustody: { accountMode: 'plain', installationId: 'installation-1', custodian: { accountId: 'foreign-owner' },
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') } }) : await execute();
    expect(result).toMatchObject({ ok: false, errorCode: code, requestId: binding.requestId, failureCause,
        ...(code === 'target_not_local' ? { details: { phase: 'target_installation' } } : {}) });
});

it('keeps an outer-only V1 execution failure correlation after matching the response', async () => {
    homes.answer(serverId, path, { body: { v: 1, actionId: binding.actionId, requestId: binding.requestId,
        execution: { ok: false, errorCode: 'target_not_local', error: 'target_not_local' } } });
    expect(await execute()).toMatchObject({ ok: false, requestId: binding.requestId, errorCode: 'target_not_local' });
});


it.each([
    { sourceMachineId: 'machine-1', correlated: true, sourceOffline: true },
    { sourceMachineId: 'another-machine', correlated: true, sourceOffline: false },
    { sourceMachineId: 'machine-1', correlated: false, sourceOffline: false },
])('names the offline Copy once source only if the Home refused that computer ($sourceMachineId, $correlated)', async ({
    sourceMachineId, correlated, sourceOffline,
}) => {
    if (!account) throw new Error('Expected captured Account');
    const machineId = 'machine-1';
    const homeId = binding.serverIdentityId;
    const requestId = 'copy-workflow-start';
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const actionPath = `/v1/actions/${actionId}`;
    const project = { machineId: sourceMachineId, directory: '/test-project', sessionPlacement: {
        kind: 'preset' as const, homeId, presetId: 'cloud-preset', projectFiles: { kind: 'copy_once' as const },
        projectFilesSource: { target: { serverId: homeId, machineId: sourceMachineId }, directory: '/test-project' },
    } };
    const controller = { machineId, installationId: 'installation-1' };
    const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
    homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(request.machineId).toBe(machineId);
        return { status: 409, body: { error: 'invalid_request', code: 'target_unavailable', diagnostic,
            ...(correlated ? { requestId } : {}) } };
    } });
    const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain',
        binding: { ...binding, actionId, requestId, target: { kind: 'machine', machineId, project: { ...project, machineId } } },
        input: { runId: requestId, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'step', id: 'check', document: { text: 'Read the project', references: [], attachments: [] },
            input: [], result: { kind: 'text' },
        }] } } },
        machineCustody: { accountMode: 'plain', installationId: controller.installationId, custodian: { accountId: account.accountId } },
        workflowPlacement: { workflowPreparation: { project, acquisition: { controller,
            selection: { kind: 'preset', homeId, id: project.sessionPlacement.presetId, revision: 1 } } } } });
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
        details: sourceOffline
            ? { code: 'target_unavailable', reason: 'workspace_unavailable', errorCode: WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1 }
            : diagnostic });
    expect(homes.requestsFor(actionPath)).toHaveLength(0);
});

it('continues a retained Workflow press when the controller has no published access class', async () => {
    if (!account) throw new Error('Expected captured Account');
    const { ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1 } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    const { WorkflowRunStartRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const runId = '11111111-1111-4111-8111-111111111111';
    const homeId = binding.serverIdentityId;
    const controller = { machineId: 'original-controller', installationId: 'installation-1' };
    const project = { machineId: 'authored-machine', directory: '/repo',
        sessionPlacement: { kind: 'preset' as const, homeId, presetId: 'saved-preset' } };
    const target = { kind: 'machine' as const, machineId: controller.machineId, project: { ...project, machineId: controller.machineId } };
    const start = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: {
        version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'check', document: { text: 'Read the project', references: [], attachments: [] },
            input: [], result: { kind: 'text' } }],
    } } });
    const retainedBinding = { ...binding, actionId, requestId: 'original-workflow-press', target };
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: retainedBinding.requestId, target, input: start,
        workflowPreparation: { project, acquisition: { controller, selection: { kind: 'preset', homeId, id: 'saved-preset', revision: 4 } } } });
    const row = ManagedGetOutputV1Schema.parse({ id: 'retained-machine', homeId, custodianAccountId: 'custodian',
        launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Original guest', choices: {} },
        enrollmentIdentity: { kind: 'existingUser', role: 'adopted' }, controller,
        allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        retainedWorkflowRoot: { binding: retainedBinding, envelope } });
    homes.answer(serverId, managedMachineActionEndpointPathV1('machines.managed.get'), { body: row });
    homes.answer(serverId, `/v1/machines/${controller.machineId}`, { body: { machine: {
        ...createPlainMachineRowFixture({ id: controller.machineId, accountId: 'custodian' }),
        installationId: controller.installationId, installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url'),
    } } });
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const refusal = projectExternalActionHttpError('target_not_local', retainedBinding.requestId);
    homes.answer(serverId, mintPath, { status: refusal.statusCode, body: refusal.payload });

    const result = await executeOriginalAccountMachineAction({ account, actionId, input: start, authority: 'present_user',
        requestId: 'retry-from-app', machineId: project.machineId, machineTarget: { kind: 'machine', machineId: project.machineId, project } });

    expect(result).toMatchObject({ ok: false, errorCode: 'target_not_local', requestId: retainedBinding.requestId });
    const requests = homes.requestsFor(mintPath);
    expect(requests).toHaveLength(1);
    expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(requests[0]?.input).envelope).toEqual(envelope);
});

const replayOwnAgentTarget = (definitionId: string) => ({
    kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId,
});

async function answerPressedWorkflowReplay(params: {
    account: NonNullable<typeof account>; machineId: string; secret?: Uint8Array; discussionId?: string; ownAgents?: boolean; deletedPresetInstallationId?: string;
    sourceArtifactId?: string;
}) {
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
        await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { machineId, secret } = params;
    const ownerAccountId = params.account.accountId;
    const runId = 'ada793c2-d4ee-4ee9-8938-d4619c526ee0';
    const providerConnectionId = ProviderConnectionIdSchema.parse('pc_pressed_replay');
    const roleId = 'replay-writer';
    const targetKey = 'agent:happier.agent.codex/codex';
    const roleOverrides = [{ roleId, engine: { agentTargetKey: targetKey, providerConnectionId, modelId: 'writer-model' } }];
    const installationId = params.deletedPresetInstallationId;
    const preset = installationId ? LaunchProfileV2Schema.parse({
        v: SESSION_PRESET_BODY_VERSION, id: 'guest-deleted-preset', name: 'Guest Preset', createdAt: 1, updatedAt: 1,
    }) : undefined;
    const definition = params.ownAgents ? {
        version: 1, defaults: {}, blocks: [
            { kind: 'step', id: 'check', document: { text: 'Write it' }, execution: { agentTarget: replayOwnAgentTarget('mine'),
                ...(preset ? { profileId: preset.id } : {}) } },
            { kind: 'step', id: 'replace', document: { text: 'Review it' }, execution: { agentTarget: replayOwnAgentTarget('borrowed') } },
        ],
    } : { version: 1, defaults: {}, inputs: [],
        roles: [{ roleId, name: 'Writer', instructions: [], runsAs: { kind: 'session' }, engine: { agentTargetKey: targetKey } }],
        blocks: [{ kind: 'step', id: 'check', document: { text: 'Write it' }, execution: { roleId } }],
    };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition, roleOverrides: params.ownAgents ? undefined : roleOverrides, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct', ...(params.discussionId ? { discussion: { messageId: 'earlier-message', throughSeq: 1,
                discussion: { serverId: binding.serverIdentityId, discussionId: params.discussionId } } } : {}) },
            authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true, readLaunchProfile: async id => preset?.id === id ? preset : null },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const contentRoot = secret && deriveAccountContentRootV2(secret);
    const startChoicesReceipt = preset && installationId && contentRoot && await (async () => {
        const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
        const { sealRunStartChoicesReceiptV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
        const { projectRunStartEnvironmentSelectorV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
        const transferControl = { status: 'present', revision: 1, content: sealProfileTransferContentV1({
            mode: 'e2ee', material: { type: 'contentRoot', contentRoot }, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0,
                inventory: [{ kind: 'account_row', id: preset.id, revision: 1 }] },
        }) };
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: { transferControl, row: { status: 'deleted', revision: 2 } } });
        const { PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { AUTHORING_MEMORY_ROUTE_V1 } = await import('@happier-dev/protocol/account/authoringMemory');
        homes.answer(serverId, `GET ${PROFILE_ROWS_ROUTE_V1}`, { body: { status: 'listed',
            rows: [{ id: preset.id, revision: 2, content: null }], nextCursor: null, complete: true,
            referenceGuardRevision: 'absent', transferControl, diagnostics: [] } });
        homes.answer(serverId, `GET ${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`, { body: { status: 'absent' } });
        homes.answer(serverId, `GET ${PROFILE_REFERENCE_GUARD_ROUTE_V1}`, { body: { status: 'absent' } });
        return sealRunStartChoicesReceiptV1(contentRoot, { serverIdentityId: binding.serverIdentityId, accountId: ownerAccountId, installationId, runId },
            [{ selector: projectRunStartEnvironmentSelectorV1({ profileId: preset.id }), sources: {} }], getRandomBytes);
    })();
    const runDataKey = contentRoot && getRandomBytes(32);
    const dataEncryptionKey = contentRoot && runDataKey
        ? encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot, dataKey: runDataKey, randomBytes: getRandomBytes }))
        : null;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...(runDataKey ? { mode: 'e2ee' as const, runDataKey, randomBytes: getRandomBytes } : { mode: 'plain' as const }),
        acceptedSnapshot: { ...accepted.snapshot, ...(startChoicesReceipt ? { startChoicesReceipt } : {}) },
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: ownerAccountId, runId },
    }));
    const mode = secret ? 'e2ee' : 'plain';
    homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { body: {
        run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId, machineId, sourceArtifactId: params.sourceArtifactId ?? null }), acceptedEnvelope,
        checkpointEnvelope: null, resultEnvelope: null,
        keyCensus: { runId, ownerAccountId, visibleTeamId: null, encryptionMode: mode, access: 'owner',
            ownerAccountCurrentness: { mode, version: 1, contentKeyFingerprint: secret
                ? createAccountEncryptionCurrentnessFixtureForCredentials(params.account.credentials).contentKeyFingerprint : null },
            dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [] },
    } });
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: [{ v: 1, id: providerConnectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
            role: 'named', displayName: 'Writer connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        machineGrants: [{ v: 1, connectionId: providerConnectionId, machineId,
            connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }],
    });
    homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
        content: sealProviderConnectionsContentV1(secret
            ? { mode: 'e2ee', catalog, material: { type: 'legacy', secret },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }
            : { mode: 'plain', catalog, material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain' }) }),
    } });
    return { runId, runDataKey, providerConnectionId, definition };
}

it('sends a role Workflow to the plain Account’s own Restricted computer', async () => {
    if (!account) throw new Error('Expected the plain Account');
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const actionPath = `/v1/actions/${actionId}`;
    const machineId = 'machine-1';
    const installationId = 'own-restricted-workflow';
    const custodian = { accountId: account.accountId };
    const requestId = 'eca760ee-b248-4b93-a8e3-d47c5929c8da';
    const root = { ...binding, actionId, requestId };

    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'plain', v: {} } } });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    answerPromptLibraryRows([]);
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
        const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, token: 'home-own-workflow-proof', binding: { ...root, machineId, installationId,
            custodianAccountId: custodian.accountId, admittedMachineRole: 'manage', accountEncryptionMode: 'plain',
            restrictedTarget: true, restrictedWorkflowStart: true, workflowRequesterConfirmation,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
    } });
    const execution = { ok: true, result: { runId: requestId } };
    homes.answer(serverId, actionPath, { body: { v: 1, actionId, requestId, execution } });

    const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: root,
        authority: 'present_user',
        input: { runId: requestId, source: { kind: 'inline', definition: { version: 1, defaults: {}, inputs: [],
            blocks: [{ kind: 'step', id: 'check', document: { text: 'Review the change' }, input: [],
                execution: { roleId: 'reviewer' } }],
        } } },
        machineCustody: { accountMode: 'plain', installationId, custodian, accessClass: 'restricted', sessionStart: 'scoped' },
    });

    expect(result).toEqual(execution);
    expect(homes.requestsFor(actionPath)).toHaveLength(1);
});

it.each([false, true])('sends the accepted Provider sign-in for a plain pressed full replay (verified computer: %s)', async verified => {
    if (!account) throw new Error('Expected the plain Account');
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const actionPath = `/v1/actions/${actionId}`;
    const machineId = 'machine-1';
    const installationId = 'plain-replay-installation';
    const custodian = { accountId: 'custodian' };
    const requestId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
    const root = { ...binding, actionId, requestId };
    const discussionId = '7a7b8f43-55c8-4a7b-9f0c-6d2f7e1f4b10';
    const replay = await answerPressedWorkflowReplay({ account, machineId, discussionId });
    const { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } = await import('@happier-dev/protocol/automations/automationActionTriggerV1');
    homes.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: { v: 1, rows: [] } });
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'plain', v: {} } } });
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    const installedEd = installationKeyPairFixture(getRandomBytes(32));
    const installation = installationRecipientAnswerFixture(installedEd, installationId);
    const homeId = binding.serverIdentityId;
    let installationRecipient: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>['installationRecipient'] =
        { ...installation, accessClass: 'full' };
    if (verified) {
        const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
        const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const recoverySecret = getRandomBytes(32);
        const pqSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
        const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
            homeId, accountId: custodian.accountId, recoverySecret, incumbentSigningSeed: recoverySecret, pqSigningSeed,
        });
        const installationBinding = await signMachineInstallationBindingV1({
            recoverySecret, randomBytes: getRandomBytes,
            accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(pqSigningSeed), 'base64url'),
            payload: { v: 1, homeId, accountId: custodian.accountId, machineId, installationId,
                installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey },
        });
        if (!installationBinding) throw new Error('Expected the signed installation fixture');
        installationRecipient = { ...installation, accessClass: 'restricted', installationBinding, custodianRecipient };
    }
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
        const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, token: 'home-plain-replay-proof', installationRecipient, binding: { ...root, machineId, installationId,
            custodianAccountId: custodian.accountId, admittedMachineRole: 'use', accountEncryptionMode: 'plain',
            restrictedTarget: true, restrictedWorkflowStart: true, workflowRequesterConfirmation,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
    } });
    homes.answer(serverId, actionPath, { body: {} });
    const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: root,
        authority: 'present_user', input: { runId: requestId, source: { kind: 'inline', replay: { runId: replay.runId },
            definition: { version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'placeholder', document: { text: 'Replay' } }] } } },
        machineCustody: { accountMode: 'plain', installationId, custodian, accessClass: 'restricted', sessionStart: 'scoped' },
    });
    const delivered = homes.requestsFor(actionPath);
    expect(delivered, JSON.stringify(result)).toHaveLength(1);
    // The rerun answers the Discussion the earlier Run answered.
    expect(homes.requestsFor(bindExternalActionExecutionAuthorizationHttpPathV1(actionId))[0]?.input)
        .toMatchObject({ workflowRequesterConfirmation: { discussionId } });
    const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(delivered[0]?.input);
    expect(envelope).toMatchObject({ workflowRunProviderSignIns: { providers: [
        { connectionId: replay.providerConnectionId, content: { catalog: { connections: [{ id: replay.providerConnectionId }] } } },
    ] } });
    if (verified) {
        if (!executionAuthorization) throw new Error('Expected the delivered Workflow authorization');
        const opened = await openManagedControllerActionCodecV1({ authorization: executionAuthorization, includeInvocation: true,
            installationXWing: installationXWingFixture(installedEd.secretKey), machineId, installationId, serverIdentityId: homeId });
        expect(opened?.runSignIns).toMatchObject({ providers: [{ connectionId: replay.providerConnectionId }] });
    }
});

it.each([
    { kind: 'Run', shared: false },
    { kind: 'Review', shared: false },
    { kind: 'Run', shared: true },
    { kind: 'Review', shared: true },
    { kind: 'Run', shared: true, wrongBinding: true },
] as const)('plain Restricted $kind checks selected sign-ins (provider shared: $shared)', async ({ kind, shared, ...variant }) => {
    if (!account) throw new Error('Expected the plain Account');
    const actionId = kind === 'Run' ? EXECUTION_RUN_START_ACTION_ID_V1 : REVIEW_START_ACTION_ID_V1;
    const actionPath = `/v1/actions/${actionId}`;
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const machineId = 'machine-1';
    const installationId = 'guest-run-plain-installation';
    const custodian = { accountId: 'different-custodian' };
    const recipient = { ...installationRecipientAnswerFixture(installationKeyPairFixture(), installationId),
        accessClass: 'full' as const };
    const root = { ...binding, actionId, requestId: 'plain-restricted-run' };
    const wrongBinding = 'wrongBinding' in variant;
    const owner = { homeId: root.serverIdentityId, machineId, custodianAccountId: custodian.accountId, installation: recipient };
    const proof = wrongBinding ? {
        custodianRecipient: (await signGuestComputerFixture(owner)).custodianRecipient,
        installationBinding: (await signGuestComputerFixture(owner)).installationBinding,
    } : undefined;
    const connectionId = 'guest-run-plain-provider';
    const modelSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId,
        modelId: 'selected-model' };
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
            role: 'named', displayName: 'Guest connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        machineGrants: shared ? [{ v: 1, connectionId, machineId,
            connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }] : [],
    });
    homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
        content: sealProviderConnectionsContentV1({ mode: 'plain', catalog, material: null,
            writePolicy: admitAccountWritePolicy({ mode: 'plain' }) }),
    } });
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'plain', v: {} } } });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, mintPath, { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, token: 'home-plain-run-proof', installationRecipient: { ...recipient, ...proof }, binding: { ...root, machineId, installationId,
            custodianAccountId: custodian.accountId, admittedMachineRole: 'use', accountEncryptionMode: 'plain',
            restrictedTarget: true, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
    } });
    homes.answer(serverId, actionPath, { body: { v: 1, actionId, requestId: root.requestId,
        execution: { ok: true, result: { runId: 'plain-run' } } } });
    const input = kind === 'Run'
        ? { machineId, intent: 'agent', instructions: 'Check the working tree',
            modelSelection,
            connectedServices: { v: 2, bindingsByServiceId: {} },
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' }
        : { target: { kind: 'detached' }, instructions: 'Review the working tree',
            reviewers: [{ kind: 'engine', engineId: 'codex', connectedServices: null, modelSelection,
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }] };
    const result = await executeOriginalAccountActionTransport({ account, accountMode: 'plain', binding: root,
        authority: 'present_user', input,
        machineCustody: { accountMode: 'plain', installationId, custodian, accessClass: 'restricted', sessionStart: 'scoped' },
    });
    const delivered = homes.requestsFor(actionPath);
    if (wrongBinding) {
        expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
            failureCause: { errorCode: 'machine_key_changed' } });
        expect(delivered).toHaveLength(0);
        return;
    }
    if (!shared) {
        expect(result).toMatchObject({ ok: false, errorCode: 'placement_cannot_use_provider',
            details: { connectionId }, effectAttempted: false });
        expect(delivered).toHaveLength(0);
        return;
    }
    expect(delivered, JSON.stringify(result)).toHaveLength(1);
    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(delivered[0]?.input);
    expect(envelope).toMatchObject({ workflowRunProviderSignIns: { providers: [
        { connectionId, content: { catalog: { connections: [{ id: connectionId }] } } },
    ] } });
});

it.each([
    { title: 'starts a guest Run with its chosen Preset', kind: 'start', own: false, recipient: 'verified' },
    { title: 'starts a custodian Run with its chosen Preset', kind: 'start', own: true, recipient: 'verified' },
    { title: 'starts on a signed Full installation through a Restricted grant', kind: 'start', own: false, recipient: 'verified-full' },
    { title: 'continues a live Run with only the invocation', kind: 'send', own: false, recipient: 'verified' },
    { title: 'continues a live Run through a Restricted grant on Full', kind: 'send', own: false, recipient: 'verified-full' },
    { title: 'starts a guest Review with its own Discussion key', kind: 'review', own: false, recipient: 'verified' },
    { title: 'reports why the Home refuses to seal a guest Review', kind: 'review', own: false, recipient: 'verified', sealRefused: true },
    { title: 'starts a custodian Review with its own Discussion key', kind: 'review', own: true, recipient: 'verified' },
    { title: 'starts a Review on a signed Full installation through a Restricted grant', kind: 'review', own: false, recipient: 'verified-full' },
    { title: 'preflights the guest Run provider', kind: 'start', own: false, recipient: 'verified', provider: 'unshared' },
    { title: 'preflights the guest Review provider', kind: 'review', own: false, recipient: 'verified', provider: 'unshared' },
    { title: 'starts a guest Review with its chosen provider', kind: 'review', own: false, recipient: 'verified-full', provider: 'shared' },
    { title: 'refuses a different signer', kind: 'start', own: false, recipient: 'unrelated' },
    { title: 'starts a scoped Run on a plain owner’s Full installation', kind: 'start', own: false, recipient: 'plain-full' },
    { title: 'starts a scoped Review on a plain owner’s Full installation', kind: 'review', own: false, recipient: 'plain-full' },
    { title: 'starts a scoped Review on an encrypted owner’s unbound Full installation', kind: 'review', own: false, recipient: 'encrypted-unbound' },
    { title: 'starts a scoped Run on an encrypted owner’s unbound Full installation', kind: 'start', own: false, recipient: 'encrypted-unbound' },
] as const)('Restricted Run $title', async ({ kind, own, recipient, ...scenario }) => {
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
    const secret = getRandomBytes(32);
    const captured = await captureEncryptedActionHome(secret, 1);
    const actionId = kind === 'start' ? EXECUTION_RUN_START_ACTION_ID_V1
        : kind === 'send' ? EXECUTION_RUN_SEND_ACTION_ID_V1 : REVIEW_START_ACTION_ID_V1;
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    const sealing = { mode: 'e2ee' as const, randomBytes: getRandomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ ...sealing, kind: 'account_settings', payload: {} }) } } });
    answerPromptLibraryRows([]);
    homes.answer(serverId, MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
        content: sealMcpServerCatalogContentV1({ ...sealing, catalog: { v: 1, servers: [], bindings: [] } }) } });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
    homes.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });

    const homeId = binding.serverIdentityId;
    if (kind === 'review') {
        const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
        const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId, accountId: captured.accountId });
        const { signedXWingRecipient: _signedXWingRecipient, ...withoutRecipient } = currentness;
        homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: 'sealRefused' in scenario
            ? { ...withoutRecipient, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }
            : currentness });
        await answerChangedReviewer(secret, { reviewer: changedReviewer });
    }
    const profileId = 'restricted-run-selected-preset';
    const value = 'fixture-selected-launch-token';
    if (kind === 'start') {
        const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
        const profile = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [], secretBindings: {},
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Selected Preset',
                createdAt: 1, updatedAt: 1, extraEnvironmentVariables: [{ name: 'START_TOKEN', value, isSecret: true }],
            } },
        });
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: {
            row: { status: 'present', revision: 1, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                ...sealing, kind: 'account_profile_record', payload: profile,
            }) } },
            transferControl: { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...sealing,
                record: { v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [] },
            }) },
        } });
    }
    const machineId = 'machine-1';
    const installationId = 'restricted-run-installation';
    const installedEd = installationKeyPairFixture(getRandomBytes(32));
    const installation = installationRecipientAnswerFixture(installedEd, installationId);
    const custodian = { accountId: own ? captured.accountId : 'custodian', displayName: 'Machine custodian' };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
            ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }),
            // The Home names what this person may do there, also when the installation itself is Full.
            accessClass: 'restricted', installationId, installationMlDsa65PublicKey: encodeBase64(installedEd.publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: recipient === 'plain-full' ? 'plain' : 'e2ee', accessState: 'ready',
                sessionStart: 'scoped' },
        } : null).json(),
    }) });
    const custodianSecret = own ? secret : getRandomBytes(32);
    const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
        homeId, accountId: custodian.accountId, recoverySecret: custodianSecret,
        incumbentSigningSeed: custodianSecret, pqSigningSeed: deriveAccountSigningSeedV2(custodianSecret),
    });
    const recoverySecret = recipient === 'unrelated' ? getRandomBytes(32) : custodianSecret;
    const installationBinding = await signMachineInstallationBindingV1({
        recoverySecret, randomBytes: getRandomBytes,
        accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url'),
        payload: { v: 1, homeId, accountId: custodian.accountId, machineId, installationId,
            installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey },
    });
    if (!installationBinding) throw new Error('Expected the signed installation fixture');
    const root = { ...binding, actionId, requestId: 'restricted-run-action' };
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const actionPath = `/v1/actions/${actionId}`;
    homes.answer(serverId, mintPath, { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(JSON.stringify(envelope).includes(value)).toBe(false);
        return { body: { v: 1, token: 'home-restricted-run', installationRecipient: {
            ...installation, accessClass: recipient === 'verified' || recipient === 'unrelated' ? 'restricted' : 'full',
            ...(recipient !== 'plain-full' ? { custodianRecipient } : {}),
            ...(recipient === 'plain-full' || recipient === 'encrypted-unbound' ? {} : { installationBinding }),
        }, binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
            accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId, restrictedTarget: true,
            ...(kind === 'review' ? { restrictedReviewStartCodec: true } : {}),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
        } };
    } });
    const connectionId = 'guest-named-provider';
    const sharedProvider = 'provider' in scenario && scenario.provider === 'shared';
    const providerKeyId = '40100495-6bd5-446d-a226-2c2f577f5f32';
    const providerKeyRef = formatSharedSavedSecretRefV1(providerKeyId);
    const providerKey = 'synthetic-guest-provider-key';
    const modelSelection = 'provider' in scenario ? {
        agentTargetKey: kind === 'review' ? 'agent:happier.agent.opencode/opencode' : 'agent:happier.agent.codex/codex',
        providerConnectionId: ProviderConnectionIdSchema.parse(connectionId), modelId: 'selected-model',
    } : undefined;
    if (modelSelection) {
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                role: 'named', displayName: 'Guest connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
            machineGrants: sharedProvider ? [{ v: 1, connectionId, machineId,
                connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }] : [],
            secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: providerKeyRef } } },
        });
        homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
            content: sealProviderConnectionsContentV1({ ...sealing, catalog }),
        } });
    }
    if (sharedProvider) {
        const { sealSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
        const { deriveAccountMachineKeyFromRecoverySecret, createAccountScopedCryptoMaterialSnapshotV1 } =
            await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const dataKey = getRandomBytes(32);
        const name = 'Guest Provider key';
        const identity = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } });
        homes.answer(serverId, `/v1/account/saved-secrets/resources/materials?resourceId=${providerKeyId}`, {
            body: SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
                resourceId: providerKeyId, encryptionMode: 'e2ee',
                recipientEnvelope: {
                    recipientContentPublicKeyFingerprint: identity.contentPublicKeyFingerprint,
                    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                        purpose: 'saved-secret', suite: 'legacy', dataKey, randomBytes: getRandomBytes,
                        recipientPublicKey: nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey,
                    })),
                },
                storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: providerKeyId, mode: 'e2ee',
                    resourceDataKey: dataKey, randomBytes: getRandomBytes, content: { v: 1, name, kind: 'token', value: providerKey } }),
                entry: { ref: providerKeyRef, source: 'shared_resource', relationship: 'owner', ownerAccountId: captured.accountId,
                    name: null, kind: 'token', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            }] }),
        });
    }
    const reviewDraft = { target: { kind: 'detached' }, instructions: 'Review the working tree',
        reviewers: [{ kind: 'engine', engineId: 'opencode' }] };
    const { applyExecutionRunModelPickerSelection } = await import('@/components/sessions/runs/launcher/executionRunChildChoice');
    const input = kind === 'start'
        ? { machineId, launchProfileId: profileId, intent: 'agent', instructions: 'Check the working tree',
            ...(modelSelection ? { modelSelection } : {}),
            connectedServices: { v: 2, bindingsByServiceId: {} },
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' }
        : kind === 'send' ? { machineId, runId: 'existing-run', message: 'Continue', delivery: 'prompt', resume: true }
            : modelSelection ? applyExecutionRunModelPickerSelection(reviewDraft, modelSelection.agentTargetKey, modelSelection)
            : { ...reviewDraft,
                reviewers: [{ kind: 'engine', engineId: 'codex', connectedServices: null,
                    runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }],
            };
    const delivered = vi.fn();
    homes.answer(serverId, actionPath, { select: body => {
        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected an encrypted scoped Run invocation');
        const address = { authorization: executionAuthorization, includeInvocation: true as const, machineId, installationId,
            serverIdentityId: homeId, installationXWing: installationXWingFixture(installedEd.secretKey) };
        const opened = openManagedControllerActionCodecV1(address);
        if (!opened) throw new Error('Expected the key sealed to the Restricted machine installation');
        expect(openExternalActionRequesterAccountContextV1({ ...address, purpose: { kind: 'external_action' } })).toBeNull();
        expect(JSON.stringify(body).includes(value)).toBe(false);
        if (kind === 'start') {
            expect(opened.runSignIns?.startContent).toMatchObject({ kind: 'direct' });
            const environments = opened.runSignIns?.startEnvironments;
            expect(Array.isArray(environments) && environments[0]?.values.START_TOKEN === value).toBe(true);
            expect(environments).toMatchObject([{ selection: { profileId }, receipt: expect.any(String) }]);
        } else if (kind === 'review') {
            expect(opened.restrictedReviewBirth).toMatchObject({ reviewDataKey: expect.any(String), dataEncryptionKey: expect.any(String) });
            expect(opened.reviewRoles).toMatchObject({ changes: { overrides: { reviewer: changedReviewer } } });
            expect(opened.runSignIns).toMatchObject({ reviewChoicesReceipt: expect.any(String) });
            if (sharedProvider) {
                expect(JSON.stringify(body)).not.toContain(providerKey);
                expect(opened.runSignIns).toMatchObject({
                    accounts: [], defaultsByAgentTargetKey: {},
                    providers: [{ connectionId, content: { catalog: { connections: [{ id: connectionId }] } } }],
                    providerKeys: [{ ref: providerKeyRef, content: { value: providerKey } }],
                });
            }
        } else {
            expect(opened.runSignIns).toBeUndefined();
        }
        const encryptionBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
        const runInput = openExternalActionRequestV2({ envelope, binding: encryptionBinding, material: opened.material,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })?.input;
        delivered(runInput);
        return { body: prepareExternalActionResponseV2({ request: envelope, binding: encryptionBinding, executedMachineId: machineId,
            material: opened.material, randomBytes: getRandomBytes, execution: { ok: true, result: actionId === EXECUTION_RUN_START_ACTION_ID_V1
                ? { runId: 'existing-run', callId: 'call', sidechainId: 'sidechain' } : { runId: 'existing-run' } } }).response };
    } });

    const result = await executeOriginalAccountMachineAction({ account: captured, actionId, requestId: root.requestId,
        machineId, authority: 'present_user', input, foreignTargetOnly: true,
        ...(kind === 'send' ? { runResumeReceipt: 'unused-on-a-live-restricted-run' } : {}),
    });

    expect(homes.requestsFor(mintPath), JSON.stringify(result)).toHaveLength(1);
    if ('sealRefused' in scenario) {
        expect(result).toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable', effectAttempted: false });
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        return;
    }
    if (modelSelection && !sharedProvider) {
        expect(result).toMatchObject({ ok: false, errorCode: 'placement_cannot_use_provider',
            details: { connectionId }, effectAttempted: false });
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        return;
    }
    if (recipient === 'unrelated') {
        expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        return;
    }
    expect(delivered, JSON.stringify(result)).toHaveBeenCalledWith(input);
    expect(result).toMatchObject({ ok: true, result: { runId: 'existing-run' } });
});

it.each([
    { title: 'starts a Run', actionId: EXECUTION_RUN_START_ACTION_ID_V1 },
    { title: 'starts a Review', actionId: REVIEW_START_ACTION_ID_V1 },
    { title: 'holds at Team when the Project Source that identifies it is unreadable', actionId: EXECUTION_RUN_START_ACTION_ID_V1, companyLocked: false },
    { title: 'returns the Company lock when the Project Source is unreadable', actionId: EXECUTION_RUN_START_ACTION_ID_V1, companyLocked: true },
])('Restricted plain Run $title', async ({ actionId, companyLocked }) => {
    if (!account) throw new Error('Expected the plain Account');
    const machineId = 'machine-1';
    const installationId = 'plain-restricted-run';
    const custodian = { accountId: 'custodian', displayName: 'Machine custodian' };
    const mode = 'plain';
    const installedEd = installationKeyPairFixture();
    const recipient = { ...installationRecipientAnswerFixture(installedEd, installationId),
        accessClass: 'full' as const };
    const root = { ...binding, actionId, requestId: 'restricted-plain-action' };
    const sourceRef = { serverId: binding.serverIdentityId, sourceId: 'unreadable-project-source' };
    const checkQuietReport = companyLocked !== undefined;
    const input = actionId === REVIEW_START_ACTION_ID_V1
        ? { target: { kind: 'detached' }, instructions: 'Review the working tree' }
        : { machineId, intent: 'agent', instructions: 'Check the working tree',
            ...(checkQuietReport ? { projectContext: { sourceRef } } : {}) };
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'plain',
        v: checkQuietReport ? { coordinationHelperQuietReport: { afterMinutes: 5 } } : {},
    } } });
    if (checkQuietReport) {
        expect(account.accountId).not.toBe(custodian.accountId);
        homes.answer(serverId, `GET /v1/projects/sources/${sourceRef.sourceId}`, {
            status: 404, body: { ok: false, error: 'source_unavailable' },
        });
    }
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
            ...createPlainMachineRowFixture({ id, accountId: custodian.accountId }), installationId, accessClass: 'restricted',
            access: { custodian, role: 'use', resourceMode: mode, accessState: 'ready', sessionStart: 'scoped' },
        } : null).json(),
    }) });
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
        const { envelope, startsWithoutSignIn } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(startsWithoutSignIn).toBe(actionId === REVIEW_START_ACTION_ID_V1 ? true : undefined);
        expect(envelope).toMatchObject({ v: 1, input });
        return { body: { v: 1, token: 'home-authorized-plain-restricted-action', installationRecipient: recipient, binding: {
            ...root, machineId, installationId, admittedMachineRole: 'use', accountEncryptionMode: mode,
            custodianAccountId: custodian.accountId, restrictedTarget: true,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } } };
    } });
    const actionPath = `/v1/actions/${actionId}`;
    const outcome = actionId === EXECUTION_RUN_START_ACTION_ID_V1
        ? { runId: 'plain-run', callId: 'call', sidechainId: 'sidechain', resolvedSelection: { source: 'inherited' } }
        : { runId: 'plain-run' };
    const { resolveSessionBirthSettingsV1 } = await import('@happier-dev/protocol/teams/managedDefaults');
    homes.answer(serverId, actionPath, { select: body => {
        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!executionAuthorization) throw new Error('Expected the signed background start');
        const opened = openManagedControllerActionCodecV1({ authorization: executionAuthorization, includeInvocation: true,
            installationXWing: installationXWingFixture(installedEd.secretKey), machineId, installationId, serverIdentityId: root.serverIdentityId });
        expect(executionAuthorization.binding.restrictedTarget).toBe(true);
        expect(opened?.backgroundStartMode).toBe('plain');
        expect(envelope.v).toBe(1);
        if (checkQuietReport) {
            const managedDefaults = opened?.runSignIns?.managedDefaults;
            if (!managedDefaults) throw new Error('Expected the requester’s sealed settings');
            expect(managedDefaults.readFailures?.project).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
            expect(managedDefaults.readFailures).toMatchObject({
                project: { ok: false, errorCode: 'source_unavailable' },
                team: { ok: false, errorCode: 'source_unavailable' },
            });
            const { quietReport } = resolveSessionBirthSettingsV1({ ...managedDefaults,
                ...(companyLocked ? { policyDefaults: { locked: true, organization: 'Example Company',
                    values: { settings: { coordinationHelperQuietReport: { afterMinutes: 15 } } },
                } } : {}),
            });
            return { body: { v: 1, actionId, requestId: root.requestId,
                execution: { ok: true, result: { ...outcome, quietReport } },
            } };
        }
        const result = outcome.resolvedSelection
            ? { ...outcome, resolvedSelection: { ...outcome.resolvedSelection, newerPresentation: true } }
            : outcome;
        return { body: { v: 1, actionId, requestId: root.requestId, execution: { ok: true, result } } };
    } });
    const result = await executeOriginalAccountMachineAction({ account, actionId, requestId: root.requestId,
        machineId, authority: 'present_user', input, foreignTargetOnly: true,
    });
    if (checkQuietReport) {
        expect(result).toMatchObject({ ok: true, result: { runId: outcome.runId, quietReport: companyLocked
            ? { status: 'available', source: 'policy', value: { afterMinutes: 15 }, lock: { organization: 'Example Company' } }
            : { status: 'unavailable', failure: { ok: false, errorCode: 'source_unavailable' } },
        } });
        return;
    }
    expect(result).toEqual({ ok: true, result: outcome });
});

it('reports the Account-only step before sending a Workflow to a Full computer shared with Restricted access', async () => {
    const account = await captureEncryptedActionHome(getRandomBytes(32), 1);
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const runId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    const result = await executeOriginalAccountActionTransport({ account, accountMode: 'e2ee',
        binding: { ...binding, actionId, requestId: runId }, authority: 'present_user',
        input: { runId, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'action', id: 'list-sections', actionId: 'session.folders.list', input: {} }],
        } } },
        machineCustody: { accountMode: 'e2ee', installationId: 'install', custodian: { accountId: 'custodian' },
            accessClass: 'restricted', sessionStart: 'scoped' },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
        error: 'Workflow step "list-sections" needs your Account. Choose your own computer with Full access.',
        details: { blockId: 'list-sections', actionId: 'session.folders.list' } });
    expect(homes.requestsFor(bindExternalActionExecutionAuthorizationHttpPathV1(actionId))).toHaveLength(0);
});

it.each([false, true])('reads recovery history only when a detached Run list omits Runs (%s)', async retry => {
    const { EXECUTION_RUN_LIST_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
    const { deriveAccountContentRootV2, deriveScopedWorkProofKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { verifyScopedWorkProofsV1 } = await import('@happier-dev/protocol/crypto/accountKeyProofV1');
    const { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } = await import('@happier-dev/protocol/auth/accountRecoveryRotation');
    const { createRotatedRecoveryAccountFixture } = await import('@/dev/testkit/fixtures/rotatedRecoveryAccount');
    const { serverIdentityId: homeId, accountId } = binding;
    const previousSecret = new Uint8Array(32).fill(40);
    const currentSecret = new Uint8Array(32).fill(41);
    const currentRoot = deriveAccountContentRootV2(currentSecret);
    const recovery = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const captured = await captureEncryptedActionHome(previousSecret, 1, {
        contentRoot: currentRoot, recoveryLocator: recovery.locator,
        signingKeyFingerprint: recovery.currentness.signingKeyFingerprint,
        fingerprint: recovery.currentness.rotatedContentKeyFingerprint,
    });
    if (!captured) throw new Error('Expected the recovered Account');
    homes.answer(serverId, `POST ${ACCOUNT_RECOVERY_HISTORY_PATH_V1}`, { body: recovery.historyResponse });
    const machineId = 'machine-1';
    const installationId = 'run-custodian-installation';
    const custodian = { accountId: 'custodian' };
    const installedEd = installationKeyPairFixture(new Uint8Array(32).fill(42));
    const recipient = installationRecipientAnswerFixture(installedEd, installationId);
    const root = { ...binding, actionId, requestId: 'list-detached-runs' };
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: raw => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
        return { body: { v: 1, token: 'home-run-list', installationRecipient: { ...recipient, accessClass: 'full' },
            binding: { ...root, requestId: envelope.requestId, machineId, installationId, admittedMachineRole: 'use', accountEncryptionMode: 'e2ee',
                custodianAccountId: custodian.accountId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
        } };
    } });
    const actionPath = `/v1/actions/${actionId}`;
    const scope = { homeId, accountId, installationId };
    const roots = [currentRoot, deriveAccountContentRootV2(previousSecret)];
    const run = { runId: 'current-run', callId: 'call', sidechainId: 'sidechain', intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', status: 'succeeded',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', startedAtMs: 1 };
    const selected = retry ? [run, { ...run, runId: 'predecessor-run' }] : [run];
    homes.answer(serverId, actionPath, { select: raw => {
        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
        if (!executionAuthorization) throw new Error('Expected the signed Run list request');
        const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
        const opener = { authorization: executionAuthorization, includeInvocation: true as const,
            machineId, installationId, serverIdentityId: homeId, installationXWing: installationXWingFixture(installedEd.secretKey) };
        const managed = openManagedControllerActionCodecV1(opener);
        const material = managed?.material ?? openExternalActionInvocationTransportKeyV1(opener);
        const opened = managed
            ?? openExternalActionRequesterAccountContextV1({ ...opener, purpose: { kind: 'external_action' } });
        const proof = opened?.guestWorkProof;
        if (!material || !proof) throw new Error('Expected the sealed Run proofs');
        const expected = request.requestId === root.requestId ? [roots[0]!] : roots;
        expect(proof.proofs).toHaveLength(expected.length);
        for (const [index, keyRoot] of expected.entries()) {
            expect(verifyScopedWorkProofsV1({ request: proof.request, proofs: [proof.proofs[index]!],
                key: deriveScopedWorkProofKeyV1(keyRoot, scope) })).toBe(true);
        }
        const result = expected.length === 1 && retry ? { runs: [{ ...run, resumeHandle: { kind: 'future_resume' } }], runsOmittedForProof: 1 } : { runs: selected };
        return { body: prepareExternalActionResponseV2({ request, binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
            executedMachineId: machineId, material, randomBytes: getRandomBytes, execution: { ok: true, result } }).response };
    } });
    const outcome = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
        binding: root, input: { sessionId: null }, authority: 'present_user',
        machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installedEd.publicKey, 'base64url'), custodian },
    });
    expect(outcome).toMatchObject({ ok: true, result: { runs: selected } });
    expect(homes.requestsFor(actionPath)).toHaveLength(retry ? 2 : 1);
    expect(homes.requestsFor(ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(retry ? 1 : 0);
});

async function loadPackagedPlugins() {
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const { projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const availability = await import('@/sync/domains/plugins/availability/projection');
    const packaged = [
        { displayName: 'Codex', packageName: '@happier-dev/plugins-codex', ...await import('../../../../../packages/plugins/codex/src/manifest') },
        { displayName: 'Claude', packageName: '@happier-dev/plugins-claude', ...await import('../../../../../packages/plugins/claude/src/manifest') },
    ];
    packagedPlugins.cold = await Promise.all(packaged.map(async ({ displayName, packageName, PLUGIN_MANIFEST }) => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
        const declaration = { pluginId: manifest.id, pluginVersion: manifest.version, displayName, packageName,
            normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest),
            artifactGraphs: [], collectionContracts: [], declaredExecution: { daemonActions: false, contributionPoints: false } };
        return { ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration };
    }));
    onTestFinished(() => { packagedPlugins.cold = []; });
    await availability.ensureBundledPluginUiDeclarationsLoaded();
    return availability;
}

it.each(['custodian', 'unrelated Account', 'encrypted occurrence replay', 'explicit Team model', 'direct Team model', 'withdrawn direct Team model', 'picked API key', 'withdrawn picked account',
    'unusable picked account', 'picked account with a shared Saved Secret', 'deleted own Agent',
    'requester custom Agent', 'deleted requester custom Agent',
    'requester custom Agent full replay', 'requester custom Agent full replay with deleted Preset',
    'Team model full replay with present preset', 'Team model full replay with deleted preset',
    'Team model full replay with deleted preset with a secret',
    'job Preset on a saved Workflow', 'job Preset on a nested Workflow', 'job Preset on an armed schedule',
    'job Preset already used to launch', 'job Preset unavailable to its requester', 'job Preset unreadable by its requester'] as const)(
    'checks the custodian signature before sealing a pressed Workflow (%s)', async signer => {
    const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
    const secret = getRandomBytes(32);
    const captured = await captureEncryptedActionHome(secret, 1);
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const apiKey = 'picked-workflow-claude-key';
    const pickedAccount = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'chosen' };
    const withdrawn = signer === 'withdrawn picked account';
    const unusable = signer === 'unusable picked account';
    const deletedAgent = signer === 'deleted own Agent';
    const sharedSecret = signer === 'picked account with a shared Saved Secret';
    const picked = signer === 'picked API key' || withdrawn || unusable || sharedSecret;
    const savedRef = 'happier:shared-secret:v1:workflow-account-key';
    const services = { v: 2 as const, bindingsByServiceId: { 'happier.agent.claude/anthropic': {
        source: 'connected' as const, selection: 'profile' as const, profileId: pickedAccount.accountId,
    } } };
    if (picked) {
        const { replacePluginAccountAvailabilityProjection } = await loadPackagedPlugins();
        const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
        replacePluginAccountAvailabilityProjection({ scope: captured.accountLifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        homes.answer(serverId, 'GET /v4/connect/qualified/credential', withdrawn
            ? { status: 404, body: { error: 'connect_credential_not_found' } } : { body: {
            ref: pickedAccount, authenticationModeId: unusable ? 'removed-mode' : 'api-key', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
            metadata: { kind: 'token', displayName: 'Work account' },
            content: await createUiConnectedAccountContent(captured).seal('credential', 'e2ee', sharedSecret
                ? { v: 1, values: {}, secretRefs: { token: savedRef } } : { v: 1, values: { token: apiKey } }),
        } });
        if (sharedSecret) homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [{
            resourceId: 'workflow-account-key', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Workflow key', kind: 'token', value: apiKey } },
            entry: { ref: savedRef, source: 'shared_resource', relationship: 'recipient', ownerAccountId: 'secret-owner',
                name: 'Workflow key', kind: 'token', revision: 1, materialStatus: 'ready', accessSources: [{ kind: 'account' }],
                capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
        }] } });
    }
    const directModel = signer === 'direct Team model' || signer === 'withdrawn direct Team model';
    const model = signer === 'explicit Team model' || directModel ? { teamId: 'lender-team', resourceId: 'shared-model',
        expectedResourceRevision: 7, deliveryMode: directModel ? 'direct' as const : 'brokered' as const,
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'workflow-model' } : undefined;
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, payload: {} }) } } });
    answerPromptLibraryRows([]);
    const homeId = binding.serverIdentityId;
    const ownerCurrentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId, accountId: captured.accountId });
    homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: ownerCurrentness });
    const machineId = 'machine-1';
    const installationId = 'restricted-workflow-installation';
    const custodian = { accountId: 'custodian' };
    const installedEd = installationKeyPairFixture(getRandomBytes(32));
    const installation = installationRecipientAnswerFixture(installedEd, installationId);
    const custodianSecret = getRandomBytes(32);
    const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
        homeId, accountId: custodian.accountId, recoverySecret: custodianSecret,
        incumbentSigningSeed: custodianSecret, pqSigningSeed: deriveAccountSigningSeedV2(custodianSecret),
    });
    const recoverySecret = signer === 'unrelated Account' ? getRandomBytes(32) : custodianSecret;
    const installationBinding = await signMachineInstallationBindingV1({
        recoverySecret, randomBytes: getRandomBytes,
        accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url'),
        payload: { v: 1, homeId, accountId: custodian.accountId, machineId, installationId,
            installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey },
    });
    if (!installationBinding) throw new Error('Expected the signed installation fixture');
    const runId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
    const sourceArtifactId = '5b0c0f7e-8f43-4a53-9f5f-0b2a7a4b8c11';
    const replay = signer === 'encrypted occurrence replay'
        ? await answerPressedWorkflowReplay({ account: captured, machineId, secret, sourceArtifactId }) : undefined;
    const ownAgentReplay = signer.startsWith('requester custom Agent full replay')
        ? await answerPressedWorkflowReplay({ account: captured, machineId, secret, ownAgents: true,
            ...(signer.endsWith('deleted Preset') ? { deletedPresetInstallationId: installationId } : {}) }) : undefined;
    const deletedPresetWithSecret = signer === 'Team model full replay with deleted preset with a secret';
    const presentPreset = signer === 'Team model full replay with present preset';
    const teamReplay = presentPreset || signer === 'Team model full replay with deleted preset' || deletedPresetWithSecret ? await (async () => {
        const { createPressedTeamWorkflowReplayFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const fixture = await createPressedTeamWorkflowReplayFixture({ accountId: captured.accountId, machineId,
            serverIdentityId: homeId, installationId, presetSecret: deletedPresetWithSecret,
            contentRoot: deriveAccountContentRootV2(secret), randomBytes: getRandomBytes,
            contentKeyFingerprint: createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials).contentKeyFingerprint! });
        homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { body: fixture.body });
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: { transferControl: fixture.transferControl,
            row: presentPreset ? { status: 'present', revision: fixture.profileRow.revision, content: fixture.profileRow.content }
                : { status: 'deleted', revision: 2 },
        } });
        if (!presentPreset) {
            const { PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
            const { AUTHORING_MEMORY_ROUTE_V1 } = await import('@happier-dev/protocol/account/authoringMemory');
            homes.answer(serverId, `GET ${PROFILE_ROWS_ROUTE_V1}`, { body: { status: 'listed',
                rows: [{ id: fixture.preset.id, revision: 2, content: null }], nextCursor: null, complete: true,
                referenceGuardRevision: 'absent', transferControl: fixture.transferControl, diagnostics: [] } });
            homes.answer(serverId, `GET ${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`, { body: { status: 'absent' } });
            homes.answer(serverId, `GET ${PROFILE_REFERENCE_GUARD_ROUTE_V1}`, { body: { status: 'absent' } });
        }
        return fixture;
    })() : undefined;
    const root = { ...binding, actionId, requestId: runId };
    const lent = directModel && model
        ? await answerDirectlyLentModel(secret, runId, signer === 'withdrawn direct Team model', { teamId: model.teamId, resourceId: model.resourceId,
            expectedResourceRevision: model.expectedResourceRevision, modelId: model.modelId }) : undefined;
    const actionPath = `/v1/actions/${actionId}`;
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const randomBytes = vi.spyOn(await import('@/platform/cryptoRandom'), 'getRandomBytes');
    onTestFinished(() => { randomBytes.mockRestore(); });
    homes.answer(serverId, mintPath, { select: body => {
        const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(workflowRequesterConfirmation).toMatchObject({ runId,
            requesterDisclosure: { custodianAccountId: custodian.accountId, effectiveAccessClass: 'restricted' } });
        if (model) {
            const { expectedResourceRevision: _revision, ...reference } = model;
            expect(workflowRequesterConfirmation?.lentTeamModels).toEqual([{ kind: 'team_credential_provider_model', ...(directModel ? model : reference) }]);
        }
        if (teamReplay) expect(workflowRequesterConfirmation?.lentTeamModels).toEqual(teamReplay.models);
        // The mint envelope already used randomness. Observe the Run handover from here.
        randomBytes.mockClear();
        return { body: { v: 1, token: 'home-restricted-workflow', installationRecipient: {
            ...installation, accessClass: 'restricted', installationBinding, custodianRecipient,
        }, binding: { ...root, machineId, installationId, admittedMachineRole: 'use',
            accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId, restrictedTarget: true,
            restrictedWorkflowStart: true, workflowRequesterConfirmation,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
        } };
    } });
    homes.answer(serverId, actionPath, { body: {} });
    const discussionId = '7a7b8f43-55c8-4a7b-9f0c-6d2f7e1f4b10';
    const answersDiscussion = signer === 'custodian';
    const customAgent = signer.includes('requester custom Agent');
    const deletedCustomAgent = signer === 'deleted requester custom Agent';
    const ownAgents = customAgent ? await answerOwnAgents({
        randomBytes: getRandomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
    }, undefined, Boolean(ownAgentReplay)) : undefined;
    const presetId = 'guest-run-preset';
    const presetValue = 'fixture-preset-value';
    const startAction = (await import('@happier-dev/protocol/actions/actionIds')).SESSION_SPAWN_NEW_ACTION_ID_V1;
    const rule = { kind: 'action' as const, phase: 'before' as const, actionIds: [startAction], mode: 'wait' as const, onFailure: 'refuse' as const };
    const jobPresetCase = signer.startsWith('job Preset');
    const jobLaunches = signer === 'job Preset already used to launch';
    const jobUnreadable = signer === 'job Preset unreadable by its requester';
    const jobUnavailable = signer === 'job Preset unavailable to its requester' || jobUnreadable;
    const jobProfileId = jobLaunches ? presetId : 'job-settings-preset';
    const jobWorkflowId = '1c1c06f8-b9e0-4fb9-8931-492aa80853ac';
    const jobChildId = '1c1c06f8-b9e0-4fb9-8931-492aa80853ad';
    const jobRevision = { headerVersion: 1, bodyVersion: 1 };
    const jobSettings = { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'only_when_i_ask' } as const;
    const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
    const jobStepDefinition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
        { kind: 'step', id: 'fresh', document: { text: 'Start work' }, execution: { conversation: { kind: 'fresh' }, profileId: presetId } },
        { kind: 'step', id: 'continued', document: { text: 'Continue work' }, execution: { profileId: presetId,
            conversation: { kind: 'from_step', producer: { blockId: 'fresh', scope: { kind: 'current' } } } } },
    ] });
    const nestedJob = signer === 'job Preset on a nested Workflow';
    const jobDefinition = WorkflowDefinitionV1Schema.parse({ ...jobStepDefinition, defaults: { profileId: jobProfileId },
        ...(nestedJob ? { blocks: [{ kind: 'workflow', id: 'child', workflowRef: jobChildId, input: {}, execution: { profileId: null } }] } : {}) });
    if (jobPresetCase) {
        const { sealProfileRecordContentV1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
        const sealing = { mode: 'e2ee' as const, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
        const profile = (id: string, fields: Record<string, unknown>, secretBindings = {}) => ProfileRecordV1Schema.parse({
            v: 1, id, enabled: true, promptStack: [], secretBindings, definition: { kind: 'inline', profile: {
                v: SESSION_PRESET_BODY_VERSION, id, name: id, createdAt: 1, updatedAt: 2, ...fields,
            } },
        });
        const jobProfile = profile(jobProfileId, { name: 'Private job Preset', settings: { ...jobSettings, coordinationWorkAtOnce: { limit: 3 } },
            envVarRequirements: [{ name: 'PRIVATE_JOB_TOKEN', kind: 'secret', required: true }],
            extraEnvironmentVariables: [{ name: 'PRIVATE_JOB_REGION', value: 'private-region' }],
            connectedAccounts: [{ purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'model_upstream_api_key' },
                choice: { account: 'personal', target: { kind: 'account', account: { service: pickedAccount.service, accountId: 'private-account' } } } }],
        }, { PRIVATE_JOB_TOKEN: formatSharedSavedSecretRefV1('private-job-secret') });
        const stepProfile = profile(presetId, { preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
            settings: jobLaunches ? jobSettings : { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'when_it_helps' } });
        const transferControl = { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...sealing,
            record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [...new Set([jobProfileId, presetId])].map(id => ({ kind: 'account_row', id, revision: 1 })) } }) };
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { select: raw => {
            const id = raw && typeof raw === 'object' && 'id' in raw ? raw.id : null;
            if (jobUnavailable && id === jobProfileId) return jobUnreadable ? { body: {} } : { status: 403, body: {} };
            const row = [stepProfile, jobProfile].find(item => item.id === id);
            if (!row) throw new Error('Unexpected Preset read');
            return { body: { transferControl, row: { status: 'present', revision: 1, content: sealProfileRecordContentV1({ ...sealing, record: row }) } } };
        } });
        vi.spyOn(captured.workflowArtifacts, 'read').mockImplementation(async id => {
            const definition = id === jobWorkflowId ? jobDefinition : id === jobChildId ? jobStepDefinition : undefined;
            return definition ? { artifactId: id, revision: jobRevision, header: { kind: 'workflow-definition.v1' },
                body: JSON.stringify({ kind: 'workflow-definition.v1', definition }), access: 'owner', storageMode: 'e2ee' } : null;
        });
    }
    const checkJobPresets = async (
        material: Pick<import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1').WorkflowRunBirthV1, 'launchProfiles' | 'jobPresetWorkSettings'>,
        definition: typeof jobDefinition, child?: typeof jobStepDefinition,
    ) => {
        const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
        const { readWorkflowRunLaunchProfileV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
        expect(material.jobPresetWorkSettings).toEqual(jobLaunches || jobUnavailable ? undefined : jobSettings);
        if (!jobLaunches) expect(readWorkflowRunLaunchProfileV1(material, jobProfileId)).toBeNull();
        const sent = JSON.stringify(material);
        for (const privateChoice of ['Private job Preset', 'PRIVATE_JOB_TOKEN', 'PRIVATE_JOB_REGION', 'private-region', 'private-account', 'private-job-secret', 'coordinationWorkAtOnce']) {
            expect(sent).not.toContain(privateChoice);
        }
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition, admission: { kind: 'user' },
            context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
                authorization: { principal: { kind: 'host' } }, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } },
            effects: { resolveTargetAvailability: async () => true,
                readLaunchProfile: async id => readWorkflowRunLaunchProfileV1(material, id),
                jobPresetWorkSettings: material.jobPresetWorkSettings,
                readWorkflowDefinition: async () => child ? { sourceKey: jobChildId, definition: child } : null,
                readScheduledRoleManagedDefaults: async () => ({ projectDefaults: { settings: {
                    coordinationBigWork: 'start_right_away', coordinationSaveAsTasks: 'always',
                } } }),
            },
        });
        if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
        const workStartPreferencesV1 = jobUnavailable
            ? { v: 1, bigWork: 'start_right_away', bigWorkSource: 'project', saveAsTasks: 'always', saveAsTasksSource: 'project' }
            : { v: 1, bigWork: 'show_plan_first', bigWorkSource: 'preset', saveAsTasks: 'only_when_i_ask', saveAsTasksSource: 'preset' };
        expect(materialized.snapshot.materializedLeaves.filter(leaf => leaf.kind === 'step')).toMatchObject([
            { blockId: 'fresh', selection: { profileId: presetId, workStartPreferencesV1 } },
            { blockId: 'continued', selection: { conversation: { kind: 'from_step' }, workStartPreferencesV1 } },
        ]);
    };
    if (signer === 'job Preset on an armed schedule') {
        const { prepareKeptWorkflowPresets } = await import('@/sync/ops/actions/prepareKeptWorkflowPresets');
        const { openRetainedArmedWorkflowV1, sealKeptWorkflowStartV1 } =
            await import('@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const definition = { inlineDefinition: jobDefinition, executionTarget: { kind: 'session' as const }, workspace: { directory: '/repo' } };
        const workflowCopy = { children: {} };
        const holder = { homeId, accountId: captured.accountId, machineId, installationId, automationId: 'saved-schedule', triggerId: 'schedule' };
        const { launchProfiles, startEnvironments, jobPresetWorkSettings } = await prepareKeptWorkflowPresets(captured,
            { triggerId: holder.triggerId, definition, workflowCopy }, false, undefined, 'restricted');
        const { verified } = await makeSignedAccountResourceRecipient({ homeId, accountId: captured.accountId, recoverySecret: secret });
        const contentRoot = deriveAccountContentRootV2(secret);
        const sealedStart = await sealKeptWorkflowStartV1({
            start: { automationId: holder.automationId, triggerId: holder.triggerId, templateVersion: 1, content: definition, workflowCopy,
                launchProfiles, jobPresetWorkSettings, signIns: { accounts: [], defaultsByAgentTargetKey: {}, startEnvironments } },
            contentRoot, settings: settingsParse({}),
            computer: { ...holder, installationXWingPublicKey: installation.installationXWingPublicKey },
            runKeyCensus: { ownerAccountId: captured.accountId, ownerAccountCurrentness: { mode: 'e2ee', version: 1,
                contentKeyFingerprint: createAccountEncryptionCurrentnessFixtureForCredentials(captured.credentials).contentKeyFingerprint },
                ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(verified.publicKey), bindingFingerprint: verified.bindingFingerprint } },
            armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', randomBytes: getRandomBytes,
        });
        const kept = await openRetainedArmedWorkflowV1({ sealedStart, holder, installationXWingSeed: installationXWingSeedFixture(installedEd.publicKey) });
        if (!kept?.definition.inlineDefinition) throw new Error('Expected the armed Workflow');
        await checkJobPresets(kept, kept.definition.inlineDefinition);
        return;
    }
    const presetSource = answersDiscussion ? { kind: 'inline', definition: { version: 1, defaults: {}, blocks: [{
        kind: 'action', id: 'start', actionId: startAction, input: {
            executionTarget: { kind: 'literal', value: { serverId: homeId, machineId } },
            directory: { kind: 'literal', value: { kind: 'path', path: '/tmp' } },
            profileId: { kind: 'literal', value: presetId }, teamCredentialBindings: { kind: 'literal', value: [] },
        },
    }] } } : undefined;
    if (presetSource) {
        const { sealProfileRecordContentV1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
        const { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } = await import('@happier-dev/protocol/automations/automationActionTriggerV1');
        const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
        const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
        const resourceId = 'guest-preset-key';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const sealing = { mode: 'e2ee' as const, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
        const profile = ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true, promptStack: [], secretBindings: { RUN_TOKEN: ref },
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Guest Run preset', createdAt: 1, updatedAt: 2,
                envVarRequirements: [{ name: 'RUN_TOKEN', kind: 'secret', required: true }],
                extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'guest-run-value' }] } },
        });
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { body: {
            row: { status: 'present', revision: 4, content: sealProfileRecordContentV1({ ...sealing, record: profile }) },
            transferControl: { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...sealing,
                record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0,
                    inventory: [{ kind: 'account_row', id: presetId, revision: 4 }] } }) },
        } });
        homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [{
            resourceId, encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Fixture key', kind: 'apiKey', value: presetValue } },
            entry: { ref, source: 'shared_resource', relationship: 'owner', ownerAccountId: captured.accountId,
                name: 'Fixture key', kind: 'apiKey', revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] } });
        const triggerId = AutomationTriggerIdSchema.parse('before-session');
        const ownDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ ...sealing,
            binding: { v: 1, automationId: 'own-start-rule', triggerId, triggerRevision: 1, triggerKind: 'action' }, definition: rule });
        homes.answer(serverId, '/v3/automations/own-start-rule?hostedWorkflowSite=1', { body: {
            id: 'own-start-rule', name: 'Confirm the guest Session start', description: null, enabled: true,
            targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [], templateCiphertext: 'fixture',
            triggers: [{ id: triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
                kind: 'action', actionIds: rule.actionIds, phase: rule.phase, mode: rule.mode, onFailure: rule.onFailure,
                triggerDefinitionEnvelope: JSON.stringify(ownDefinitionEnvelope) }],
        } });
        homes.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: { v: 1, rows: [{
            automationId: 'own-start-rule', triggerId, triggerRevision: 1, workflowId: 'own-start-workflow',
            workflowRevision: 1, ownerAccountId: captured.accountId, actionIds: rule.actionIds, phase: rule.phase, mode: rule.mode, onFailure: rule.onFailure,
            ownDefinitionEnvelope,
        }] } });
    }

    const start = { runId, ...(presetSource || customAgent ? { executionTarget: { kind: 'session' as const } } : {}),
            ...(answersDiscussion ? { origin: { kind: 'discussion',
            discussion: { serverId: homeId, discussionId }, addressingMessageId: 'question' },
            inputs: { reviewRound: { reviewId: 'signed-review', roundOrdinal: 1 } } } : {}), source: presetSource ?? { kind: 'inline',
            ...(replay ? { sourceArtifactId, replay: {
                runId: replay.runId, intent: 'from_occurrence', fromOccurrencePath: { scope: [], blockId: 'check' },
                sourceAttemptId: 'check-attempt',
            } } : {}),
            ...(teamReplay ? { replay: { runId: teamReplay.runId } } : {}),
            ...(ownAgentReplay ? { replay: { runId: ownAgentReplay.runId,
                agentOverride: { sourceKey: '$root', blockId: 'replace', agentTarget: replayOwnAgentTarget('replay-agent') },
            } } : {}),
            definition: teamReplay?.definition ?? ownAgentReplay?.definition ?? replay?.definition ?? {
            version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'check',
                document: { text: 'Read the project', references: [], attachments: [] }, input: [], result: { kind: 'text' },
                ...(customAgent ? { execution: { conversation: { kind: 'fresh' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
                        definitionId: deletedCustomAgent ? 'gone' : 'mine' },
                } } : {}),
                ...(model ? { execution: { conversation: { kind: 'fresh' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    modelSelection: { v: 2, ref: { source: 'team_resource', ...model }, updatedAt: 1 },
                } } : picked ? { execution: { conversation: { kind: 'fresh' },
                    agentTarget: { kind: 'agent', identity: { pluginId: pickedAccount.service.pluginId, localId: 'claude' } },
                    connectedServices: services,
                } } : deletedAgent ? { execution: { conversation: { kind: 'fresh' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'deleted-agent' },
                } } : {}) }],
        } } };
    const dispatch = (input: unknown) => executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
        binding: root, authority: 'present_user', input,
        machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: installation.installationMlDsa65PublicKey, custodian,
            accessClass: 'restricted', sessionStart: 'scoped' },
    });
    let result: Awaited<ReturnType<typeof dispatch>>;
    if (deletedCustomAgent) {
        const definitionId = 'ead993c2-d4ee-4ee9-8938-d4619c526ee0';
        const revision = { headerVersion: 2, bodyVersion: 3 };
        if (start.source.kind !== 'inline') throw new Error('Expected the authored Workflow fixture');
        const savedArtifact = {
            artifactId: definitionId, revision, header: { kind: 'workflow-definition.v1' },
            body: JSON.stringify({ kind: 'workflow-definition.v1', definition: start.source.definition }),
            access: 'owner' as const, storageMode: 'e2ee' as const,
        };
        vi.spyOn(captured.workflowArtifacts, 'read').mockImplementation(async id => id === definitionId ? savedArtifact : null);
        const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            workflowAction: async ({ input }) => await dispatch(input) as Awaited<ReturnType<WorkflowActionExecute>>,
        }), captured.accountId);
        result = await executor.executeConfirmed(actionId, {
            ...start, source: { kind: 'saved', definitionId, revision },
        }, { surface: 'ui' });
    } else {
        result = await dispatch(jobPresetCase ? { ...start, executionTarget: { kind: 'session' },
            source: { kind: 'saved', definitionId: jobWorkflowId, revision: jobRevision } } : start);
    }

    if (signer === 'withdrawn direct Team model') {
        expect(result).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed' });
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        return;
    }
    expect(homes.requestsFor(mintPath), JSON.stringify(result)).toHaveLength(1);
    const { workflowRequesterConfirmation: named } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(homes.requestsFor(mintPath)[0]?.input);
    expect(named?.discussionId).toBe(answersDiscussion ? discussionId : undefined);
    expect(named?.sourceRunId).toBe(teamReplay?.runId ?? ownAgentReplay?.runId ?? replay?.runId);
    if (deletedPresetWithSecret) {
        expect(result).toMatchObject({ ok: false, errorCode: 'profile_launch_unavailable', effectAttempted: false,
            details: { profileId: 'team-preset' } });
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        return;
    }
    if (deletedCustomAgent) {
        expect(result).toMatchObject({ ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE', effectAttempted: false,
            details: { definitionId: 'gone' } });
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
        if (result.ok) throw new Error('Expected Own Agent refusal');
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
        const { preloadTranslations } = await import('@/text');
        await preloadTranslations('en');
        const presented = resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: result.error, rawCode: result.errorCode, rawDetails: result.details, actionFailure: result,
        }), 'start');
        expect(presented.message).toBe(t('workflows.recovery.ownAgentUnavailable', { agent: 'gone' }));
        return;
    }
    expect(named?.reviewId).toBe(answersDiscussion ? 'signed-review' : undefined);
    const delivered = homes.requestsFor(actionPath);
    if (deletedAgent) {
        expect(result).toMatchObject({ ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE', effectAttempted: false });
        expect(delivered).toHaveLength(0);
        return;
    }
    if (signer === 'unrelated Account') {
        expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        expect(randomBytes).not.toHaveBeenCalled();
        expect(homes.requestsFor(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1)).toHaveLength(0);
        expect(delivered).toHaveLength(0);
        return;
    }
    expect(delivered, JSON.stringify(result)).toHaveLength(1);
    expect(randomBytes).toHaveBeenCalled();
    const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(delivered[0]?.input);
    if (!executionAuthorization) throw new Error('Expected the delivered Workflow authorization');
    const opened = await openManagedControllerActionCodecV1({ authorization: executionAuthorization, includeInvocation: true,
        installationXWing: installationXWingFixture(installedEd.secretKey), machineId, installationId, serverIdentityId: homeId });
    expect(opened?.restrictedWorkflowBirth?.birth).toMatchObject({
        runDataKey: expect.any(String), dataEncryptionKey: expect.any(String), questionKey: expect.any(String),
    });
    if (lent) {
        expect(opened?.restrictedWorkflowBirth?.birth.signIns?.teamModels).toEqual([{ selection: lent.model, payload: lent.payload }]);
        expect(JSON.stringify(homes.requests.map(({ input }) => input))).not.toContain('fixture-lent-model-key');
        return;
    }
    if (jobPresetCase) {
        const restricted = opened?.restrictedWorkflowBirth;
        if (!restricted) throw new Error('Expected a Restricted Workflow birth');
        const { WorkflowDefinitionArtifactBodyV1ReadSchema } = await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
        const readDefinition = (id: string) => {
            const saved = restricted.sources?.find(item => item.artifactId === id);
            if (!saved) throw new Error('Expected the sealed saved Workflow');
            return WorkflowDefinitionArtifactBodyV1ReadSchema.parse(JSON.parse(saved.body)).definition;
        };
        await checkJobPresets(restricted.birth, readDefinition(jobWorkflowId), nestedJob ? readDefinition(jobChildId) : undefined);
        return;
    }
    if (picked) {
        const { selectWorkflowStepSignInGrantsV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
        const signIns = opened?.restrictedWorkflowBirth?.birth.signIns;
        expect(signIns?.accounts.map(({ account }) => account)).toEqual([pickedAccount]);
        const grant = selectWorkflowStepSignInGrantsV1(signIns, services);
        if (sharedSecret) {
            expect(JSON.stringify(homes.requests.map(({ input }) => input)).includes(apiKey)).toBe(false);
            expect(JSON.stringify(opened).includes(apiKey)).toBe(false);
        }
        if (withdrawn || unusable || sharedSecret) {
            expect(grant).toEqual({ ok: false, code: 'connected_service_credential_reconnect_required',
                label: withdrawn ? pickedAccount.accountId : 'Work account' });
        } else {
            expect(grant).toMatchObject({ ok: true, selected: [{ credential: { ...pickedAccount, kind: 'connectedService' } }] });
            if (!grant.ok) throw new Error('Expected the picked account grant');
            expect(await grant.selected[0]?.open()).toMatchObject({ payload: { values: { token: apiKey } } });
        }
        const sent = JSON.stringify([...delivered, ...homes.requestsFor(mintPath)].map(({ input }) => input));
        expect(sent).not.toContain(apiKey);
        for (const value of [captured.credentials.token, ...[secret, deriveAccountContentRootV2(secret)]
            .flatMap(key => [encodeBase64(key), encodeBase64(key, 'base64url')])]) {
            expect(sent).not.toContain(value);
            expect(JSON.stringify(opened)).not.toContain(value);
        }
    }
    if (customAgent) {
        expect(opened?.restrictedWorkflowBirth?.birth.signIns?.ownAgents).toEqual(
            ownAgentReplay ? [ownAgents?.[0], ownAgents?.[2]] : [ownAgents?.[0]],
        );
        expect(JSON.stringify(executionAuthorization)).not.toContain('mine-key');
    }
    if (presentPreset) {
        const { readWorkflowRunLaunchProfileV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
        expect(readWorkflowRunLaunchProfileV1(opened?.restrictedWorkflowBirth?.birth, 'team-preset')).toMatchObject({
            id: 'team-preset', extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'team-preset-value' }],
        });
    }
    if (presetSource) {
        const { readWorkflowRunLaunchProfileV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
        const { openWorkflowStartEnvironmentsV1, selectRunStartEnvironmentV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
        const birth = opened?.restrictedWorkflowBirth?.birth;
        expect(readWorkflowRunLaunchProfileV1(birth, presetId)).toMatchObject({
            id: presetId, extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'guest-run-value' }],
        });
        const sealedContent = birth?.signIns?.startEnvironments;
        if (typeof sealedContent !== 'string') throw new Error('Expected installation-sealed Workflow values');
        const environments = await openWorkflowStartEnvironmentsV1({ sealedContent,
            recipientXWingSeed: installationXWingSeedFixture(installedEd.publicKey),
            scope: { homeId, accountId: captured.accountId, runId, installationId },
        });
        expect(selectRunStartEnvironmentV1(environments ?? undefined, { profileId: presetId })).toMatchObject({ values: { RUN_TOKEN: presetValue } });
        expect(birth?.sessionStartRules).toEqual([{ automationId: 'own-start-rule', triggerId: 'before-session', triggerRevision: 1,
            trigger: rule, name: 'Confirm the guest Session start' }]);
        expect(JSON.stringify(executionAuthorization)).not.toContain(presetValue);
    }
    if (replay) {
        if (!replay.runDataKey) throw new Error('Expected the encrypted replay fixture');
        expect(opened?.restrictedWorkflowBirth).toMatchObject({
            replaySourceKey: { runId: replay.runId, runDataKey: encodeBase64(replay.runDataKey) },
            birth: { signIns: { providers: [{ connectionId: replay.providerConnectionId }] } },
        });
    }
});

it('checks the starter owns the Workflow computer returned by managed acquisition before sealing', async () => {
    const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
    const secret = getRandomBytes(32);
    const captured = await captureEncryptedActionHome(secret, 1);
    const { accountId } = captured;
    const homeId = binding.serverIdentityId;
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const runId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
    const root = { ...binding, actionId, requestId: runId };
    const installedEd = installationKeyPairFixture(getRandomBytes(32));
    const installationId = 'workflow-computer-installation';
    const installation = installationRecipientAnswerFixture(installedEd, installationId);
    const signingSeed = deriveAccountSigningSeedV2(secret);
    const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
        homeId, accountId, recoverySecret: secret, incumbentSigningSeed: secret, pqSigningSeed: signingSeed,
    });
    const machineId = 'machine-1';
    const installationBinding = await signMachineInstallationBindingV1({
        recoverySecret: secret, randomBytes: getRandomBytes,
        accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
        payload: { v: 1, homeId, accountId, machineId, installationId,
            installationMlDsa65Pk: installation.installationMlDsa65PublicKey, installationXWingPk: installation.installationXWingPublicKey },
    });
    if (!installationBinding) throw new Error('Expected the signed installation fixture');
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, payload: {} }) } } });
    answerPromptLibraryRows([]);
    homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId, accountId }),
    });
    let machineOwner = 'another-account';
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? {
            ...createPlainMachineRowFixture({ id, accountId: machineOwner }),
            accessClass: 'restricted', installationId, installationMlDsa65PublicKey: encodeBase64(installedEd.publicKey, 'base64url'),
            access: { custodian: { accountId: machineOwner, displayName: machineOwner }, role: machineOwner === accountId ? 'manage' : 'use',
                resourceMode: 'e2ee', accessState: 'ready', sessionStart: 'scoped' },
        } : null).json(),
    }) });
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const actionPath = `/v1/actions/${actionId}`;
    homes.answer(serverId, mintPath, { select: body => {
        if (machineOwner !== accountId) return { status: 403, body: { error: 'permission_denied' } };
        const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, token: 'home-restricted-workflow', installationRecipient: {
            ...installation, accessClass: 'restricted', installationBinding, custodianRecipient,
        }, binding: { ...root, machineId, installationId, admittedMachineRole: 'manage',
            accountEncryptionMode: 'e2ee', custodianAccountId: accountId, restrictedTarget: true,
            restrictedWorkflowStart: true, workflowRequesterConfirmation,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
        } };
    } });
    homes.answer(serverId, actionPath, { body: {} });
    const press = () => executeOriginalAccountMachineAction({
        account: captured, machineId, actionId, requestId: runId, authority: 'present_user',
        acquiredWorkflowComputer: true,
        input: { runId, source: { kind: 'inline', definition: {
            version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'check',
                document: { text: 'Read the project', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
        } } },
    });
    const refused = await press();
    expect(homes.requestsFor(mintPath), JSON.stringify(refused)).toHaveLength(0);
    expect(homes.requestsFor(actionPath)).toHaveLength(0);
    expect(refused).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });

    machineOwner = accountId;
    const admitted = await press();
    const [sent] = homes.requestsFor(actionPath);
    expect(sent, JSON.stringify(admitted)).toBeDefined();
    const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(sent?.input);
    if (!executionAuthorization) throw new Error('Expected the delivered Workflow authorization');
    const opened = await openManagedControllerActionCodecV1({ authorization: executionAuthorization, includeInvocation: true,
        installationXWing: installationXWingFixture(installedEd.secretKey), machineId, installationId, serverIdentityId: homeId });
    expect(opened?.restrictedWorkflowBirth?.birth).toMatchObject({ runDataKey: expect.any(String) });
});

it.each([true, false])('keeps closed cause but binds encrypted diagnostic adoption to the issued request (%s)', async correlated => {
    const captured = await captureEncryptedActionHome(new Uint8Array(32).fill(13));
    const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
    homes.answer(serverId, path, { status: 409, body: { error: 'invalid_request', code: 'target_unavailable', diagnostic,
        ...(correlated ? { requestId: binding.requestId } : {}) } });
    const result = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding, input: {} });
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    if (correlated) expect(result).toMatchObject({ details: diagnostic });
    else expect(result).not.toHaveProperty('details');
});

it.each(['apply', 'rollout'] as const)('seals a Full encrypted guest’s confirmed Setup Run (%s)', async kind => {
    const { bindPresentUserActionConfirmationV1 } = await import('@happier-dev/protocol/actions/executor/approvalReview');
    const { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1 } =
        await import('@happier-dev/protocol/machines/managed/actionIdsV1');
    const { deriveMachineSetupCombinedRunIdV1 } = await import('@happier-dev/protocol/workflows/workflowInvocationIdentityV1');
    const { createMachineSetupEffectPlan } = await import('@happier-dev/cli-common/machineSetup');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const secret = new Uint8Array(32).fill(71);
    const captured = await captureEncryptedActionHome(secret, 1);
    const actionId = kind === 'apply' ? MACHINE_SETUP_APPLY_ACTION_ID_V1 : MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1;
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, payload: {} }) } } });
    const machineId = 'machine-1';
    const installationId = 'guest-setup-installation';
    const custodian = { accountId: 'custodian' };
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
    const requestId = 'guest-confirmed-setup';
    const homeId = binding.serverIdentityId;
    const target = { homeId, machineId };
    const root = { ...binding, actionId, requestId, target: { kind: 'machine' as const, machineId } };
    const input = getActionSpec(actionId).inputSchema.parse(kind === 'apply' ? { ...target,
        targets: [{ ...target, desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct', setup: { items: [] } }] }],
    } : { ...target, batches: [[{ ...target, scope: 'security',
        plan: createMachineSetupEffectPlan({ basis: { kind: 'updates', machineId, scope: 'security' }, steps: [], nativeFacts: [] }),
    }]], failurePolicy: 'fail_stop' });
    const invocation = projectExternalActionRequesterInvocationV1({ actionId, account: captured, target: root.target, context: bindPresentUserActionConfirmationV1(actionId, input, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverIdentityId: homeId,
        runtimeAccountId: captured.accountId, actionRequestId: requestId, externalActionTarget: root.target,
    }) });
    if (!invocation?.presentUserConfirmation) throw new Error('Expected the App to confirm the Setup request');
    const received = vi.fn();
    const mint = vi.fn();
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
        const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        mint(workflowRequesterConfirmation?.runId);
        if (!workflowRequesterConfirmation) return { status: 409,
            body: { error: 'invalid_request', code: 'pq_account_foreign_machine' } };
        return { body: { v: 1, token: 'home-setup-proof', binding: { ...root, machineId, installationId,
            admittedMachineRole: 'manage', accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
            fullRequesterStart: true, workflowRequesterConfirmation,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.deploymentPreparationAdmission
                ? { deploymentPreparationAdmission: envelope.deploymentPreparationAdmission } : {}),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
        installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full' } } };
    } });
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
        received(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).executionAuthorization);
        return { body: {} };
    } });

    const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
        binding: root, input, authority: 'present_user', invocation,
        machineCustody: { accountMode: 'e2ee', accessClass: 'full', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
    });

    expect(mint).toHaveBeenCalledWith(deriveMachineSetupCombinedRunIdV1({ actionId, homeId, accountId: captured.accountId, requestId }));
    expect(received, dispatched.ok ? undefined : dispatched.errorCode).toHaveBeenCalledOnce();
    const opened = openExternalActionRequesterAccountContextV1({ authorization: received.mock.calls[0]![0],
        machineId, installationId, serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey),
        purpose: { kind: 'external_action' }, includeInvocation: true });
    expect(Boolean(opened?.workflowRunBirth)).toBe(true);
});

it('sends only the selected checkout when an encrypted guest opens repository Designs', async () => {
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const secret = new Uint8Array(32).fill(91);
    const captured = await captureEncryptedActionHome(secret);
    if (!captured) throw new Error('Expected the encrypted requester Account');
    const actionId = 'action.invoke';
    const machineId = 'machine-1';
    const action = { pluginId: DESIGN_BUILD_SAVE_ACTION_REF_V1.pluginId, localId: DESIGN_REPO_LIST_LOCAL_IDS_V1.fromProject };
    const root = { ...binding, actionId, requestId: 'guest-project-designs', target: { kind: 'machine' as const, machineId } };
    const installationId = 'custodian-installation';
    const custodian = { accountId: 'custodian' };
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
    const crypto = { material: { type: 'legacy' as const, secret }, writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, randomBytes: getRandomBytes };
    const selected = { id: 'guest-checkout', serverId: root.serverIdentityId, machineId, rootPath: '/guest-project', createdAtMs: 1 };
    const other = { ...selected, id: 'other-checkout', rootPath: '/other-project' };
    const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee', ...crypto });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
        rows: [selected, other].map(value => {
            const key = { kind: 'workspace-ref' as const, serverId: root.serverIdentityId, id: value.id };
            return { key, revision: 1, content: cipher.seal({ key, value }) };
        }),
    } });
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ ...crypto, kind: 'account_settings',
            payload: { actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [] } } } },
        }),
    } } });
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, token: 'home-design-proof', binding: { ...root, machineId, installationId, admittedMachineRole: 'manage',
            accountEncryptionMode: 'e2ee', custodianAccountId: custodian.accountId,
            contributedActionId: formatQualifiedPluginActionId(action),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
        installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'full' } } };
    } });
    const received = vi.fn();
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
        received(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).executionAuthorization);
        return { body: {} };
    } });

    const dispatched = await executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding: root,
        input: { action, input: { workspaceId: selected.id, machineId } },
        authority: 'present_user',
        machineCustody: { accountMode: 'e2ee', accessClass: 'full', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
    });

    expect(received, dispatched.ok ? undefined : dispatched.errorCode).toHaveBeenCalledOnce();
    const opened = openExternalActionRequesterAccountContextV1({ authorization: received.mock.calls[0]![0],
        machineId, installationId, serverIdentityId: root.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey),
        purpose: { kind: 'external_action' }, includeInvocation: true });
    expect(opened?.invocation?.requesterPolicy?.projectRows).toEqual({ workspaceRefs: [selected] });
});

it.each([
    ['the Home is unreachable', { ok: false, errorCode: 'server_unreachable', effectAttempted: false }],
    ['the Home answers without a readable key', { ok: false, errorCode: 'content_unavailable' }],
] as const)("tells an encrypted guest why captured Queries can't be read when %s", async (cause, refusal) => {
    const captured = await captureEncryptedActionHome(new Uint8Array(32).fill(92));
    if (!captured) throw new Error('Expected the encrypted requester Account');
    const currentnessPath = '/v1/account/encryption/currentness';
    const actionId = 'action.invoke';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
    await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    const currentnessReads = vi.fn();
    homes.answer(serverId, currentnessPath, { body: {} });
    setRuntimeFetch((input, init) => {
        if (String(input) === `${captured.endpointUrl}${currentnessPath}`) {
            currentnessReads();
            if (cause === 'the Home is unreachable') return Promise.reject(new TypeError('Failed to fetch'));
        }
        return homes.request(input, init);
    });

    await expect(executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
        binding: { ...binding, actionId, requestId: 'guest-queries', target: { kind: 'machine', machineId: 'machine-1' } },
        input: { action: parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1)!, input: {
            source: { kind: 'worktree', serverId: binding.serverIdentityId, machineId: 'machine-1', projectId: 'project', workspaceId: 'checkout' } } },
        authority: 'present_user',
        machineCustody: { accountMode: 'e2ee', accessClass: 'full', installationId: 'custodian-installation',
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian: { accountId: 'custodian' } },
    })).resolves.toMatchObject(refusal);
    expect(currentnessReads).toHaveBeenCalled();
    expect(homes.requestsFor(bindExternalActionExecutionAuthorizationHttpPathV1(actionId))).toHaveLength(0);
});

describe("a Sync link of an encrypted person on another person's computer", () => {
    const secret = new Uint8Array(32).fill(71);
    const contentPolicy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const policy = { ...contentPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(contentPolicy) };
    const ref = (id: string) => ({ id, serverId: binding.serverIdentityId, machineId: 'machine-1', rootPath: `/${id}`, createdAtMs: 1 });

    async function mount(actionId: 'workspace.sync.relationship.create' | 'workspace.sync.relationship.terminate', links: readonly string[]) {
        const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const captured = await captureEncryptedActionHome(secret);
        const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret }, randomBytes: getRandomBytes });
        const relationships = links.map(relationshipId => WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId, controllerMachineId: 'machine-1',
            alphaWorkspaceRefId: 'source', betaWorkspaceRefId: relationshipId === 'private-link' ? 'private' : 'target',
            mode: 'keep_both_in_sync', contentPolicy: policy, enabled: true, createdAtMs: 1, updatedAtMs: 1 }));
        const rows = new Map<string, ProjectAccountRowV1>();
        const put = (row: ProjectAccountRowV1) => rows.set(buildProjectAccountRowPhysicalKeyV1(row.key), row);
        for (const id of ['source', 'target', 'private']) {
            const key = { kind: 'workspace-ref' as const, serverId: binding.serverIdentityId, id };
            put({ key, revision: 0, content: cipher.seal({ key, value: ref(id) }) });
        }
        const graphKey = { kind: 'relationship-graph' as const };
        put({ key: graphKey, revision: 0, content: cipher.seal({ key: graphKey, value: { relationships } }) });
        homes.answer(serverId, '/v1/account/project-rows/list', { select: () => ({ body: { status: 'listed', coverage: 'complete', rows: [...rows.values()] } }) });
        homes.answer(serverId, '/v1/account/project-rows/mutate', { select: body => {
            const updated = ProjectAccountRowMutationRequestV1Schema.parse(body).mutations.map(item => ({ key: item.key,
                revision: (rows.get(buildProjectAccountRowPhysicalKeyV1(item.key))?.revision ?? -1) + 1, content: item.content }));
            updated.forEach(put);
            return { body: { status: 'updated', rows: updated, cursor: 1 } };
        } });
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret },
                payload: { actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [] } } } },
            }) } } });
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const root = { ...binding, actionId, requestId: 'sync-press' };
        const installationId = 'custodian-installation';
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-sync-proof', binding: { ...root, machineId: 'machine-1', installationId, admittedMachineRole: 'use',
                accountEncryptionMode: 'e2ee', custodianAccountId: 'custodian',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: installationRecipientAnswerFixture(installation, installationId) } };
        } });
        const opening = { machineId: 'machine-1', installationId, serverIdentityId: root.serverIdentityId,
            installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true as const };
        const readLinks = () => {
            const graph = rows.get(buildProjectAccountRowPhysicalKeyV1(graphKey))!;
            const opened = cipher.open(graphKey, graph.content!);
            return 'relationships' in opened.value ? opened.value.relationships.map(value => value.relationshipId) : [];
        };
        return { opening, readLinks, root, answer: (select: Parameters<typeof homes.answer>[2]) => homes.answer(serverId, `/v1/actions/${actionId}`, select),
            execute: (input: unknown) => executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee', binding: root, input,
                authority: 'present_user', invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
                machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian: { accountId: 'custodian' } } }) };
    }

    it('sends the two folders of a new link without a key and takes the link back when the computer refuses it', async () => {
        const app = await mount('workspace.sync.relationship.create', ['private-link']);
        const seen: unknown[] = [];
        app.answer({ select: body => {
            const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const box = openExternalActionRequesterAccountContextV1({ ...app.opening, authorization: executionAuthorization!, purpose: { kind: 'external_action' } });
            seen.push({ folders: box?.workspaceSyncRows?.workspaceRefs.map(value => value.id), link: box?.workspaceSyncRows?.relationship,
                hasEncryptionKey: box != null && 'encryption' in box.credentials, accountLinks: app.readLinks().length });
            const refusal = projectExternalActionHttpError('credential_scope_denied');
            return { status: refusal.statusCode, body: refusal.payload };
        } });
        expect(await app.execute({ v: 1, sourceWorkspaceRefId: 'source', targetMachineId: 'machine-1', targetPath: '/target',
            mode: 'keep_both_in_sync', contentPolicy: policy, destinationIntent: 'use_existing' })).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        expect(seen).toEqual([{ folders: ['source', 'target'], link: undefined, hasEncryptionKey: false, accountLinks: 2 }]);
        expect(app.readLinks()).toEqual(['private-link']);
    });

    it('sends the named link with Stop and removes only that link once the computer stopped it', async () => {
        const app = await mount('workspace.sync.relationship.terminate', ['named-link', 'private-link']);
        const seen: unknown[] = [];
        app.answer({ select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the encrypted Stop');
            const box = openManagedControllerActionCodecV1({ ...app.opening, authorization: executionAuthorization });
            if (!box) throw new Error('Expected the installation packet');
            seen.push(box.workspaceSyncRows);
            return { body: prepareExternalActionResponseV2({ request: envelope, binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
                executedMachineId: 'machine-1', material: box.material, randomBytes: getRandomBytes,
                execution: { ok: true, result: { v: 1, relationshipId: 'named-link', terminated: true } } }).response };
        } });
        expect(await app.execute({ relationshipId: 'named-link', controllerMachineId: 'machine-1' })).toMatchObject({ ok: true });
        expect(seen).toEqual([expect.objectContaining({ workspaceRefs: [ref('source'), ref('target')],
            relationship: expect.objectContaining({ relationshipId: 'named-link' }) })]);
        expect(app.readLinks()).toEqual(['private-link']);
    });
});

it.each([
    ['plain', 'matching'],
    ['plain', 'different installation'],
    ['e2ee', 'matching'],
    ['e2ee', 'different installation'],
    ['plain', 'a different Restricted installation'],
    ['e2ee', 'a different Restricted installation'],
    ['e2ee', 'an unsigned Restricted computer'],
] as const)('checks the Home recipient for a Restricted Project Copy as a %s guest with %s keys', async (mode, recipient) => {
    const secret = new Uint8Array(32).fill(54);
    const captured = mode === 'e2ee' ? await captureEncryptedActionHome(secret) : account!;
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
    if (mode === 'e2ee') {
        const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', payload: {},
                writePolicy, material: { type: 'legacy', secret }, randomBytes: getRandomBytes }),
        } } });
    }
    const homeId = binding.serverIdentityId;
    const sourceMachineId = 'guest-source';
    const targetMachineId = 'borrowed-receiver';
    const targetInstallationId = 'borrowed-receiver-installation';
    const targetKeys = installationKeyPairFixture(new Uint8Array(32).fill(57));
    const custodian = { accountId: 'target-owner', displayName: 'Target owner' };
    const source = mode === 'e2ee'
        ? await createOwnMachineRowFixture({ homeId, accountId: captured.accountId, contentRoot: deriveAccountContentRootV2(secret),
            machineId: sourceMachineId, fill: 56 })
        : { ...createPlainMachineRowFixture({ id: sourceMachineId, accountId: captured.accountId }),
            installationId: 'installation-guest-source',
            ...machineRowKeysFixture(installationKeyPairFixture(new Uint8Array(32).fill(56)), 'installation-guest-source') };
    const target = { ...createPlainMachineRowFixture({ id: targetMachineId, accountId: custodian.accountId }),
        installationId: targetInstallationId, installationMlDsa65PublicKey: encodeBase64(targetKeys.publicKey, 'base64url'), accessClass: 'restricted',
        access: { custodian, role: 'use', resourceMode: mode, accessState: 'ready', sessionStart: 'scoped' } };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => id === source.id
            ? { ...source, access: { ...source.access, resourceMode: mode } }
            : id === target.id ? target : null).json(),
    }) });

    const refs = [
        { id: 'guest-workspace', machineId: sourceMachineId, rootPath: '/guest-project' },
        { id: 'borrowed-workspace', machineId: targetMachineId, rootPath: '/borrowed-project' },
        { id: 'private-workspace', machineId: sourceMachineId, rootPath: '/other-project' },
    ].map(ref => ({ ...ref, serverId: homeId, createdAtMs: 1 }));
    const cipher = createProjectAccountRowCipherV1({
        mode, writePolicy,
        ...(mode === 'e2ee' ? { material: { type: 'legacy' as const, secret } } : {}), randomBytes: getRandomBytes,
    });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
        rows: refs.map(ref => {
            const key = { kind: 'workspace-ref' as const, serverId: homeId, id: ref.id };
            return { key, revision: 0, content: cipher.seal({ key, value: ref }) };
        }) } });

    const actionId = 'projects.open';
    const requestId = 'restricted-project-copy';
    const actionPath = `/v1/actions/${actionId}`;
    const contentPolicy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const input = buildWorkspaceSyncMaterializationOpenInputV1({ serverId: homeId, targetMachineId,
        source: { serverId: homeId, workspaceId: refs[0]!.id, machineId: sourceMachineId, rootPath: refs[0]!.rootPath },
        targetPath: refs[1]!.rootPath, workspaceAction: { kind: 'copy_once',
            contentPolicy: { ...contentPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(contentPolicy) } } });
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        const workspaceSync = envelope.v === 1 ? projectWorkspaceSyncAdmissionInputV1(actionId, envelope.input) : envelope.workspaceSyncAdmission;
        expect(workspaceSync).toMatchObject({ sourceMachineId, sourceWorkspaceRefId: refs[0]!.id });
        const authorized = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'home-restricted-project-copy',
            binding: { ...binding, actionId, requestId, target: envelope.target,
                machineId: targetMachineId, installationId: targetInstallationId, custodianAccountId: custodian.accountId,
                admittedMachineRole: 'use', restrictedTarget: true, accountEncryptionMode: mode,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(requestId), sourceWorkspaceRefId: refs[0]!.id,
                    source: { actorAccountId: captured.accountId, custodianAccountId: captured.accountId,
                        machineId: sourceMachineId, installationId: source.installationId, role: 'manage', encryptionMode: mode } } },
            installationRecipient: { ...installationRecipientAnswerFixture(targetKeys, targetInstallationId), accessClass: recipient.includes('Restricted') ? 'restricted' : 'full' },
        });
        return { body: !recipient.includes('different') ? authorized : {
            ...authorized,
            installationRecipient: { ...authorized.installationRecipient, installationId: 'different-installation' },
        } };
    } });
    const copied = { kind: 'opened' as const, setup: 'notRequired' as const, directory: refs[1]!.rootPath,
        workspace: { serverId: homeId, machineId: targetMachineId, workspaceId: refs[1]!.id, rootPath: refs[1]!.rootPath } };
    homes.answer(serverId, actionPath, { select: body => {
        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!executionAuthorization) throw new Error('Expected the Home-admitted Project copy');
        const address = { authorization: executionAuthorization, machineId: targetMachineId, installationId: targetInstallationId,
            serverIdentityId: homeId, installationXWing: installationXWingFixture(targetKeys.secretKey) };
        const packet = openRestrictedProjectCopyReceiverV1(address);
        expect(packet?.rows.workspaceRefs.map(ref => ref.id).sort()).toEqual([refs[1]!.id, refs[0]!.id]);
        expect(packet?.source.installationId).toBe(source.installationId);
        expect(openExternalActionRequesterAccountContextV1({ ...address, purpose: { kind: 'external_action' } })).toBeNull();

        const execution = { ok: true as const, result: copied };
        if (envelope.v === 1) return { body: { v: 1, actionId, requestId, execution } };
        const material = openExternalActionInvocationTransportKeyV1(address);
        if (!material) throw new Error('Expected the invocation key sealed to the borrowed receiver');
        return { body: prepareExternalActionResponseV2({ request: envelope,
            binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
            executedMachineId: targetMachineId, material, randomBytes: getRandomBytes, execution }).response };
    } });

    const answer = await executeOriginalAccountMachineAction({ account: captured, actionId, requestId,
        machineId: targetMachineId, authority: 'present_user', input });
    if (!recipient.includes('different')) {
        expect(answer).toMatchObject({ ok: true, result: copied });
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
    } else {
        expect(answer).toMatchObject(recipient === 'different installation'
            ? { ok: false, errorCode: 'target_unavailable', failureCause: { errorCode: 'machine_key_changed' } }
            : { ok: false, errorCode: 'admission_unavailable' });
        if (recipient === 'a different Restricted installation') expect(answer).not.toHaveProperty('failureCause');
        expect(homes.requestsFor(actionPath)).toHaveLength(0);
    }
    expect(homes.requestsFor(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1)).toHaveLength(0);
});


it.each(['capable', 'encrypted', 'encrypted, another receiving key', '0.2 source', 'Full computer', 'Full computer on 0.2',
    'Workflow plain Full', 'Workflow encrypted Full', 'Workflow plain Restricted', 'Workflow plain without Copy once',
    'Workflow plain foreign source', 'Workflow plain local folder', 'Workflow plain Agent', 'Workflow plain connected assistant',
    'Workflow plain child', 'Workflow plain token', 'Workflow plain Embed', 'Workflow plain without receiver'] as const)(
    'carries the source packet only for an eligible Copy once start (%s)', async compatibility => {
        if (!account) throw new Error('Expected captured Account');
        const { openSessionStartCopySourceV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const homeId = binding.serverIdentityId;
        const workflow = compatibility.startsWith('Workflow');
        const mode = compatibility.toLowerCase().includes('encrypted') ? 'e2ee' as const : 'plain' as const;
        const secret = new Uint8Array(32).fill(54);
        const captured = mode === 'e2ee' ? await captureEncryptedActionHome(secret) : account;
        if (mode === 'e2ee') {
            const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
            homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', payload: {}, randomBytes: getRandomBytes,
                    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), material: { type: 'legacy', secret } }) } } });
        }
        const full = compatibility.startsWith('Full') || workflow && compatibility !== 'Workflow plain Restricted';
        const accessClass = full ? 'full' as const : 'restricted' as const;
        const seals = workflow ? compatibility.endsWith(' Full') :
            mode === 'e2ee' || compatibility === 'capable' || compatibility === 'Full computer';
        const requestId = workflow ? 'a84b8ac4-f4e2-4805-a26b-5dc65f08f5c1' : 'restricted-session-copy';
        const source = { machineId: 'guest-copy-source', installationId: 'copy-source-installation' };
        const target = { machineId: 'guest-copy-target', installationId: 'copy-target-installation' };
        const sourceKeys = installationKeyPairFixture(new Uint8Array(32).fill(71));
        const ownRow = mode === 'e2ee' ? await createOwnMachineRowFixture({ homeId, accountId: captured.accountId,
            contentRoot: deriveAccountContentRootV2(secret), machineId: source.machineId, fill: 71 })
            : { ...createPlainMachineRowFixture({ id: source.machineId, accountId: captured.accountId }),
                installationId: source.installationId, ...machineRowKeysFixture(sourceKeys, source.installationId) };
        source.installationId = ownRow.installationId;
        const sourceXWing = mode === 'plain' ? installationXWingFixture(sourceKeys.secretKey)
            : { recipient: await createXWingDraft11Recipient(new Uint8Array(32).fill(71)), kem: await loadXWingDraft11() };
        const targetKeys = installationKeyPairFixture(new Uint8Array(32).fill(72));
        const ownReceiver = workflow && mode === 'e2ee' ? await createOwnMachineRowFixture({
            homeId, accountId: captured.accountId, contentRoot: deriveAccountContentRootV2(secret), machineId: target.machineId, fill: 72,
        }) : undefined;
        if (ownReceiver) target.installationId = ownReceiver.installationId;
        const recipient = ownReceiver ? {
            installationId: ownReceiver.installationId, installationMlDsa65PublicKey: ownReceiver.installationMlDsa65PublicKey,
            installationXWingPublicKey: ownReceiver.installationXWingPublicKey,
            installationKeySelfBindingV1: ownReceiver.installationKeySelfBindingV1,
        } : installationRecipientAnswerFixture(targetKeys, target.installationId);
        const custodian = { accountId: ownReceiver ? captured.accountId : 'copy-target-owner', displayName: 'Copy target custodian' };
        // A shared encrypted Session start uses its custodian's signed installation.
        const signed = mode === 'plain' || ownReceiver ? {} : await (async () => {
            const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
            const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
            const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
            const recoverySecret = new Uint8Array(32).fill(73);
            const pqSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
            const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
                homeId, accountId: custodian.accountId, recoverySecret, incumbentSigningSeed: recoverySecret, pqSigningSeed,
            });
            const installationBinding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(pqSigningSeed), 'base64url'),
                payload: { v: 1, homeId, accountId: custodian.accountId, ...target,
                    installationMlDsa65Pk: recipient.installationMlDsa65PublicKey, installationXWingPk: recipient.installationXWingPublicKey } });
            if (!installationBinding) throw new Error('Expected the signed installation');
            return { installationBinding, custodianRecipient };
        })();
        if (mode === 'e2ee') {
            // The key this person already knows from the shared computer's own encrypted record.
            const known = compatibility === 'encrypted' || workflow ? targetKeys : installationKeyPairFixture(new Uint8Array(32).fill(74));
            const priorStorage = storage.getState();
            onTestFinished(() => storage.setState(priorStorage, true));
            storage.setState({ profileScope: captured.accountLifetime.scope });
            storage.getState().applyMachines([createMachineFixture({ id: target.machineId, installationId: target.installationId, storageMode: 'e2ee',
                metadata: createMachineMetadataFixture(machineMetadataKeysFixture(known.publicKey)) })]);
        }
        const features = createRootLayoutFeaturesResponse({ features: { machines: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: homeId } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const sourceRow = { ...ownRow, access: { ...ownRow.access, resourceMode: mode },
            ...(compatibility === '0.2 source' ? {} : { operationProtocolCapabilities: {} }) };
        const targetRow = { ...createPlainMachineRowFixture({ id: target.machineId, accountId: custodian.accountId }),
            ...recipient, accessClass, ...(compatibility === 'Full computer' || workflow ? { operationProtocolCapabilities: {} } : {}),
            access: { custodian, role: ownReceiver ? 'manage' : 'use', resourceMode: mode, accessState: 'ready',
                ...(full ? {} : { sessionStart: 'scoped' }) } };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === source.machineId
                ? compatibility === 'Workflow plain foreign source' ? { ...sourceRow, access: targetRow.access } : sourceRow
                : id === target.machineId ? targetRow : null).json(),
        }) });
        const actionId = workflow ? WORKFLOW_RUN_START_ACTION_ID_V1 : 'session.spawn_new';
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const { envelope, restrictedSpawnBeforeActionSelection } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(envelope.v).toBe(mode === 'e2ee' ? 2 : 1);
            // The Workflow's existing signed Project metadata contains its authored placement.
            if (!workflow) expect(JSON.stringify(envelope).includes('/guest/source')).toBe(mode === 'plain');
            const projected = envelope.workspaceSyncAdmission;
            if (seals) expect(projected).toMatchObject({ sourceMachineId: source.machineId });
            else expect(projected).toBeUndefined();
            return { body: { v: 1, token: 'home-session-copy',
                binding: { ...binding, ...target, actionId, requestId, target: envelope.target,
                    custodianAccountId: custodian.accountId, admittedMachineRole: ownReceiver ? 'manage' : 'use', accountEncryptionMode: mode,
                    ...(full ? {} : { restrictedTarget: true as const }), requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(!workflow && mode === 'e2ee' ? { restrictedSessionSpawnCodec: true as const, restrictedSpawnBeforeActionSelection } : {}),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                    ...(projected ? { workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(requestId),
                        sourceWorkspaceRefId: projected.sourceWorkspaceRefId, source: { ...source, actorAccountId: captured.accountId,
                            custodianAccountId: captured.accountId, role: 'manage', encryptionMode: mode } } } : {}) },
                installationRecipient: { ...recipient, ...signed, accessClass } } };
        } });
        homes.answer(serverId, actionPath, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const seal = executionAuthorization?.sessionProjectFilesSource;
            if (seals) {
                if (!executionAuthorization || !seal) throw new Error('Expected a sealed Session copy');
                const opened = openSessionStartCopySourceV1({ ...source, serverIdentityId: homeId,
                    authorization: executionAuthorization, seal, originalEnvelope: envelope,
                    installationXWing: sourceXWing,
                    receivingInstallation: { ...target,
                        installationMlDsa65PublicKey: recipient.installationMlDsa65PublicKey,
                        installationXWingPublicKey: recipient.installationXWingPublicKey } });
                expect(opened).toMatchObject({ accountId: captured.accountId, requestId,
                    scope: { creationKey: requestId, source: { machineId: source.machineId, rootPath: '/guest/source' },
                        target: { serverId: homeId, machineId: target.machineId } } });
                expect(JSON.stringify(opened?.scope)).not.toContain('/owner/folder');
            } else expect(seal).toBeUndefined();
            const execution = { ok: false as const, errorCode: 'test_dispatch_observed', error: 'test_dispatch_observed' };
            if (envelope.v === 1) return { body: { v: 1, actionId, requestId, execution } };
            if (workflow) return { status: 409, body: { code: 'target_unavailable', requestId } };
            const material = executionAuthorization && openManagedControllerActionCodecV1({ ...target, authorization: executionAuthorization,
                serverIdentityId: homeId, installationXWing: installationXWingFixture(targetKeys.secretKey) });
            if (!material) throw new Error('Expected the invocation key sealed to the receiving computer');
            return { body: prepareExternalActionResponseV2({ request: envelope, executedMachineId: target.machineId, material, randomBytes: getRandomBytes,
                binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding), execution }).response };
        } });
        const destination = { serverId, machineId: target.machineId };
        const sessionInput = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
            creationKey: requestId, executionTarget: destination, directory: { kind: 'managed' },
            permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            sessionPlacement: { kind: 'machine', target: destination, projectFiles: { kind: 'copy_once' },
                projectFilesSource: { target: { serverId, machineId: source.machineId }, directory: '/guest/source' } },
        }));
        const authority = compatibility === 'Workflow plain Agent' ? 'account_automation' as const : 'present_user' as const;
        const projectSource = { target: { serverId, machineId: compatibility === 'Workflow plain local folder' ? target.machineId : source.machineId },
            directory: '/guest/source' };
        const machineTarget = workflow && compatibility !== 'Workflow plain without receiver' ? { kind: 'machine' as const, machineId: target.machineId,
            project: { machineId: target.machineId, directory: '/owner/folder', sessionPlacement: {
                kind: 'machine' as const, target: destination,
                projectFiles: { kind: compatibility === 'Workflow plain without Copy once' ? 'none' as const : 'copy_once' as const },
                projectFilesSource: projectSource } } } : undefined;
        const input = workflow ? { runId: requestId, source: { kind: 'inline', definition: {
            version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'list', actionId: 'session.list', input: {} }],
        } } } : sessionInput;
        const surface = compatibility === 'Workflow plain connected assistant' ? 'mcp' as const : 'ui' as const;
        const apiCredential = compatibility === 'Workflow plain token' || compatibility === 'Workflow plain Embed';
        const actingAccount = apiCredential ? { ...captured, credentialAuthorityKind: 'api_token' as const } : captured;
        const answer = await executeOriginalAccountMachineAction({ account: actingAccount, actionId,
            requestId: workflow ? 'app-transport-attempt' : requestId, input, machineId: target.machineId,
            ...(machineTarget ? { machineTarget } : {}), authority,
            invocation: { caller: { kind: 'host' }, surface, authority },
            ...(compatibility === 'Workflow plain child' ? { requesterContext: { actionCaller: { kind: 'workflowRun', runId: 'parent',
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
                surface: 'ui', authority } } : {}) });
        if (workflow) {
            const relays = homes.requestsFor(actionPath);
            if (seals) expect(relays, JSON.stringify(answer)).toHaveLength(1);
            for (const relay of relays) {
                const authorization = ExternalActionExecutionAuthorizationRequestV1Schema.parse(relay.input).executionAuthorization;
                expect(authorization?.sessionProjectFilesSource !== undefined).toBe(seals);
                if (seals) expect(authorization?.binding.requestId).toBe(requestId);
            }
            return;
        }
        if (compatibility === 'encrypted, another receiving key') {
            expect(answer).toMatchObject({ ok: false, errorCode: 'installation_key_mismatch', effectAttempted: false });
            expect(homes.requestsFor(actionPath)).toHaveLength(0);
            return;
        }
        expect(answer).toMatchObject({ ok: false, errorCode: 'test_dispatch_observed' });
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
        // A start on a Full computer brings its usual sign-in, with or without a copy.
        expect(homes.requestsFor(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1)).toHaveLength(full ? 1 : 0);
    });

it.each([
    'proved', 'another installation key', 'another Run', 'missing receipt',
    'scheduled on own encrypted computer', 'scheduled with a substituted own key', 'own plain', 'guest plain',
] as const)('settles a private Run Browser fill at its admitted installation (%s)', async kind => {
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { sealRunStartChoicesReceiptV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
        const { computeMachineInstallationKeyFingerprintsV1 } = await import('@happier-dev/protocol/machines/identity/installationKeySchemas');
        const actionId = APPROVAL_REQUEST_DECIDE_ACTION_ID_V1;
        const secret = new Uint8Array(32).fill(91);
        const ownEncrypted = kind === 'scheduled on own encrypted computer' || kind === 'scheduled with a substituted own key';
        const own = ownEncrypted || kind === 'own plain';
        const accountMode = kind === 'own plain' || kind === 'guest plain' ? 'plain' : 'e2ee';
        const captured = accountMode === 'e2ee' ? await captureEncryptedActionHome(secret, 1) : account!;
        const contentRoot = deriveAccountContentRootV2(secret);
        await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
        if (accountMode === 'e2ee') {
            homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: getRandomBytes,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                    material: { type: 'contentRoot', contentRoot }, payload: {} }) } } });
        }
        const machineId = 'machine-1';
        const installationId = 'browser-installation';
        const custodianAccountId = own ? captured.accountId : 'other-computer-owner';
        const admittedKey = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const otherKey = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const pinnedRecipient = installationRecipientAnswerFixture(admittedKey, installationId);
        const offeredRecipient = kind === 'another installation key' || kind === 'scheduled with a substituted own key'
            ? installationRecipientAnswerFixture(otherKey, installationId) : pinnedRecipient;
        if (ownEncrypted) {
            const { sealMachineInstallationKeySelfBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
            const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: custodianAccountId }),
                ...pinnedRecipient, accessClass: 'full' as const,
                access: { custodian: { accountId: custodianAccountId, displayName: 'Owner' }, role: 'manage' as const,
                    resourceMode: 'e2ee' as const, accessState: 'ready' as const },
                installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot, randomBytes: getRandomBytes,
                    target: { homeId: binding.serverIdentityId, accountId: custodianAccountId, machineId, installationId,
                        installationMlDsa65PublicKey: decodeBase64(pinnedRecipient.installationMlDsa65PublicKey, 'base64url'),
                        installationXWingPublicKey: decodeBase64(pinnedRecipient.installationXWingPublicKey, 'base64url') } }) };
            homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
                body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? row : null).json(),
            }) });
        }
        const root = { ...binding, accountId: captured.accountId, actionId, requestId: 'private-fill-press',
            target: { kind: 'machine' as const, machineId } };
        const runId = ownEncrypted ? 'scheduled-run' : 'admitted-run';
        const receipt = sealRunStartChoicesReceiptV1(contentRoot, { serverIdentityId: root.serverIdentityId, accountId: root.accountId, installationId,
            runId: kind === 'another Run' ? 'different-run' : runId }, [], getRandomBytes, { custodianAccountId,
            pin: { machineId, ...computeMachineInstallationKeyFingerprintsV1({
                installationMlDsa65PublicKey: decodeBase64(pinnedRecipient.installationMlDsa65PublicKey, 'base64url'),
                installationXWingPublicKey: decodeBase64(pinnedRecipient.installationXWingPublicKey, 'base64url'),
            }) } });
        const request = { serverId: root.serverIdentityId, machineId, purpose: '#password',
            browserSessionId: 'browser', viewId: 'page', tabId: 'tab', frameId: 'frame', documentId: 'document',
            navigationGeneration: 1, origin: 'https://example.test', field: { locator: '#password', fieldId: 'field', focusId: 'focus' },
            executionOrigin: { kind: 'run' as const, runId, invocationRecordId: 'fill-invocation' },
            savedSecretReference: { ref: 'guest-secret' },
            ...(!own && accountMode === 'e2ee' && kind !== 'missing receipt' ? { startRecipientProof: { installationId, receipt } } : {}) };
        const privateValue = 'requester-only-fixture';
        const readValue = vi.fn(async () => privateValue);
        const artifactId = 'private-fill-question';
        const input = { artifactId, decision: 'approve', serverIdentityId: root.serverIdentityId };
        const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        homes.answer(serverId, mintPath, { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-browser-proof',
                binding: { ...root, machineId, installationId,
                    admittedMachineRole: own ? 'manage' : 'use', accountEncryptionMode: accountMode, custodianAccountId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(envelope.idempotencyKey ? { idempotencyKey: envelope.idempotencyKey } : {}),
                    ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                    ...(envelope.v === 2 && envelope.approvalDecisionAdmission ? { approvalDecisionAdmission: envelope.approvalDecisionAdmission } : {}) },
                installationRecipient: { ...offeredRecipient, accessClass: 'full' } }) };
        } });
        homes.answer(serverId, 'POST /v1/account/sign-ins/other-computer', { body: { token:
            createAccountTokenForTests(captured.accountId, { currentAccount: true, signInId: 'private-fill-sign-in' }) } });
        const received = vi.fn();
        const decisionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, decisionPath, { select: body => {
            expect(JSON.stringify(body)).not.toContain(privateValue);
            const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const opened = openExternalActionRequesterAccountContextV1({ authorization: executionAuthorization!,
                machineId, installationId, serverIdentityId: root.serverIdentityId,
                installationXWing: installationXWingFixture(admittedKey.secretKey), purpose: { kind: 'external_action' },
                includeInvocation: true });
            expect(opened?.secretAnswer).toEqual({ kind: 'browser_fill', artifactId, requestId: 'fill-invocation', request, value: privateValue });
            if (!own || accountMode === 'plain') expect(opened?.credentials).not.toHaveProperty('encryption');
            received();
            const execution = { ok: true as const, result: { status: 'filled', code: 'filled' } };
            const envelope = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope;
            if (envelope.v === 1) return { body: { v: 1, actionId, requestId: root.requestId, execution } };
            const material = openExternalActionInvocationTransportKeyV1({ authorization: executionAuthorization!,
                machineId, installationId, serverIdentityId: root.serverIdentityId,
                installationXWing: installationXWingFixture(admittedKey.secretKey) });
            if (!material && !own) throw new Error('Expected the invocation key sealed to the guest installation');
            return { body: prepareExternalActionResponseV2({ request: envelope, binding: root,
                executedMachineId: machineId, material: material ?? { type: 'contentRoot', contentRoot },
                randomBytes: getRandomBytes, execution }).response };
        } });
        const result = await executeOriginalAccountActionTransport({ account: captured, accountMode, binding: root, input,
            authority: 'present_user', invocation: { caller: { kind: 'host' }, authority: 'present_user', surface: 'ui' },
            machineCustody: { accountMode, accessClass: 'full', installationId, custodian: { accountId: custodianAccountId },
                installationMlDsa65PublicKey: offeredRecipient.installationMlDsa65PublicKey },
            browserFillAnswer: { request, artifactId, requestId: 'fill-invocation', readValue } });
        expect(homes.requestsFor(mintPath), JSON.stringify(result)).toHaveLength(1);
        if (kind === 'proved' || kind === 'scheduled on own encrypted computer' || accountMode === 'plain') {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'filled', code: 'filled' } });
            expect(readValue).toHaveBeenCalledExactlyOnceWith(custodianAccountId);
            expect(received).toHaveBeenCalledOnce();
        } else {
            expect(result).toMatchObject({ ok: false, errorCode: kind === 'missing receipt' ? 'run_start_recipient_unavailable' : 'installation_key_mismatch' });
            expect(readValue).not.toHaveBeenCalled();
            expect(homes.requestsFor(decisionPath)).toHaveLength(0);
        }
    });
