import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE, SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SESSION_MESSAGE_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { storedSessionMessageAttentionImpact } from '@happier-dev/session-core/messages';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '@happier-dev/protocol';
import { createHash, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import Fastify from 'fastify';
import { AGENT_MODELS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import { PluginError } from '@happier-dev/plugin-sdk';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    ACCOUNT_PLAN_GET_ACTION_ID, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1,
    SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1, type ActionId,
} from '@happier-dev/protocol/actions/actionIds';
import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    WORKFLOW_RUN_STORAGE_HTTP_PATH,
} from '@happier-dev/protocol';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  type ExternalActionRequestEnvelopeV1,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  encodeExternalActionResolvedTargetV1,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions';
import { SessionActionRpcOriginV1Schema, SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { bindHomeDomainActionHttpRequestV1, type HomeDomainActionIdV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { SESSION_CAPABILITIES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/sessionCapabilitiesActionIdsV1';
import { EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1 } from '@happier-dev/protocol/ephemeralRunner/runnerMcpMaterial';
import {
    SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedHostedCredentialListOutputV1Schema, SharedSavedSecretPromoteOutputV1Schema,
} from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { prepareSavedSecretResourceUpdateContentV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { SessionSpawnNewHomeActionSuccessV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildEmbedParentGrantV1, EmbedConfigV1Schema, projectEmbedCredentialV1 } from '@happier-dev/protocol/embed';
import { MachineGuardPolicyV1Schema } from '@happier-dev/protocol/machines/guard/guardPolicyV1';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOME_BILLING_QUEUE_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/home/governance';
import { MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/identity/githubApps';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageNativeImportCoverageResultSchema } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { EventEmitter } from 'node:events';
import { Server, type Socket } from 'socket.io';

import type { Fastify as AppFastify } from '@/app/api/types';
import { migrateSavedSecretResourcesForAccountModeInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { deleteQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredential, readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';
import { registerHomeBillingRoutes } from '@/app/api/routes/home/homeBillingRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { ensureOtherComputerSignInInTx } from '@/app/auth/accountSignIns';
import { deriveWorkflowSessionInputLocalIdV2, buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerHomeSessionInputPictureRoutes } from '@/app/api/routes/session/registerHomeSessionInputPictureRoutes';
import { startSocket } from '@/app/api/socket';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { createAuthenticatedFakeSocket, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { publicShareRoutes } from '@/app/api/routes/share/publicShareRoutes';
import { registerSessionArchiveRoutes } from '@/app/api/routes/session/registerSessionArchiveRoutes';
import { registerSessionTurnMutationRoute } from '@/app/api/routes/session/registerSessionTurnMutationRoute';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { storePlainAccountSettingsDbValue } from '@/app/encryption/accountSettingsStorage';
import { eventRouter } from '@/app/events/eventRouter';
import { EventRouter } from '@/app/events/connectionEventRouter';
import { registerGitHubAppCloneSourcesRoute } from '@/app/integrations/github/githubManagedAppRoutes';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { registerHomePlanEditorRoutes } from '@/app/plans/registerHomePlanEditorRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readAdmittedHomeCloudOwnerMetadata } from '@/app/session/cloud/homeCloudOwnerMetadata';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { createHomeCloudSessionBirth } from '@/app/session/cloud/createHomeCloudSessionBirth';
import { SESSION_INPUT_REPLY_CHANGED_EVENT, registerSessionInputReplyChangedHandler, type SessionInputReplyChange } from '@/app/session/messages/sessionInputReplyWake';
import { hashSessionOrganizationKey } from '@/app/session/organization/hashKeys';
import { createAcpToolIdentity } from '@happier-dev/agent-session-host/acpToolIdentity';
import { createHomeCloudPublication } from '@/app/session/cloud/homeCloudPublication';
import { createHomeCloudPublisherHost } from '@/app/session/cloud/createHomeCloudPublisherHost';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { queryUsageAnalytics } from '@/app/usage/usageQueryService';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observeSqliteRequests, pauseSqliteRequest, selectsField } from '@/testkit/observeSqliteRequests';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createSavedSecretWriteRecipient, SAVED_SECRET_FIXTURE_DATA_KEY } from '@/testkit/savedSecretWriteRecipient';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { registerAccountApiTokenManagementRoutes } from '../auth/registerAccountApiTokenManagementRoutes';
import { registerSessionListingRoutes } from '../session/registerSessionListingRoutes';
import { registerSessionPatchRoute } from '../session/registerSessionPatchRoute';
import { plainPrivateLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { connect } from '../../../../../../../packages/sdk/src/index.js';
import { projectRecoveredTranscriptTurnIds, projectTranscriptTurnEnds } from '../../../../../../ui/sources/components/sessions/transcript/markers/transcriptMarkers';
import { readStoredSessionRawRecord } from '../../../../../../ui/sources/sync/runtime/readStoredSessionContent';
import { createWorkflowRunStorageClient } from '../../../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import { createProductionWorkflowRunCoordinator, DurableWorkflowCoordinatorStore } from '../../../../../../cli/src/daemon/workflows/production';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionApi';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { createWorkflowEditorDraft } from '../../../../../../ui/sources/sync/domains/workflows/workflowEditorDraft';
import { applySuiteRecordedAnswers, readSuiteStartingState, setSuiteOutsideServices }
    from '../../../../../../ui/sources/sync/domains/workflows/workflowSuiteStartingState';
import { createAutomationClaimClient } from '../../../../../../cli/src/daemon/automation/automationClaimClient';
import { executeClaimedRun } from '../../../../../../cli/src/daemon/automation/automationRunExecutor';
import { invalidateActiveAutomationRun } from '../../../../../../cli/src/daemon/automation/automationRunInvalidation';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { signPluginInstallationPublisherHeader } from '../../../../../../cli/src/plugins/installations/publisherProof';
import { observeWorkflowSessionInputResult } from '../../../../../../cli/src/daemon/workflows/stepExecution';

const devinCredentialBoundary = vi.hoisted(() => ({
    refusal: undefined as 'materialize' | 'refresh' | undefined,
    sendThrows: false,
    cancellationUnsupported: false,
    beforeOpen: undefined as (() => Promise<void>) | undefined,
}));

// Model a plugin author rejecting a real host materialization, after reading the admitted secret.
vi.mock(import('@happier-dev/plugins-devin/manifest'), async importOriginal => {
    const original = await importOriginal();
    const plugin = original.DEVIN_PLUGIN;
    return { ...original, DEVIN_PLUGIN: { ...plugin, activate(api: Parameters<typeof plugin.activate>[0]) {
        return plugin.activate({ ...api, agents: { ...api.agents, register(localId, factory, options) {
            return api.agents.register(localId, async context => {
                const runtime = await factory(context);
                const { sessions } = runtime;
                return sessions ? { ...runtime, sessions: { ...sessions, async open(request, sessionContext) {
                    await devinCredentialBoundary.beforeOpen?.();
                    const session = await sessions.open(request, sessionContext);
                    return { ...session,
                        ...(devinCredentialBoundary.cancellationUnsupported ? { explicitTurnCancellationSupported: false } : {}),
                        async send(input, options) {
                        if (devinCredentialBoundary.sendThrows) throw new TypeError('Fixture Agent threw while sending');
                        return await session.send(input, options);
                    } };
                } } } : runtime;
            }, options);
        } }, connectedAccounts: { ...api.connectedAccounts, register(localId, runtime) {
            if (localId !== 'devin-cloud-account') return api.connectedAccounts.register(localId, runtime);
            return api.connectedAccounts.register(localId, {
                ...runtime,
                async materialize(request, context, options) {
                    if (devinCredentialBoundary.refusal === 'refresh') throw new PluginError({ code: 'reconnect_required' });
                    if (devinCredentialBoundary.refusal === 'materialize') await refuseDevinCredential(context);
                    return runtime.materialize(request, context, options);
                },
                async refresh(context, options) {
                    if (devinCredentialBoundary.refusal === 'refresh') await refuseDevinCredential(context);
                    return runtime.refresh(context, options);
                },
            });
        } } });
    } } };
});

async function refuseDevinCredential(context: Pick<import('@happier-dev/plugin-sdk/connected-accounts').ConnectedAccountReadContext, 'credentials'>): Promise<never> {
    const token = await context.credentials.get('token');
    throw new PluginError({
        code: 'devin_cloud_scope_refused', message: `Connect an organization key. Rejected value ${token}.`, retryable: false,
        effectAttempted: true, details: { requiredScope: 'organization', echoedValue: token },
        remediation: { kind: 'retry' },
    });
}

const planCase = { actionId: ACCOUNT_PLAN_GET_ACTION_ID, input: {} } as const;
const casesWithStrictRefusals = [
    { actionId: 'home.billing.people.list', input: { filter: {} } },
    { actionId: HOME_BILLING_QUEUE_LIST_ACTION_ID_V1, input: { issue: 'near_limit', includeCounts: true, limit: 10 } },
    { actionId: MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1, input: { kind: 'installations' } },
] as const;
const otherReads = [
    { actionId: 'home.plans.editor.read', input: {} },
] as const;
const analyticsCase = { actionId: DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, input: {
    operation: 'funnel', input: { serverId: 'srv_test', environmentId: 'env_test', since: 1000, until: 2000,
        steps: [{ event: '$pageview' }, { event: 'signup' }] },
} } as const;

// Real route registration and Zod serialization reproduce the live transport boundary.
describe('External Home-domain reads on an encrypted Account', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: AppFastify;
    let presence: ReturnType<typeof createSessionPublisherPresence>;
    let homeCloud: ReturnType<typeof createHomeCloudPublisherHost>;
    let accountId: string;
    const sourceMachineBySession = new Map<string, string>();
    const availableFollowUpMachines = new Set<string>();
    let listenForFollowUp: Promise<string> | undefined;
    const hostFailures: string[] = [];
    const reportCloudFailure = vi.fn((error: unknown) => {
        hostFailures.push(isPluginError(error) ? error.code : error instanceof Error ? error.name : 'unknown');
    });
    const diagnosticCodes: string[] = [];
    let bearer: Readonly<{ authorization: string }>;
    let fullBearer: Readonly<{ authorization: string }>;
    let classifyRuntimeIssue: Parameters<typeof createHomeCloudPublisherHost>[0]['operations']['host']['classifyRuntimeIssue'];

    const classifyCloudTurnFailure = vi.fn((event: Parameters<Parameters<typeof createHomeCloudPublisherHost>[0]['classifyTurnFailure']>[0]) =>
        classifyRuntimeIssue(event));
    const createHomeCloud = (replyChanges?: EventRouter) => createHomeCloudPublisherHost({
        presence: replyChanges ? createSessionPublisherPresence() : presence,
        poolTransport: { readMachinePresence: async ({ machineIds }) => ({
            state: 'known', machineIds: new Set(machineIds ? machineIds.filter(id => availableFollowUpMachines.has(id)) : availableFollowUpMachines),
        }) },
        operations: { host: { classifyRuntimeIssue, logger: {
            debug() {}, warn() {},
            infoFile(_message, fields) {
                if (fields && typeof fields === 'object' && 'phase' in fields && fields.phase === 'send_returned'
                    && 'diagnosticCode' in fields && typeof fields.diagnosticCode === 'string') {
                    diagnosticCodes.push(fields.diagnosticCode);
                }
            },
        } } },
        logSink: { write(record) {
            const code = record.diagnostic?.code;
            if (typeof code === 'string') diagnosticCodes.push(code);
        } },
        classifyTurnFailure: classifyCloudTurnFailure,
        reportCleanupFailure: reportCloudFailure,
    }, replyChanges);
    const installHomeCloud = (host: ReturnType<typeof createHomeCloudPublisherHost>) => {
        homeCloud = host;
        app.openHomeCloudPublisher = host.openPublisher;
        app.stopHomeCloudPublisher = host.stopPublisher;
        app.cancelHomeCloudTurn = host.cancelAdmittedTurn;
    };
    const restartHomeCloud = async (afterClose?: () => void | Promise<void>) => {
        await homeCloud.close();
        await afterClose?.();
        presence = createSessionPublisherPresence();
        installHomeCloud(createHomeCloud());
    };

    const issue = async (ids?: ActionId[]) => {
        const tokenId = randomUUID();
        const token = await auth.createApiToken({
            accountId, tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Scoped Home reads'),
            grant: ids ? { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } } : API_TOKEN_FULL_GRANT_V1,
        });
        return { authorization: `Bearer ${token.token}` };
    };
    const invoke = (actionId: ActionId, input: object, headers = bearer, targetApp = app) => targetApp.inject({
        method: 'POST', url: `/v1/actions/${actionId}`, headers,
        // The App names a Session start after its attempt, not with a bare UUID.
        payload: { v: 1, requestId: `${actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 ? 'new-session-attempt-' : ''}${randomUUID()}`, input },
    });
    const direct = (actionId: HomeDomainActionIdV1, input: Record<string, unknown>) => {
        const request = bindHomeDomainActionHttpRequestV1(actionId, input);
        return app.inject({ url: request.path, method: request.method as 'GET' | 'POST', payload: request.body, headers: bearer });
    };
    const mcp = async (actionId: ActionId, input: object, headers = bearer) => {
        const name = getActionSpec(actionId).bindings?.mcpToolName;
        if (!name) throw new Error(`No MCP tool for ${actionId}`);
        const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers, payload: {
            jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                name, arguments: input,
            },
        } }));
        expect(response.statusCode, response.body).toBe(200);
        const frame = readRemoteMcpTestResponse(response) as { result: { content: { text: string }[] } };
        return JSON.parse(frame.result.content[0].text);
    };

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-home-domain-reads-', initAuth: true, initEncrypt: true, initFiles: true,
            env: { HAPPIER_PLANS__CONFIG: 'cloud', HAPPIER_FEATURE_PLANS__ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1' } });
        ({ accountId } = await createRotatedE2eeAccount({ seed: 56 }));
        bearer = await issue([planCase, analyticsCase, ...casesWithStrictRefusals, ...otherReads].map(({ actionId }) => actionId));
        fullBearer = await issue();
        const server = Fastify({ logger: false, bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 }).withTypeProvider<ZodTypeProvider>();
        server.setSerializerCompiler(serializerCompiler);
        server.setValidatorCompiler(validatorCompiler);
        app = server as unknown as AppFastify;
        enableAuthentication(app);
        presence = createSessionPublisherPresence();
        classifyRuntimeIssue = ({ diagnostic, emittedAtMs }: Parameters<Parameters<typeof createHomeCloudPublisherHost>[0]['operations']['host']['classifyRuntimeIssue']>[0]) => {
            diagnosticCodes.push(diagnostic.code);
            const failureCause = readSessionRuntimeFailureCause(diagnostic, 'turn');
            return {
                v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error',
                source: 'agent_session_error', occurredAt: emittedAtMs,
                ...(failureCause ? { failureCause } : {}),
            } as const;
        };
        homeCloud = createHomeCloud();
        app.decorate('openHomeCloudPublisher', homeCloud.openPublisher);
        app.decorate('stopHomeCloudPublisher', homeCloud.stopPublisher);
        app.decorate('cancelHomeCloudTurn', homeCloud.cancelAdmittedTurn);
        // The socket-reported Machine association is the transport boundary.
        // Installation proof and grants are resolved from persisted state.
        app.decorate('resolveCurrentSessionMachine', async ({ sessionId }: { sessionId: string }) =>
            sourceMachineBySession.get(sessionId) ?? null);
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as Server });
        registerExternalActionRoutes(app, { dispatch });
        registerRemoteMcpRoutes(app, { dispatch });
        registerAccountPlanRoute(app);
        registerHomeBillingRoutes(app);
        registerGitHubAppCloneSourcesRoute(app);
        registerHomePlanEditorRoutes(app);
        registerHostedAnalyticsRoutes(app, {});
        registerAccountUsageRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerSavedSecretResourceRoutes(app);
        registerSessionPatchRoute(app);
        registerSessionListingRoutes(app);
        registerSessionMessageRoutes(app);
        publicShareRoutes(app);
        registerSessionArchiveRoutes(app);
        registerSessionTurnMutationRoute(app);
        sessionPendingRoutes(app);
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        await app.ready();
    }, 480_000);

    afterAll(async () => {
        await homeCloud?.close();
        await app?.close();
        await harness?.close();
    });

    it('commits Suite answers from the daemon to Home and imports the editor exact read', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const identity = {
            version: 1 as const, installationId: randomUUID(), createdAt: Date.now(),
            publicKey: encodeBase64(keys.secretKey.slice(32), 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url'),
        };
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: owner.id, active: true,
            installationId: identity.installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({
                host: 'suite-recorder', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier',
            }), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            metadataVersion: 1, lastActiveAt: new Date(), accessClass: 'full', driveReach: { kind: 'any' },
        } });
        const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
        const runId = randomUUID();
        const rootRecordId = randomUUID();
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition: {
            version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            blocks: [{ kind: 'step', id: 'outside', document: { text: 'Use the outside service', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }],
        }, context: {
            source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
        } });
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId }, acceptedSnapshot,
        }));
        await admitWorkflowRun({ accountId: owner.id, machineId, accountCurrentness, runId,
            origin: { kind: 'direct' }, sourceArtifactId: null, acceptedEnvelope });
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId,
                recordId: rootRecordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
            progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootRecordId },
        }));
        await db.workflowRunInvocation.create({ data: { id: rootRecordId, runId, sequence: 0n, memberOrdinal: 0n, attempt: 0n,
            lifecycle: 'completed', contentEnvelope } });
        await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded', workflowCustodyState: 'settled', claimedByMachineId: machineId } });

        listenForFollowUp ??= app.listen({ host: '127.0.0.1', port: 0 });
        const serverHttpBaseUrl = await listenForFollowUp;
        const daemonToken = await auth.createToken(owner.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation',
        });
        const daemonStorage = createWorkflowRunStorageClient({ token: daemonToken, serverHttpBaseUrl, machineId,
            createPublisherHeader: (request: Readonly<{ method: 'GET' | 'POST'; path: string; body: unknown }>) =>
                signPluginInstallationPublisherHeader({ ...request, identity, machineId }),
        });
        const store = await DurableWorkflowCoordinatorStore.load({
            accountId: owner.id, runId, machineId, parentAttempt: 0, rootRecordId, storage: daemonStorage, revision: 0,
            encryption: { runCrypto: { mode: 'plain' }, witness: accountCurrentness },
            checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
                frontier: { nextBlockOrdinal: 0, paused: false } },
        });
        const root = await store.readByLogicalInvocation(rootRecordId);
        if (!root) throw new Error('Expected the passed Run root');
        const recording = { kind: 'suite-answer-recording.v1' as const, serviceId: 'maps', answers: [{
            method: 'GET', path: '/route', headers: {}, status: 200, body: { encoding: 'utf8' as const, data: 'North' },
        }] };
        const tooLarge = { ...recording, answers: [{ ...recording.answers[0]!,
            body: { encoding: 'utf8' as const, data: 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) },
        }] };
        await expect(store.commitFact({ key: root.key, lifecycle: 'completed', suiteAnswerRecording: tooLarge }))
            .rejects.toMatchObject({ response: { status: 413, data: { error: 'workflow_suite_answers_too_large' } } });
        await store.commitFact({ key: root.key, lifecycle: 'completed', suiteAnswerRecording: recording });

        const person = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const personStorage = createWorkflowRunStorageClient({ token: person, serverHttpBaseUrl });
        const editor = createWorkflowAccountRunActionOwner({
            storage: personStorage, resolveAccountId: async () => owner.id,
            resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
            definitions: { get: async () => { throw new Error('The saved definition is unnecessary for this exact read'); } },
            randomBytes: () => { throw new Error('A plain Account has no Run key to generate'); },
            normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
        });
        const opened = await editor.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: rootRecordId },
            context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, callerPermissionMode: 'default' },
        });
        const service = { id: 'maps', name: 'Maps', mode: 'passThrough' as const, origins: ['https://maps.example'] };
        const draft = setSuiteOutsideServices({ ...createWorkflowEditorDraft({ draftId: 'suite-answers', blocks: [{
            kind: 'workflow', id: 'record', workflowRef: randomUUID(), input: {},
        }] }), purpose: 'suite' }, [service]);
        const original = readSuiteStartingState(draft).services[0];
        expect(original?.id).toBe('maps');
        expect(opened).toMatchObject({ suiteAnswerRecording: recording });
        const imported = applySuiteRecordedAnswers(draft,
            opened && 'suiteAnswerRecording' in opened ? opened.suiteAnswerRecording : undefined, original);
        expect(readSuiteStartingState(imported).services[0]).toMatchObject({ id: 'maps', mode: 'answers', answers: recording.answers });
    }, 60_000);

    it('lists the Home vendor catalog only for the signed-in owner after Allow', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const headers = async (id: string) => ({
            authorization: `Bearer ${await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user', signIn: 'new' })}`,
        });
        const ownerHeaders = await headers(owner.id);
        const otherHeaders = await headers(other.id);
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: randomUUID() };
        const key = 'cursor-models-fixture-key';
        const connected = await mutateQualifiedConnectedServiceCredential({
            accountId: owner.id, ref, expectedCredentialRevision: null, authenticationModeId: 'api-key',
            content: { t: 'plain', v: QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ v: 1, values: { apiKey: key } }) },
            metadata: { scopes: [] },
        });
        expect(connected.status).toBe('written');
        const input = {
            homeCloud: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } },
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.cursor/cursor-account': { source: 'connected', selection: 'profile', profileId: ref.accountId },
                } },
            },
        };
        const vendor = vi.fn<typeof fetch>(async (request, init) => {
            const url = new URL(request instanceof Request ? request.url : request);
            expect(url.href).toBe('https://api.cursor.com/v1/models');
            expect(new Headers(request instanceof Request ? request.headers : init?.headers).get('authorization'))
                .toBe(`Basic ${Buffer.from(`${key}:`).toString('base64')}`);
            return Response.json({ items: [{ id: 'vendor-model', displayName: 'Home vendor model', description: key }] });
        });
        vi.stubGlobal('fetch', vendor);
        try {
            const read = (authHeaders = ownerHeaders) => invoke(AGENT_MODELS_LIST_ACTION_ID_V1, input, authHeaders);
            const noAllow = await read();
            expect(noAllow.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
            expect(vendor).not.toHaveBeenCalled();
            const saved = await app.inject({
                method: 'POST', url: '/v1/account/saved-secrets/resources', headers: ownerHeaders,
                payload: {
                    resourceId: randomUUID(), displayName: 'Cursor Cloud', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 3, name: 'Cursor Cloud', kind: 'token',
                        source: { kind: 'qualified-connected-account', ref },
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
                    } },
                    termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const selected = await read();
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json()).toMatchObject({ execution: { ok: true, result: {
                items: [{ id: 'vendor-model', label: 'Home vendor model' }],
            } } });
            expect(selected.body).not.toContain(key);
            expect(await db.session.count({ where: { accountId: owner.id } })).toBe(0);
            expect(await db.machine.count({ where: { accountId: owner.id } })).toBe(0);
            expect((await read(otherHeaders)).json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
            const otherRef = { homeCloud: { ...input.homeCloud, connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.cursor/cursor-account': { source: 'connected', selection: 'profile', profileId: randomUUID() },
            } } } };
            const mismatched = await invoke(AGENT_MODELS_LIST_ACTION_ID_V1, otherRef, ownerHeaders);
            expect(mismatched.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
            const guest = await invoke(AGENT_MODELS_LIST_ACTION_ID_V1, input, {});
            expect(guest.statusCode).toBe(401);
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'required_e2ee');
            expect((await read()).json()).toMatchObject({ execution: { ok: false, errorCode: 'storage_policy_requires_e2ee' } });
            expect(vendor).toHaveBeenCalledTimes(1);
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vendor.mockResolvedValueOnce(Response.json({ error: { message: key } }, { status: 401 }));
            const failed = await read();
            expect(failed.json()).toMatchObject({ execution: { ok: false, errorCode: 'credential_unavailable' } });
            expect(failed.body).not.toContain(key);
            expect(vendor).toHaveBeenCalledTimes(2);

            const vendorMessage = 'Cursor rejected the catalog while processing private fixture data';
            vendor.mockResolvedValueOnce(Response.json({
                error: { code: 'PRIVATE_CURSOR_CODE', message: vendorMessage, requestId: 'private-cursor-request' },
            }, { status: 400, headers: { 'Retry-After': '12' } }));
            const refusal = await read();
            expect(refusal.statusCode).toBe(200);
            expect(refusal.body).not.toContain(vendorMessage);
            expect(refusal.json()).toMatchObject({ execution: {
                ok: false, errorCode: 'provider_request_rejected',
                failureCause: { errorCode: 'provider_request_rejected', httpStatus: 400 },
            } });
            expect(refusal.body).not.toContain('PRIVATE_CURSOR_CODE');
            expect(refusal.body).not.toContain('private-cursor-request');
            expect(refusal.json().execution.details).toMatchObject({ details: { retryAfterMs: 12000 } });
            expect(vendor).toHaveBeenCalledTimes(3);
        } finally {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        }
    });

    it.each(casesWithStrictRefusals)('preserves the typed credential refusal for $actionId', async ({ actionId, input }) => {
        const response = await direct(actionId, input);
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: 'present_user_required' });
        await expect(mcp(actionId, input, fullBearer)).resolves.toMatchObject({ errorCode: 'present_user_required' });
    });

    it.each(['plain', 'e2ee'] as const)('returns a typed Account custody refusal for a %s Temporary Computer preview', async mode => {
        const [actionId] = SESSION_CAPABILITIES_ACTION_IDS_V1;
        const plainAccount = mode === 'plain' ? await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }) : null;
        const token = await auth.createToken(plainAccount?.id ?? accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const headers = { authorization: `Bearer ${token}` };
        const input = { machineId: EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1, agentId: 'codex' };
        const errorCode = 'client_required';
        const response = await invoke(actionId, input, headers);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ execution: { ok: false, errorCode } });
        await expect(mcp(actionId, input, headers)).resolves.toMatchObject({ errorCode });
    });

    it.each([
        { localId: 'cursor', savedEnvironmentId: 'vendor-env-a' },
        { localId: 'devin', savedEnvironmentId: 'org/owner/repo' },
        { localId: 'droid', savedEnvironmentId: 'environment:env-one' },
    ])('asks an encrypted Account to allow $localId on the Home before Session birth', async ({ localId, savedEnvironmentId }) => {
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        expect(await db.machine.count({ where: { accountId } })).toBe(0);
        const existingSessions = await db.session.count({ where: { accountId } });
        const response = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${localId}`, localId } },
            directory: { kind: 'managed' },
            sessionPlacement: { kind: 'home' },
            configuration: {
                mode: { value: null, updatedAtMs: 0 },
                model: { value: null, updatedAtMs: 0 },
                permissionIntent: { value: 'yolo', updatedAtMs: 1 },
                options: {},
                providerEnvironment: { selection: { savedEnvironmentId } },
            },
            initialInput: { text: 'Write a short README' },
        }, { authorization: `Bearer ${token}` });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
        expect(await db.session.count({ where: { accountId } })).toBe(existingSessions);
    });

    const homeCloudRuntimeCases = [
        ...(['same read', 'earlier read', 'last answer', 'after restart', 'no answer', 'external exchange'] as const).map(replyCase => ({
            name: `returns the exact Home Cloud reply (${replyCase})`, replyCase, refusal: undefined,
            agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai',
        } as const)),
        ...(['start', 'send'] as const).map(modelGrant => ({
            name: `checks the cloud model grant for ${modelGrant}`, modelGrant, refusal: undefined,
            agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai',
        } as const)),
        ...(['Pool', 'Project', 'guest Project'] as const).map(followUp => ({
            name: `records one ${followUp} follow-up occurrence and sends it to the same Cloud Session`,
            followUp, refusal: undefined, agent: 'devin', service: 'devin-cloud-account',
            environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai',
        } as const)),
        ...(['running', 'waiting', 'another person', 'provider refuses', 'fail-stop waiting', 'fail-stop running'] as const).map(workflowStop => ({
            name: `stops a Home Cloud follow-up (${workflowStop})`, workflowStop,
            followUp: 'Project', refusal: undefined, agent: 'devin', service: 'devin-cloud-account',
            environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai',
        } as const)),
        { name: 'reopens Devin Cloud on Home', refusal: undefined, agent: 'devin', service: 'devin-cloud-account',
            environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        { name: 'takes up an already-ended Devin turn after a new Home process starts', homeRestart: 'devin_completed', refusal: undefined,
            agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        { name: 'takes up a running Devin turn after a new Home process starts', homeRestart: 'devin_running', refusal: undefined,
            agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        ...(['open', 'send', 'race'] as const).map(restartEntry => ({
            name: `continues the same Devin turn after a Home restart via ${restartEntry}`, restartEntry,
            homeRestart: 'devin_running' as const, refusal: undefined, agent: 'devin' as const,
            service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai',
        })),
        ...([
            { ends: 'finished', answer: { status: 'running', status_detail: 'finished' }, turn: 'completed',
                reply: 'Answer from the finished Devin Session' },
            { ends: 'failed', answer: { status: 'error' }, turn: 'failed', errorCode: 'agent_session_error' },
            { ends: 'exited', answer: { status: 'exit' }, turn: 'completed', reply: 'Answer from the exited Devin Session' },
            { ends: 'exited without a reply', answer: { status: 'exit' }, turn: 'failed', errorCode: 'empty_provider_response' },
            ...(['exit', 'running'] as const).flatMap(status => ([
                { historyRefusal: 403, errorCode: 'cloud_task_not_allowed' },
                { historyRefusal: 404, errorCode: 'cloud_task_gone' },
            ] as const).map(failure => ({
                ends: `${status} with a history ${failure.historyRefusal}`, answer: { status }, turn: 'failed' as const, ...failure,
            }))),
            ...(['network', 429, 503] as const).map(historyRefusal => ({
                ends: `exit with a transient history failure (${historyRefusal})`, answer: { status: 'exit' },
                turn: 'completed' as const, historyRefusal, reply: 'Answer after the history service recovers',
            })),
        ] as const).map(start => ({ name: `goes on after Devin answers the start as already ${start.ends}`, start, sendThrows: false,
            refusal: undefined, agent: 'devin', service: 'devin-cloud-account',
            environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' } as const)),
        { name: 'goes on after the Agent throws while sending', start: undefined, sendThrows: true, refusal: undefined,
            agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        { name: 'returns the typed Devin credential refusal on signed Home Start', refusal: 'start', agent: 'devin', service: 'devin-cloud-account',
            environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        { name: 'returns the typed Devin refresh refusal on signed Home reopen', refusal: 'reopen', agent: 'devin', service: 'devin-cloud-account',
            environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        { name: 'recovers another Home Session while one cloud open or observation waits', recovery: true,
            refusal: undefined, agent: 'devin', service: 'devin-cloud-account',
            environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        ...([
            { stopReopen: 'accepted', finalTurn: 'cancelled' },
            { stopReopen: 'late reply', finalTurn: 'cancelled' },
            { stopReopen: 'refused', finalTurn: 'failed' },
        ] as const).map(scenario => ({
            name: `Cloud Stop ${scenario.stopReopen} on Devin reopen`, ...scenario, refusal: undefined,
            agent: 'devin' as const, service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai',
        })),
        { name: 'Cloud Stop with concurrent rename', concurrentRename: true, stopReopen: 'accepted', finalTurn: 'cancelled',
            refusal: undefined, agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai' },
        { name: 'Cloud Stop accepted on Droid reopen', stopReopen: 'accepted', finalTurn: 'cancelled',
            refusal: undefined, agent: 'droid', service: 'factory-cloud', environment: 'environment:env-one', origin: 'https://api.factory.ai' },
        { name: 'reopens Droid Cloud on Home', refusal: undefined, agent: 'droid', service: 'factory-cloud',
            environment: 'environment:env-one', origin: 'https://api.factory.ai' },
        { name: 'takes up a completed Droid turn after a new Home process starts', homeRestart: 'droid_completed', refusal: undefined,
            agent: 'droid', service: 'factory-cloud', environment: 'environment:env-one', origin: 'https://api.factory.ai' },
        { name: 'fails a Droid turn Factory ended without an answer after a new Home process starts', homeRestart: 'droid_without_answer', refusal: undefined,
            agent: 'droid', service: 'factory-cloud', environment: 'environment:env-one', origin: 'https://api.factory.ai' },
        { name: 'stops a running Droid turn after a new Home process starts', homeRestart: 'droid_stop', refusal: undefined,
            agent: 'droid', service: 'factory-cloud', environment: 'environment:env-one', origin: 'https://api.factory.ai' },
    ] as const;
    const devinControl = {
        agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo',
        origin: 'https://api.devin.ai', refusal: undefined,
    } as const;

    const droidControl = {
        agent: 'droid', service: 'factory-cloud', environment: 'environment:env-one',
        origin: 'https://api.factory.ai', refusal: undefined,
    } as const;

    it('shares the Home Cloud Stop from two clients while Factory has not answered', () =>
        exerciseHomeCloudRuntime({ ...droidControl, heldStop: 'two clients' }), 300_000);
    it('sends after Resume only after Factory observes the end of an accepted Home Cloud Stop', () =>
        exerciseHomeCloudRuntime({ ...droidControl, heldStop: 'resume' }), 300_000);

    it('publishes Stop for a running Home cloud turn with Broker deployment custody', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.invalid');
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
        try {
            await exerciseHomeCloudRuntime({ ...devinControl, control: 'capability' });
        } finally {
            vi.unstubAllEnvs();
        }
    }, 300_000);
    it('publishes that Stop is unavailable when an opened Home cloud adapter opts out',
        () => exerciseHomeCloudRuntime({ ...devinControl, control: 'unsupported' }), 300_000);
    it.each([devinControl, droidControl])('delivers abort to a running $agent Home cloud turn and accepts the next message',
        control => exerciseHomeCloudRuntime({ ...control, control: 'abort' }), 300_000);
    it('keeps a Session stopped from a terminal until its person resumes it',
        () => exerciseHomeCloudRuntime({ ...devinControl, control: 'terminal stop' }), 300_000);
    it('saves a Devin answer on the next observation when its first save fails',
        () => exerciseHomeCloudRuntime({ ...devinControl, answerSaveFails: true }), 300_000);
    it('saves and anchors a paged Droid answer after the first save fails',
        () => exerciseHomeCloudRuntime({ ...droidControl, droidAnswerSaveFails: true }), 300_000);
    it('settles a Droid turn when Factory refuses history after the final answer save fails',
        () => exerciseHomeCloudRuntime({ ...droidControl, droidAnswerSaveFails: 'refused' }), 300_000);
    it('settles a Devin turn when Devin refuses history after the final answer save fails',
        () => exerciseHomeCloudRuntime({ ...devinControl, answerSaveFails: 'refused' }), 300_000);
    for (const scenario of homeCloudRuntimeCases) {
        it(scenario.name, () => exerciseHomeCloudRuntime(scenario), 300_000);
    }

    async function exerciseHomeCloudRuntime({
        agent, service, environment, origin, refusal, ...delivery
    }: (typeof homeCloudRuntimeCases)[number] | (typeof devinControl & (
        { control: 'capability' | 'unsupported' | 'abort' | 'terminal stop' } | { answerSaveFails: true | 'refused' }
    )) | (typeof droidControl & ({ heldStop: 'two clients' | 'resume' } | { control: 'abort' }
        | { droidAnswerSaveFails: true | 'refused' }))) {
        const turnFailuresBefore = classifyCloudTurnFailure.mock.calls.length;
        const startAnswer = 'start' in delivery ? delivery.start : undefined;
        let historyRefusal = startAnswer && 'historyRefusal' in startAnswer ? startAnswer.historyRefusal : undefined;
        const modelGrant = 'modelGrant' in delivery ? delivery.modelGrant : undefined;
        const sendThrows = 'sendThrows' in delivery && delivery.sendThrows;
        const recovery = 'recovery' in delivery && delivery.recovery;
        const homeRestart = 'homeRestart' in delivery ? delivery.homeRestart : undefined;
        const restartEntry = 'restartEntry' in delivery ? delivery.restartEntry : undefined;
        const restartingDevin = homeRestart === 'devin_completed' || homeRestart === 'devin_running';
        const devinCompletedBeforeTakeUp = homeRestart === 'devin_completed';
        const restartingDroid = homeRestart === 'droid_completed' || homeRestart === 'droid_without_answer' || homeRestart === 'droid_stop';
        const stopReopen = 'stopReopen' in delivery ? delivery.stopReopen : undefined;
        const workflowStop = 'workflowStop' in delivery ? delivery.workflowStop : undefined;
        const parallelFailure = workflowStop === 'fail-stop waiting' || workflowStop === 'fail-stop running';
        const queuedWorkflowStop = workflowStop === 'waiting' || workflowStop === 'another person' || workflowStop === 'fail-stop waiting';
        const firstFollowUp = 'followUp' in delivery ? delivery.followUp : undefined;
        const replyCase = 'replyCase' in delivery ? delivery.replyCase : undefined;
        const devinSaveThenRefused = 'answerSaveFails' in delivery && delivery.answerSaveFails === 'refused';
        const answerSaveFails = 'answerSaveFails' in delivery;
        const readsDevinTurn = modelGrant === 'send' || answerSaveFails || replyCase || firstFollowUp || restartingDevin
            || (stopReopen !== undefined && agent === 'devin');
        const heldStop = 'heldStop' in delivery ? delivery.heldStop : undefined;
        const droidAbort = agent === 'droid' && 'control' in delivery && delivery.control === 'abort';
        const droidAnswerSaveFails = 'droidAnswerSaveFails' in delivery;
        const droidSaveThenRefused = droidAnswerSaveFails && delivery.droidAnswerSaveFails === 'refused';
        const keptDroidReply = 'The first reply was already saved';
        let droidHistoryStatus: 403 | 503 | undefined;
        const droidMessageCursors: (string | null)[] = [];
        const readsDroidTurn = droidAnswerSaveFails || restartingDroid || heldStop !== undefined || droidAbort || (stopReopen !== undefined && agent === 'droid');
        const releaseVendorStop = Promise.withResolvers<void>();
        const stopAndSendOrder: string[] = [];
        let beforeObservation: ((vendorPath: string) => Promise<void>) | undefined;
        const retryPullRequestUrl = 'https://example.test/repo/pull/43';
        // Devin's own state of its Session. Its answer to a message still carries the state from before that message.
        let devinState: Readonly<Record<string, string>> = startAnswer?.answer ?? { status: 'running' };
        let devinPostState: Readonly<Record<string, string>> | undefined;
        const devinPrompts: { message: string; createdAt: number }[] = [];
        const devinReplies = new Map<number, { message: string; createdAt: number }[]>();
        let vendorExchangeAfter: number | undefined;
        const devinSays = (message: string) => {
            const index = devinPrompts.length - 1;
            const replies = devinReplies.get(index) ?? [];
            replies.push({ message, createdAt: Math.floor(Date.now() / 1000) });
            devinReplies.set(index, replies);
        };
        const devinTranscript = () => devinPrompts.flatMap(({ message, createdAt }, index) => {
            return [
                { event_id: `prompt-${index}`, source: 'user', origin: 'api', message, created_at: createdAt },
                ...(devinReplies.get(index) ?? []).map((reply, position) => ({
                    event_id: position === 0 ? `reply-${index}` : `reply-${index}-${position}`,
                    source: 'devin', message: reply.message, created_at: reply.createdAt,
                })),
                ...(vendorExchangeAfter === index ? [
                    { event_id: 'external-prompt', source: 'user', message: 'A new question on the vendor page', created_at: createdAt },
                    { event_id: 'external-answer', source: 'devin', message: 'Vendor page answer', created_at: createdAt },
                ] : []),
            ];
        });
        let droidStatus: 'idle' | 'running' = readsDroidTurn ? 'running' : 'idle';
        const droidReplies: string[] = [];
        const droidSays = (message: string) => droidReplies.push(message);
        type FactoryTranscriptMessage = {
            id: string;
            role: 'user' | 'assistant';
            visibility?: 'llm_only';
            createdAt: number;
            updatedAt: number;
            content: { type: 'text'; text: string }[];
        };
        const droidTranscript = (): FactoryTranscriptMessage[] => {
            const messages = submissions.flatMap<FactoryTranscriptMessage>((_submission, index) => {
                const createdAt = 10 * (index + 1);
                const reply = droidReplies[index];
                return [
                    { id: `prompt-${index + 1}`, role: 'user', createdAt, updatedAt: createdAt,
                        content: [{ type: 'text', text: index === 0 ? 'first prompt' : 'next prompt' }] },
                    ...(droidSaveThenRefused && index === 0 ? [{ id: 'droid-reply-kept', role: 'assistant' as const,
                        createdAt: createdAt + 1, updatedAt: createdAt + 1, content: [{ type: 'text' as const, text: keptDroidReply }] }] : []),
                    ...(reply === undefined ? [] : [{ id: `droid-reply-${index + 1}`, role: 'assistant', createdAt: createdAt + 2,
                        updatedAt: createdAt + 2, content: [{ type: 'text', text: reply }] }]),
                    ...(homeRestart === 'droid_without_answer' && droidStatus === 'idle' && index === 0 ? [{ id: 'factory-ended', role: 'user', visibility: 'llm_only',
                        createdAt: 11, updatedAt: 11, content: [{ type: 'text', text: 'Request interrupted by user' }] }] : []),
                ];
            });
            return messages;
        };
        let devinAnswers = true;
        let devinStops = false;
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const headers = { authorization: `Bearer ${token}` };
        const target = { pluginId: `happier.agent.${agent}`, localId: agent };
        const agentTarget = { kind: 'agent', identity: target } as const;
        const modelId = 'requested-cloud-model';
        const modelToken = async () => ({
            authorization: `Bearer ${(await auth.createApiToken({
                accountId: owner.id, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(owner.id, 'Cloud Session models'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, models: [
                    { agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: null, modelId },
                ] },
            })).token}`,
        });
        const ref = { service: { pluginId: target.pluginId, localId: service }, accountId: `selected-${agent}-account` };
        const canary = `synthetic-${agent}-vendor-boundary`;
        const rotated = `synthetic-${agent}-rotated-after-open`;
        let currentCanary = canary;
        const resourceId = randomUUID();
        const vendorId = `retained-${agent}-session`;
        const devinSessions = '/v3/organizations/org-fixture/sessions';
        const vendorPath = agent === 'devin' ? `${devinSessions}/${vendorId}` : `/api/v0/sessions/${vendorId}`;
        const droidExecute = '/api/v0/droid/execute';
        const requests: string[] = [];
        const submissions: unknown[] = [];
        let beforeFollowUp: (() => Promise<void>) | undefined;
        let usesExpectedCredential = true;
        const priorFetch = globalThis.fetch;
        const fetchVendor: typeof globalThis.fetch = async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input);
            if (url.origin !== origin) {
                if (url.hostname === 'api.devin.ai' || url.hostname === 'api.factory.ai') {
                    return new Response(null, { status: 404 });
                }
                return priorFetch(input, init);
            }
            const method = input instanceof Request ? input.method : init?.method ?? 'GET';
            const requestHeaders = new Headers(input instanceof Request ? input.headers : init?.headers);
            usesExpectedCredential &&= requestHeaders.get('authorization') === `Bearer ${currentCanary}`;
            requests.push(`${method} ${url.pathname}`);
            const i = submissions.length;
            const devin = {
                session_id: vendorId, org_id: 'org-fixture', url: `https://app.devin.ai/sessions/${vendorId}`,
                status: 'running', tags: [], created_at: 1700000000, updated_at: 1700000010, acus_consumed: 1.25, pull_requests: [],
            };
            if (method === 'POST' && [devinSessions, vendorPath + '/messages', droidExecute].includes(url.pathname)) {
                const submission = input instanceof Request ? await input.json() : await new Response(init?.body).json();
                if (i === 1) await beforeFollowUp?.();
                submissions.push(submission);
                if (agent === 'devin') {
                    devinPrompts.push({ message: submission.prompt ?? submission.message, createdAt: Math.floor(Date.now() / 1000) });
                    const responseState = devinPostState ?? devinState;
                    if (i === 0 && startAnswer && 'reply' in startAnswer) devinSays(startAnswer.reply);
                    if (i === 0 && modelGrant === 'send') {
                        devinSays('Answer to the opening message');
                        devinState = { status: 'running', status_detail: 'finished' };
                    }
                    if (devinPostState) {
                        devinPostState = undefined;
                        devinState = { status: 'running', status_detail: 'working' };
                    }
                    return Response.json({ ...devin, ...responseState, ...(recovery ? { session_id: vendorId + '-' + i } : {}) });
                }
                if (droidAbort) droidStatus = 'running';
                if (heldStop === 'resume' && i === 1) {
                    if (stopAndSendOrder.includes('idle observed')) droidReplies[1] = 'Answer to the resumed message';
                    stopAndSendOrder.push('send');
                    droidStatus = 'running';
                }
                return Response.json({ sessionId: vendorId, computerId: 'factory-computer', messageId: `prompt-${i + 1}` }, { status: 202 });
            }
            if (method === 'POST' && url.pathname === vendorPath + '/sleep') {
                if (stopReopen === 'accepted' || stopReopen === 'late reply') return Response.json(devin);
                if (workflowStop === 'running') devinState = { status: 'suspended', status_detail: 'user_request' };
                return devinStops ? Response.json({ ...devin, status: 'suspended' }) : new Response(null, { status: 403 });
            }
            if (readsDroidTurn && method === 'POST' && url.pathname === vendorPath + '/interrupt') {
                if (heldStop) {
                    await releaseVendorStop.promise;
                    stopAndSendOrder.push('cancel accepted');
                }
                if (droidAbort) droidStatus = 'idle';
                return Response.json({ status: stopReopen || heldStop === 'resume' ? 'running' : 'idle' });
            }
            if (!devinAnswers) return new Response(null, { status: 503 });
            if (recovery && [vendorPath + '-0', vendorPath + '-1'].includes(url.pathname)) {
                await beforeObservation?.(url.pathname);
                return Response.json({ ...devin, ...devinState, session_id: url.pathname.split('/').at(-1) });
            }
            if (recovery && [vendorPath + '-0/messages', vendorPath + '-1/messages'].includes(url.pathname)) {
                return Response.json({ items: [], has_next_page: false });
            }
            if (readsDroidTurn && url.pathname === vendorPath) {
                if (heldStop === 'resume' && droidStatus === 'idle' && i === 1 && !stopAndSendOrder.includes('idle observed')) {
                    stopAndSendOrder.push('idle observed');
                }
                return Response.json({ sessionId: vendorId, computerId: 'factory-computer', status: droidStatus });
            }
            if (readsDroidTurn && url.pathname === vendorPath + '/messages') {
                if (droidHistoryStatus !== undefined) return new Response(null, { status: droidHistoryStatus });
                const messages = droidTranscript();
                if (droidAnswerSaveFails && messages.length > 0) {
                    const cursor = url.searchParams.get('cursor');
                    droidMessageCursors.push(cursor);
                    if (cursor === null) return Response.json({
                        messages: messages.slice(0, 1), pagination: { hasMore: true, nextCursor: '1' },
                    });
                    return Response.json({ messages: messages.slice(1), pagination: { hasMore: false, nextCursor: null } });
                }
                return Response.json({ messages, pagination: { hasMore: false, nextCursor: null } });
            }
            if (readsDroidTurn && url.pathname === vendorPath + '/elicitations') return Response.json({ elicitations: [] });
            if ((readsDevinTurn || startAnswer || sendThrows) && url.pathname === vendorPath) return Response.json({
                ...devin, ...devinState,
                ...(answerSaveFails && devinState.status_detail === 'finished'
                    ? { pull_requests: [{ pr_url: retryPullRequestUrl, pr_state: 'open' }] } : {}),
            });
            if (method === 'GET' && url.pathname === vendorPath + '/messages' && historyRefusal) {
                const status = historyRefusal;
                if (status === 'network') throw new TypeError('Fixture connection failed');
                return new Response(null, { status, ...(status === 429 ? { headers: { 'Retry-After': '0' } } : {}) });
            }
            if ((readsDevinTurn || startAnswer || sendThrows) && url.pathname === vendorPath + '/messages') return Response.json({
                items: devinTranscript(), has_next_page: false,
            });
            if (url.pathname === vendorPath) return Response.json(agent === 'devin'
                ? { ...devin, status_detail: 'finished', ...devinState }
                : { sessionId: vendorId, computerId: 'factory-computer', status: 'idle' });
            if (url.pathname === vendorPath + '/messages') {
                const reply = `reply from ${agent} ${i} and ${currentCanary}`;
                return Response.json(agent === 'devin' ? {
                    items: [{ event_id: `reply-${i}`, source: 'devin', message: reply, created_at: 1700000010 }],
                    has_next_page: false,
                } : {
                    messages: [
                        { id: `prompt-${i}`, role: 'user', createdAt: 2 * i,
                            content: [{ type: 'text', text: i === 1 ? 'first prompt' : 'different on reopen' }] },
                        { id: `reply-${i}`, role: 'assistant', createdAt: 2 * i + 1, content: [{ type: 'text', text: reply }] },
                    ],
                    pagination: { hasMore: false, nextCursor: null },
                });
            }
            if (url.pathname === vendorPath + '/elicitations') return Response.json({ elicitations: [] });
            return new Response(null, { status: 404 });
        };
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://home.example.test');
        vi.stubGlobal('fetch', fetchVendor);
        let stop: (() => ReturnType<typeof invoke>) | undefined;
        try {
            const promoteUrl = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote'];
            const promote = async (payload: Record<string, unknown>) => {
                const response = await app.inject({
                    method: 'POST', url: promoteUrl, headers,
                    payload: {
                        nextSettings: null, profileMutations: [],
                        referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} },
                        ...payload,
                    },
                });
                expect(response.statusCode, response.json()?.error ?? '').toBe(200);
                return SharedSavedSecretPromoteOutputV1Schema.parse(response.json());
            };
            const tokenResourceId = randomUUID();
            const credentialWrite = await promote({
                resourceId: tokenResourceId, displayName: 'Manual Cloud credential', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Manual Cloud credential', kind: 'token', value: canary } },
                connectedAccountCredentialMutation: {
                    ref, authenticationModeId: 'token', metadata: { scopes: [] },
                    savedSecretResourceIds: [tokenResourceId],
                    content: { t: 'plain', v: QualifiedConnectedAccountCredentialPayloadV1Schema.parse({
                        v: 1, values: agent === 'devin' ? { organizationId: 'org-fixture' } : {},
                        secretRefs: { token: formatSharedSavedSecretRefV1(tokenResourceId) },
                    }) },
                    expectedCredentialRevision: null,
                },
            });
            expect(credentialWrite.connectedAccountCredential).toBeDefined();
            const saved = await promote({
                resourceId, displayName: agent, kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: {
                    v: 3, name: agent, kind: 'token', source: { kind: 'qualified-connected-account', ref },
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
                } },
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
            });
            expect(saved.resourceId).toBe(resourceId);
            expect(await db.machine.count({ where: { accountId: owner.id } })).toBe(0);
            const assertCredentialRefusal = (reply: Awaited<ReturnType<typeof invoke>>) => {
                expect(reply.statusCode).toBe(200);
                expect(reply.body).not.toContain(canary);
                expect(reply.json()).toMatchObject({ execution: {
                    ok: false, errorCode: 'devin_cloud_scope_refused', effectAttempted: false,
                    error: expect.stringContaining('Connect an organization key.'),
                    details: { code: 'devin_cloud_scope_refused', retryable: false,
                        details: { requiredScope: 'organization' }, remediation: { kind: 'retry' } },
                    failureCause: { errorCode: 'devin_cloud_scope_refused' },
                } });
            };
            if (refusal === 'start') devinCredentialBoundary.refusal = 'materialize';
            devinCredentialBoundary.sendThrows = sendThrows;
            devinCredentialBoundary.cancellationUnsupported = 'control' in delivery && delivery.control === 'unsupported';
            const keys = installationKeyPairFixture();
            const installation = {
                version: 1 as const, installationId: randomUUID(), createdAt: Date.now(),
                publicKey: encodeBase64(keys.secretKey.slice(32), 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url'),
            };
            const machineAccount = firstFollowUp === 'guest Project'
                ? await db.account.create({ data: { encryptionMode: 'plain' } }) : owner;
            const followUpMachine = firstFollowUp ? await db.machine.create({ data: {
                id: randomUUID(), accountId: machineAccount.id, active: true,
                installationId: installation.installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'follow-up-fixture', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier',
                }),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                metadataVersion: 1, lastActiveAt: new Date(), accessClass: 'full', driveReach: { kind: 'any' },
            } }) : null;
            const guestSignIn = followUpMachine && machineAccount.id !== owner.id ? await inTx(async tx => {
                expect(await setEligibleMachineAccessGrantInTx(tx, {
                    actorAccountId: machineAccount.id, machineId: followUpMachine.id,
                    principal: { kind: 'account', accountId: owner.id }, level: 'view',
                })).toMatchObject({ kind: 'saved' });
                return ensureOtherComputerSignInInTx(tx, owner.id, followUpMachine.id);
            }) : null;
            if (followUpMachine) availableFollowUpMachines.add(followUpMachine.id);
            const pool = firstFollowUp === 'Pool' && followUpMachine ? await db.machinePool.create({ data: {
                id: randomUUID(), accountId: owner.id, name: storedPlainPrivateLabel('Follow-up computers'),
                members: { create: [{ machineId: followUpMachine.id, priorityTier: 0 }] },
            } }) : null;
            const homeId = firstFollowUp ? await getOrCreateServerIdentityId() : '';
            const poolTarget = pool ? { homeId, poolId: pool.id } : null;
            const invocationDirectory = WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1;
            const prepareFollowUp = async () => {
                if (!followUpMachine) return undefined;
                const followUpPrompt = 'Review the changes again';
                const inline = normalizeWorkflowIngress({
                    version: 1, defaults: { conversation: { kind: 'origin_session' } },
                    blocks: parallelFailure ? [{
                        kind: 'parallel', id: 'checks', failurePolicy: 'fail_stop', branches: [
                            { id: 'follow-up', blocks: [followUpPrompt] },
                            { id: 'check', blocks: [{
                                kind: 'code', id: 'failing-check', input: [], timeoutMs: 10_000,
                                code: 'throw Object.assign(new Error("Check failed"), { code: "check_failed" });',
                            }] },
                        ],
                    }] : [followUpPrompt],
                });
                if (inline.kind !== 'parsed') throw new Error('Expected a valid inline prompt');
                const rejectEarlyWrite = async (): Promise<never> => { throw new Error('Follow-ups commit with Session birth'); };
                const workflowActions = createAccountWorkflowTriggerActions({
                    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
                    randomBytes: length => new Uint8Array(length), newId: () => randomUUID(), resolveWorkflow: rejectEarlyWrite,
                    automations: { list: rejectEarlyWrite, listDetails: rejectEarlyWrite, get: rejectEarlyWrite, create: rejectEarlyWrite,
                        reconcile: rejectEarlyWrite, delete: rejectEarlyWrite },
                });
                const preparedFinalSessionId = randomUUID();
                const definitions = await workflowActions.prepareSessionInitialTriggers({
                    preparedFinalSessionId,
                    caller: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                        runtimeAccountId: owner.id, serverId: homeId, serverIdentityId: homeId },
                    initialTriggers: [{
                        target: { kind: 'inline', definition: inline.definition },
                        trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } },
                        project: poolTarget ? { directory: invocationDirectory, sessionPlacement: { kind: 'pool', ...poolTarget } }
                            : { directory: parallelFailure ? process.cwd() : '/follow-up-project', machineId: followUpMachine.id },
                    }],
                });
                return { preparedFinalSessionId, definitions };
            };
            const initialTriggers = await prepareFollowUp();
            const creationKey = firstFollowUp ? randomUUID() : undefined;
            const startSession = (startHeaders = headers, followUps = initialTriggers) => invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                agentTarget, directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' },
                configuration: {
                    mode: { value: null, updatedAtMs: 0 }, model: { value: modelGrant ? modelId : null, updatedAtMs: modelGrant ? 1 : 0 },
                    permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: {},
                    providerEnvironment: { selection: { savedEnvironmentId: environment } },
                },
                connectedServices: { v: 2, bindingsByServiceId: {
                    [`${ref.service.pluginId}/${ref.service.localId}`]: {
                        source: 'connected', selection: 'profile', profileId: ref.accountId,
                    },
                } },
                initialInput: { text: 'first prompt' },
                ...(followUps ? { creationKey, initialTriggers: followUps } : {}),
            }, startHeaders);
            const started = await startSession(modelGrant === 'start' ? await modelToken() : headers);
            if (modelGrant === 'start') {
                expect(started.json(), started.body).toMatchObject({ execution: {
                    ok: false, errorCode: 'model_not_granted', effectAttempted: false,
                } });
                expect(await db.session.count({ where: { accountId: owner.id } })).toBe(0);
                expect(submissions).toEqual([]);
                return;
            }
            if (refusal === 'start') {
                expect(submissions).toEqual([]);
                assertCredentialRefusal(started);
                return;
            }
            const execution = started.json().execution;
            expect(execution?.ok, JSON.stringify({
                code: execution?.errorCode ?? null, effectAttempted: execution?.effectAttempted ?? null,
                requests, hostFailures, diagnosticCodes,
            })).toBe(true);
            const { sessionId } = SessionSpawnNewHomeActionSuccessV1Schema.parse(execution.result);
            stop = () => invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, headers);
            if (followUpMachine) {
                const readFollowUps = () => db.automation.findMany({
                    where: { accountId: owner.id, scopeSessionId: sessionId },
                    select: { id: true, templateCiphertext: true, triggers: { select: { kind: true, enabled: true } } },
                });
                const saved = await readFollowUps();
                expect(saved).toMatchObject([{ triggers: [{ kind: 'sessionLifecycle', enabled: true }] }]);
                if (poolTarget) expect(JSON.parse(saved[0]!.templateCiphertext)).toMatchObject({ poolTarget });
                await vi.waitFor(() => expect(submissions).toEqual([{ prompt: 'first prompt', repos: ['owner/repo'] }]));
                const readTurns = () => db.sessionTurn.findMany({
                    where: { sessionId }, orderBy: { startedAt: 'asc' },
                    select: { turnId: true, status: true, initiator: true },
                });
                const readRuns = () => db.automationRun.findMany({
                    where: { automationId: saved[0]!.id },
                    select: { id: true, state: true, revision: true, workflowCustodyState: true, errorCode: true, causeSessionLifecycleEvent: true,
                        assignments: { select: { machineId: true, admittedMachineInstallationId: true } },
                        causeSourceSessionId: true, causeSourceTurnId: true },
                });
                await vi.waitFor(async () => expect(await readTurns()).toEqual([expect.objectContaining({ status: 'in_progress' })]));
                expect(await readRuns()).toEqual([]);
                devinSays('Answer to the opening message');
                devinState = { status: 'running', status_detail: 'finished' };
                await vi.waitFor(async () => expect(await readTurns()).toEqual([expect.objectContaining({ status: 'completed' })]), { timeout: 30_000 });
                const [openingTurn] = await readTurns();
                const expectedRun = expect.objectContaining({
                    state: 'queued', errorCode: null,
                    assignments: [{ machineId: followUpMachine.id, admittedMachineInstallationId: installation.installationId }],
                    causeSessionLifecycleEvent: 'parentTurnCompleted',
                    causeSourceSessionId: sessionId, causeSourceTurnId: openingTurn!.turnId,
                });
                expect(await readRuns()).toEqual([expectedRun]);
                const retry = await startSession(headers, await prepareFollowUp());
                expect(retry.json()).toMatchObject({ execution: { ok: true, result: { sessionId, disposition: 'rejoined' } } });
                expect(await readFollowUps()).toEqual(saved);
                expect(await readRuns()).toEqual([expectedRun]);
                expect(submissions).toHaveLength(1);

                if (queuedWorkflowStop) {
                    let senderHeaders = headers;
                    if (workflowStop === 'another person') {
                        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
                        await db.sessionGrant.create({
                            data: { sessionId, principalKind: 'account', createdByAccountId: owner.id, accountId: guest.id,
                                accessLevel: 'edit', canApprovePermissions: true },
                        });
                        const guestToken = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                        senderHeaders = { ...headers, authorization: `Bearer ${guestToken}` };
                    }
                    devinPostState = { status: 'running', status_detail: 'working' };
                    expect((await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                        sessionId, message: 'Keep working on this message',
                    }, senderHeaders)).json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    await vi.waitFor(async () => expect((await readTurns()).map(turn => turn.status)).toEqual([
                        'completed', 'in_progress',
                    ]), { timeout: 15_000 });
                }

                const workerToken = await auth.createToken(owner.id, guestSignIn ? { otherComputer: { v: 1, machineId: followUpMachine.id } } : undefined, {
                    signIn: guestSignIn ? { existing: guestSignIn } : { none: 'readiness' },
                    kind: 'terminal', authority: 'account_automation',
                });
                listenForFollowUp ??= app.listen({ host: '127.0.0.1', port: 0 });
                const httpOrigin = await listenForFollowUp;
                const workerMachineId = followUpMachine.id;
                const createPublisherHeader: NonNullable<Parameters<typeof createWorkflowRunStorageClient>[0]['createPublisherHeader']> =
                    request => signPluginInstallationPublisherHeader({ ...request, identity: installation, machineId: workerMachineId });
                try {
                    await runWithServerHttpBaseUrl(httpOrigin, async () => {
                        const claimClient = createAutomationClaimClient({ token: workerToken, createPublisherHeader });
                        const signedStorage = createWorkflowRunStorageClient({
                            token: workerToken, serverHttpBaseUrl: httpOrigin, machineId: workerMachineId, createPublisherHeader,
                        });
                        let followUpSend: Parameters<typeof signedStorage.execute>[0] | undefined;
                        let followUpResult: unknown;
                        let followUpStop: unknown;
                        const releaseBranchFailure = Promise.withResolvers<void>();
                        const storage = { ...signedStorage, execute: async (...args: Parameters<typeof signedStorage.execute>) => {
                            // Hold the sibling's real failure write until the Home input reaches the target state.
                            if (parallelFailure && args[0].operation === 'invocations.fact' && args[0].lifecycle === 'failed') {
                                await releaseBranchFailure.promise;
                            }
                            const result = await signedStorage.execute(...args);
                            if (args[0].operation === 'origin-input.home' && args[0].input) {
                                followUpSend = args[0];
                                followUpResult = result;
                                expect(result).toMatchObject({ kind: 'input', sessionId, result: { status: 'accepted' } });
                            }
                            if (args[0].operation === 'origin-input.home' && args[0].cancel) followUpStop = result;
                            return result;
                        } };
                        const claimed = await claimClient.claimRun({ machineId: workerMachineId, leaseDurationMs: 30_000, scope: 'workflow' });
                        expect(claimed.run?.id).toBe((await readRuns())[0]?.id);
                        if (!claimed.run || claimed.accountCurrentness.mode !== 'plain') throw new Error('Expected the signed plain Run claim');
                        const witness = claimed.accountCurrentness;
                        const resolveAccountEncryption = async () => ({ kind: 'available' as const, witness });
                        const unexpected = async (): Promise<never> => { throw new Error('Unexpected non-Home Session path'); };
                        const coordinate = createProductionWorkflowRunCoordinator({
                            token: workerToken, accountId: owner.id, machineId: workerMachineId, storage,
                            resolveAccountEncryption, isAcceptedAuthorizationCurrent: async () => true,
                            resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
                            resolveMaterializationHost: async ({ workDepth }) => ({
                                effects: { resolveTargetAvailability: async () => true },
                                admitLeaf: async () => ({ ok: true, stamped: { workDepth } }),
                            }),
                            prepareAcceptedWorkspaceTarget: async ({ projectTarget }) => ({
                                ok: true, workspaceTarget: { project: { ...projectTarget, checkoutRootPath: projectTarget.directory } },
                            }),
                            workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
                            execution: { credentials: { token: workerToken, encryption: null }, serverId: homeId, serverIdentityId: homeId,
                                machineAdmissionTransport: unexpected, resolveExistingSessionConversation: unexpected,
                                sessionInput: { enqueue: unexpected, observe: observeWorkflowSessionInputResult },
                                detachedRun: { actionExecutor: { execute: unexpected }, buildActionContext: unexpected },
                            },
                        });
                        devinPostState = { status: 'running', status_detail: 'working' };
                        const worker = new AbortController();
                        const stopConnection = workflowStop && !parallelFailure ? {
                            connectionType: 'machine-scoped' as const, userId: machineAccount.id, machineId: workerMachineId,
                            // Substitute the socket transport; Home publishes and the worker interprets the real update.
                            socket: createAuthenticatedFakeSocket({ id: randomUUID(), data: {}, emit: vi.fn((event, payload) => {
                                if (event !== 'update') return;
                                const update = UpdateContainerSchema.parse(payload);
                                invalidateActiveAutomationRun({ update, machineId: workerMachineId,
                                    active: { runId: claimed.run!.id, attempt: claimed.run!.attempt, controller: worker } });
                            }) }) as unknown as Socket,
                        } : null;
                        if (stopConnection) eventRouter.addConnection(machineAccount.id, stopConnection);
                        const completed = executeClaimedRun({
                            machineId: workerMachineId, claimClient, claimed, heartbeatMs: 5_000, leaseDurationMs: 30_000,
                            resolveAutomationAccountEncryption: resolveAccountEncryption, coordinateWorkflowRun: coordinate,
                            signal: worker.signal,
                        });
                        void completed.catch(() => {});
                        try {
                            if (workflowStop) {
                                await vi.waitFor(() => expect(followUpResult).toMatchObject({
                                    kind: 'input', sessionId, result: { status: 'accepted' },
                                }), { timeout: 15_000 });
                                if (followUpSend?.operation !== 'origin-input.home' || !followUpSend.input) {
                                    throw new Error('Expected the signed follow-up to reach Home Pending');
                                }
                                const runId = claimed.run.id;
                                const localId = deriveWorkflowSessionInputLocalIdV2({
                                    purpose: 'invocation', runId, invocationRecordId: followUpSend.input.invocationRecordId,
                                });
                                const readWaiting = () => db.sessionPendingMessage.findMany({ where: { sessionId, localId, status: 'queued' } });
                                if (queuedWorkflowStop) expect(await readWaiting()).toHaveLength(1);
                                else {
                                    await vi.waitFor(() => expect(devinPrompts.at(-1)?.message).toContain('Review the changes again'), { timeout: 15_000 });
                                    await vi.waitFor(async () => expect((await readTurns()).at(-1)).toMatchObject({
                                        status: 'in_progress', initiator: 'workflow',
                                    }), { timeout: 15_000 });
                                }
                                devinStops = workflowStop === 'running' || workflowStop === 'fail-stop running';
                                if (parallelFailure) {
                                    releaseBranchFailure.resolve();
                                } else {
                                    const revision = (await readRuns()).find(run => run.id === runId)!.revision;
                                    const stopped = await app.inject({
                                        method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers,
                                        payload: { operation: 'cancel', runId, expectedRevision: revision },
                                    });
                                    expect(stopped.statusCode, stopped.body).toBe(200);
                                    await vi.waitFor(() => expect(worker.signal.aborted).toBe(true));
                                }
                                await completed;
                                expect(followUpStop).toMatchObject({
                                    kind: 'cancel', sessionId, result: queuedWorkflowStop ? 'withdrawn' : 'unconfirmed',
                                });
                                const sleeps = requests.filter(request => request === `POST ${vendorPath}/sleep`);
                                expect(sleeps).toHaveLength(queuedWorkflowStop ? 0 : 1);
                                expect(await readWaiting()).toEqual([]);
                                const pendingStop = workflowStop === 'provider refuses';
                                const invocation = await db.workflowRunInvocation.findUniqueOrThrow({
                                    where: { id: followUpSend.input.invocationRecordId },
                                    select: { lifecycle: true },
                                });
                                expect({
                                    run: (await readRuns()).find(run => run.id === runId),
                                    invocation,
                                }).toMatchObject({
                                    run: {
                                        state: parallelFailure ? 'failed' : 'cancelled',
                                        ...(parallelFailure ? { errorCode: 'check_failed' } : {}),
                                        workflowCustodyState: pendingStop ? 'pending' : 'settled',
                                    },
                                    invocation: { lifecycle: pendingStop ? 'cancel_requested' : 'cancelled' },
                                });
                                expect((await readTurns()).map(turn => turn.status)).toEqual([
                                    'completed', devinStops ? 'cancelled' : 'in_progress',
                                ]);
                                if (queuedWorkflowStop) {
                                    expect(devinPrompts.at(-1)?.message).toBe('Keep working on this message');
                                    devinSays('Answer to the retained message');
                                    devinState = { status: 'running', status_detail: 'finished' };
                                    await vi.waitFor(async () => expect((await readTurns()).at(-1)?.status).toBe('completed'), { timeout: 30_000 });
                                    expect(devinPrompts).toHaveLength(2);
                                }
                                return;
                            }
                            await vi.waitFor(() => expect(devinPrompts).toEqual([
                                expect.objectContaining({ message: 'first prompt' }),
                                expect.objectContaining({ message: expect.stringContaining('Review the changes again') }),
                            ]), { timeout: 15_000 });
                            await vi.waitFor(() => expect(followUpResult).toMatchObject({
                                kind: 'input', sessionId, result: { status: 'accepted' },
                            }));
                            if (!followUpSend) throw new Error('Expected the signed follow-up to reach Home Pending');
                            if (guestSignIn) {
                                const custodianToken = await createAccountTokenForTests(machineAccount.id, {
                                    kind: 'account', authority: 'present_user', signIn: 'new',
                                });
                                const wrongRequester = createWorkflowRunStorageClient({
                                    token: custodianToken, serverHttpBaseUrl: httpOrigin, machineId: workerMachineId, createPublisherHeader,
                                });
                                await expect(wrongRequester.execute(followUpSend)).rejects.toMatchObject({ response: { status: 401 } });
                                const denied = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                                    sessionId, message: 'A computer does not own its guest’s Session',
                                }, { authorization: `Bearer ${custodianToken}` });
                                const execution = denied.json().execution;
                                expect(execution).toMatchObject({ ok: true, result: { status: 'rejected', code: 'session_input_target_unavailable' } });
                            }
                            await expect(signedStorage.execute(followUpSend)).resolves.toMatchObject({
                                kind: 'input', sessionId, result: { status: 'alreadyAccepted' },
                            });
                            devinSays('Answer to the follow-up');
                            devinState = { status: 'running', status_detail: 'finished' };
                            await vi.waitFor(async () => expect((await readTurns()).map(turn => turn.status)).toEqual([
                                'completed', 'completed',
                            ]), { timeout: 30_000 });
                            const followUpTurn = (await readTurns()).at(-1)!;
                            expect(followUpTurn.initiator).toBe('workflow');
                            expect(await db.sessionMessage.findMany({
                                where: { sessionId, acceptedTurnId: followUpTurn.turnId, messageRole: 'user' },
                                select: { inputAdmissionReceipt: true },
                            })).toEqual([expect.objectContaining({
                                inputAdmissionReceipt: expect.objectContaining({ actorAccountId: owner.id }),
                            })]);
                            await completed;
                            expect(await readRuns()).toEqual([expect.objectContaining({ state: 'succeeded', errorCode: null })]);
                            const runId = claimed.run.id;
                            const invocations = await db.workflowRunInvocation.findMany({
                                where: { runId, lifecycle: 'completed' },
                                select: { id: true, sequence: true, parentRecordId: true, memberOrdinal: true, attempt: true, contentEnvelope: true },
                            });
                            const results = invocations.flatMap(row => {
                                const opened = openWorkflowProgressStoredEnvelopeV1({
                                    mode: 'plain',
                                    binding: {
                                        v: 1, purpose: 'invocation_progress', accountId: owner.id, runId,
                                        recordId: row.id, sequence: row.sequence.toString(), parentRecordId: row.parentRecordId,
                                        memberOrdinal: row.memberOrdinal.toString(), attempt: row.attempt.toString(),
                                    },
                                    envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
                                });
                                return opened.kind === 'available' ? [opened.content.result] : [];
                            });
                            expect(results).toContain('Answer to the follow-up');
                        } finally {
                            releaseBranchFailure.resolve();
                            if (stopConnection) eventRouter.removeConnection(machineAccount.id, stopConnection);
                            worker.abort();
                            await completed.catch(() => {});
                        }
                        expect(requests.filter(request => request === `POST ${vendorPath}/messages`)).toHaveLength(1);
                        expect(usesExpectedCredential).toBe(true);
                    });
                } finally {
                    availableFollowUpMachines.delete(followUpMachine.id);
                }
                return;
            }

            if (recovery) {
                const second = (await startSession()).json().execution;
                expect(second).toMatchObject({ ok: true });
                const sessionIds = [sessionId, SessionSpawnNewHomeActionSuccessV1Schema.parse(second.result).sessionId];
                const latest = () => db.session.findMany({
                    where: { id: { in: sessionIds } }, select: { latestTurnStatus: true, active: true },
                });
                const stopBoth = async () => {
                    for (const id of sessionIds) {
                        expect((await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId: id, stopIntent: 'lifecycle_control' }, headers)).json())
                            .toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    }
                };
                stop = async () => {
                    await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId: sessionIds[1] }, headers);
                    return invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, headers);
                };
                await vi.waitFor(async () => expect(await latest()).toEqual(
                    sessionIds.map(() => ({ active: true, latestTurnStatus: 'in_progress' })),
                ), { timeout: 10_000 });

                const startsWhileHeld = async (hold: 'observation' | 'open') => {
                    await stopBoth();
                    const release = Promise.withResolvers<void>();
                    let opens = 0;
                    const observed = new Set<string>();
                    if (hold === 'open') devinCredentialBoundary.beforeOpen = async () => {
                        if (++opens === 1) await release.promise;
                    };
                    beforeObservation = async path => {
                        observed.add(path);
                        if (observed.size === 1 && hold === 'observation') await release.promise;
                    };
                    let allOpened = false;
                    const recoveryRun = homeCloud.takeUpRunningTurns(sessionIds).then(() => { allOpened = true; });
                    try {
                        if (hold === 'open') {
                            await vi.waitFor(() => expect(opens).toBe(2), { timeout: 3_000 });
                            await vi.waitFor(() => expect(observed.size).toBe(1), { timeout: 16_000 });
                        } else {
                            await vi.waitFor(() => expect(observed.size).toBe(2), { timeout: 16_000 });
                            await vi.waitFor(() => expect(allOpened).toBe(true));
                        }
                        return allOpened;
                    } finally {
                        release.resolve();
                        await recoveryRun;
                        devinCredentialBoundary.beforeOpen = undefined;
                        beforeObservation = undefined;
                    }
                };
                expect(await startsWhileHeld('observation')).toBe(true);
                expect(await startsWhileHeld('open')).toBe(false);
                expect(await latest()).toEqual(sessionIds.map(() => ({ active: true, latestTurnStatus: 'in_progress' })));
                expect(submissions).toHaveLength(2);
                return;
            }
            const compatibility = evaluateAccountStoredContentSocketCompatibility(
                buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            ).evaluation;
            const createObservationSocket = (accountId = owner.id, authToken = token) => {
                const socket = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                    clientType: 'user-scoped', accountStoredContentCompatibility: compatibility,
                } }), { handshake: { auth: { token: authToken } } });
                registerSocketRpcHandlers({
                    userId: accountId, socket: socket as unknown as Socket, io: new Server(),
                    sessionPublisherPresence: presence, observeHomeCloudTranscript: homeCloud.observeAdmittedTranscript,
                    cancelHomeCloudTurn: homeCloud.cancelAdmittedTurn,
                });
                return socket;
            };
            let socket = createObservationSocket();
            const readTurns = async () => (await db.sessionTurn.findMany({ where: { sessionId }, orderBy: { startedAt: 'asc' },
                select: { status: true } })).map(turn => turn.status);
            if (modelGrant === 'send') {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed']), { timeout: 30_000 });
                expect(submissions).toEqual([{ prompt: 'first prompt', repos: ['owner/repo'] }]);
                let ownerTupleReads = 0;
                let pendingWriteStarted = false;
                const stopObserving = observeSqliteRequests({ before: request => {
                    if (request.model === 'SessionPendingMessage' && request.action === 'create') pendingWriteStarted = true;
                    if (!pendingWriteStarted && request.model === 'Session' && request.action === 'findUnique'
                        && selectsField(request, 'ownerMetadata') && selectsField(request, 'publisherGeneration')) {
                        ownerTupleReads++;
                    }
                } });
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'next prompt' }, await modelToken())
                    .finally(stopObserving);
                expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                // Admission projects placement and Send metadata together. The
                // Pending publisher's metadata read is still needed for delivery.
                expect(ownerTupleReads).toBe(1);
                const localId = sent.json().execution.result.localId as string;
                await vi.waitFor(async () => {
                    expect(submissions).toHaveLength(1);
                    expect(await db.sessionPendingMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId } },
                        select: { status: true, discardedReason: true },
                    })).toEqual({ status: 'discarded', discardedReason: 'model_not_granted' });
                }, { timeout: 10_000 });
                return;
            }
            const send = async (message: string) => expect((await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message }, headers)).json())
                .toMatchObject({ execution: { ok: true } });
            if ('control' in delivery) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                if (delivery.control === 'terminal stop') {
                    devinStops = true;
                    const terminal = { authorization: `Bearer ${await createAccountTokenForTests(owner.id, {
                        kind: 'terminal', authority: 'account_automation', signIn: 'new',
                    })}` };
                    expect((await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, terminal)).json())
                        .toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect((await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, terminal)).json())
                        .toMatchObject({ execution: { ok: false, errorCode: 'held_by_person' } });
                    expect((await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers)).json())
                        .toMatchObject({ execution: { ok: true } });
                } else if (delivery.control !== 'abort') {
                    const { agentState } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                    expect(JSON.parse(agentState.ciphertext ?? '{}')).toMatchObject({
                        capabilities: { explicitTurnCancellationSupported: delivery.control === 'capability' },
                    });
                } else {
                    devinStops = true;
                    const cancellation = `POST ${vendorPath}/${agent === 'droid' ? 'interrupt' : 'sleep'}`;
                    const abort = { method: `${sessionId}:abort`, params: { reason: 'user' } };
                    const outsiderToken = await createAccountTokenForTests(accountId, {
                        kind: 'account', authority: 'present_user', signIn: 'new',
                    });
                    const refuse = vi.fn();
                    await triggerSocketHandler(createObservationSocket(accountId, outsiderToken), SOCKET_RPC_EVENTS.CALL, abort, refuse);
                    expect(refuse).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
                    expect(requests).not.toContain(cancellation);

                    const acknowledge = vi.fn();
                    await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, abort, acknowledge);
                    expect(acknowledge).toHaveBeenCalledWith({ ok: true, result: { requested: true } });
                    expect(requests.filter(request => request === cancellation)).toHaveLength(1);
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['cancelled']), { timeout: 30_000 });
                    await vi.waitFor(async () => {
                        expect(await db.sessionMessage.count({ where: { sessionId, localId: { endsWith: ':turn_cancelled' } } })).toBe(1);
                    }, { timeout: 5000 });
                    await expect(db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true } }))
                        .resolves.toEqual({ active: true });

                    await send('next prompt');
                    await vi.waitFor(() => {
                        expect(requests).toContain(`POST ${agent === 'droid' ? droidExecute : `${vendorPath}/messages`}`);
                        expect(submissions[1]).toMatchObject(agent === 'droid' ? { prompt: 'next prompt' } : { message: 'next prompt' });
                    }, { timeout: 30_000 });
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['cancelled', 'in_progress']), { timeout: 30_000 });
                    expect(submissions).toHaveLength(2);
                }
                return;
            }
            const readWaiting = () => db.sessionPendingMessage.findMany({ where: { sessionId }, orderBy: { position: 'asc' },
                select: { deliveryState: true, deliveryBlockedReason: true } });
            const uncertain = { deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' };
            const refresh = async (observed: object = { status: 'observed' }) => {
                const result = vi.fn();
                await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, {
                    method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`, params: {},
                }, result);
                expect(result).toHaveBeenCalledExactlyOnceWith({ ok: true, result: observed });
            };
            if (droidAnswerSaveFails) {
                const readAnswers = () => db.sessionMessage.findMany({
                    where: { sessionId, localId: { startsWith: 'droid-reply-' } },
                    orderBy: { seq: 'asc' }, select: { localId: true, content: true, seq: true },
                });
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                await refresh();
                expect(droidMessageCursors.slice(0, 2)).toEqual([null, '1']);
                const keptAnswers = await readAnswers();
                expect(keptAnswers).toHaveLength(droidSaveThenRefused ? 1 : 0);
                if (droidSaveThenRefused) expect(JSON.stringify(keptAnswers[0].content)).toContain(keptDroidReply);
                await db.$executeRawUnsafe(`CREATE TRIGGER reject_droid_answer BEFORE INSERT ON "SessionMessage"
                    WHEN NEW."sessionId" = '${sessionId}' AND NEW."localId" = 'droid-reply-1'
                    BEGIN SELECT RAISE(ABORT, 'fixture Droid answer write failed'); END`);
                try {
                    const beforeRefusal = droidMessageCursors.length;
                    droidSays('Answer to the first prompt');
                    droidStatus = 'idle';
                    await refresh({ status: 'unavailable', code: 'target_unavailable' });
                    expect(droidMessageCursors.slice(beforeRefusal)).toEqual(['1']);
                    expect(await readAnswers()).toEqual(keptAnswers);
                    expect(await readTurns()).toEqual(['in_progress']);
                } finally {
                    await db.$executeRawUnsafe('DROP TRIGGER reject_droid_answer');
                }

                const firstStatus = droidSaveThenRefused ? 'failed' : 'completed';
                if (droidSaveThenRefused) {
                    droidHistoryStatus = 403;
                    const refusal = { status: 'unavailable', code: 'cloud_task_not_allowed' };
                    await refresh(refusal);
                    await refresh(refusal);
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['failed']));
                    expect(classifyCloudTurnFailure.mock.calls.slice(turnFailuresBefore).map(([event]) => event.diagnostic?.code))
                        .toEqual(['cloud_task_not_allowed']);
                    expect(await readAnswers()).toEqual(keptAnswers);
                } else {
                    droidHistoryStatus = 503;
                    await refresh({ status: 'unavailable', code: 'factory_cloud_http_503' });
                    expect(await readTurns()).toEqual(['in_progress']);
                    droidHistoryStatus = undefined;
                    const beforeRetry = droidMessageCursors.length;
                    await refresh();
                    expect(droidMessageCursors.slice(beforeRetry)).toEqual(['1']);
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed']), { timeout: 30_000 });
                }

                droidHistoryStatus = undefined;
                droidStatus = 'running';
                await send('next prompt');
                await vi.waitFor(async () => expect(await readTurns()).toEqual([firstStatus, 'in_progress']), { timeout: 30_000 });
                droidSays('Answer to the next prompt');
                droidStatus = 'idle';
                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toEqual([firstStatus, 'completed']), { timeout: 30_000 });
                await refresh();

                const answers = await readAnswers();
                expect(answers.map(answer => answer.localId)).toEqual([
                    ...(droidSaveThenRefused ? ['droid-reply-kept', 'droid-reply-1'] : ['droid-reply-1']),
                    'droid-reply-2',
                ]);
                expect(JSON.stringify(answers.at(-2)?.content)).toContain('Answer to the first prompt');
                if (droidSaveThenRefused) expect(answers[0]).toEqual(keptAnswers[0]);
                const nextAnswer = answers.at(-1)!;
                expect(JSON.stringify(nextAnswer.content)).toContain('Answer to the next prompt');
                const turns = await db.sessionTurn.findMany({
                    where: { sessionId, terminalAt: { not: null } }, orderBy: { startedAt: 'asc' },
                    select: { status: true, transcriptAnchorsJson: true },
                });
                const finalAnswerSeq = (turn: (typeof turns)[number]) =>
                    JSON.parse(turn.transcriptAnchorsJson ?? '{}').finalAssistantMessageSeq;
                if (!droidSaveThenRefused) expect(finalAnswerSeq(turns[0])).toBe(answers[0].seq);
                expect(finalAnswerSeq(turns[1])).toBe(nextAnswer.seq);
                expect(submissions).toMatchObject([{ prompt: 'first prompt' }, { prompt: 'next prompt' }]);
                return;
            }
            if (answerSaveFails) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                const readAnswers = () => db.sessionMessage.findMany({
                    where: { sessionId, localId: 'reply-0' }, select: { content: true },
                });
                const readPullRequest = () => db.sessionMessage.findUnique({
                    where: { sessionId_localId: {
                        sessionId, localId: 'devin-result:' + createHash('sha256').update(`<${retryPullRequestUrl}>`).digest('hex'),
                    } },
                    select: { content: true },
                });
                const rejectedReply = devinSaveThenRefused ? 'reply-0-1' : 'reply-0';
                await db.$executeRawUnsafe(`CREATE TRIGGER reject_devin_answer BEFORE INSERT ON "SessionMessage"
                    WHEN NEW."sessionId" = '${sessionId}' AND NEW."localId" = '${rejectedReply}'
                    BEGIN SELECT RAISE(ABORT, 'fixture Devin answer write failed'); END`);
                try {
                    devinSays('Answer to the first prompt');
                    if (devinSaveThenRefused) devinSays('The extended answer');
                    devinState = { status: 'running', status_detail: 'finished' };
                    await refresh({ status: 'unavailable', code: 'target_unavailable' });
                    expect(await readTurns()).toEqual(['in_progress']);
                    expect(await readAnswers()).toHaveLength(devinSaveThenRefused ? 1 : 0);
                    expect(await readPullRequest()).toBeNull();
                    expect(submissions).toEqual([{ prompt: 'first prompt', repos: ['owner/repo'] }]);
                } finally {
                    await db.$executeRawUnsafe('DROP TRIGGER reject_devin_answer');
                }

                if (devinSaveThenRefused) {
                    const kept = await readAnswers();
                    historyRefusal = 403;
                    await refresh({ status: 'unavailable', code: 'cloud_task_not_allowed' });
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['failed']));
                    expect(classifyCloudTurnFailure.mock.calls.slice(turnFailuresBefore).map(([event]) => event.diagnostic?.code))
                        .toEqual(['cloud_task_not_allowed']);
                    expect(await readAnswers()).toEqual(kept);

                    historyRefusal = undefined;
                    devinState = { status: 'running', status_detail: 'working' };
                    await send('next prompt');
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['failed', 'in_progress']));
                    devinSays('Answer to the next prompt');
                    devinState = { status: 'running', status_detail: 'finished' };
                    await refresh();
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['failed', 'completed']));
                    const next = await db.sessionMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId: 'reply-1' } }, select: { content: true },
                    });
                    expect(JSON.stringify(next)).toContain('Answer to the next prompt');
                    expect(await readAnswers()).toEqual(kept);
                    return;
                }

                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed']), { timeout: 30_000 });
                await refresh();
                const answers = await readAnswers();
                expect(answers).toHaveLength(1);
                expect(JSON.stringify(answers[0].content)).toContain('Answer to the first prompt');
                expect(JSON.stringify(await readPullRequest())).toContain(retryPullRequestUrl);
                expect(submissions).toEqual([{ prompt: 'first prompt', repos: ['owner/repo'] }]);
                return;
            }
            if (replyCase) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                devinSays('Answer to the first prompt');
                devinState = { status: 'running', status_detail: 'finished' };
                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed']), { timeout: 30_000 });
                devinPostState = { status: 'running', status_detail: 'working' };
                const localId = randomUUID();
                const reply = { mode: 'wait' } as const;
                const admission = buildTrustedHostSessionInputAdmissionV1('cli');
                const sent = await app.inject({
                    method: 'POST', url: `/v2/sessions/${sessionId}/pending`,
                    headers: { ...headers, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { localId, messageRole: 'user', reply,
                        content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
                            text: 'Wait for this reply',
                            admission: { ...admission, request: { ...admission.request, replyIntent: reply } },
                        }) } },
                });
                expect(sent.json(), sent.body).toMatchObject({ didWrite: true, pending: { localId } });
                await vi.waitFor(async () => {
                    const queued = await db.sessionPendingMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId } },
                        select: { status: true, deliveryState: true, discardedReason: true, deliveryBlockedReason: true },
                    });
                    expect(await readTurns(), JSON.stringify({ queued, hostFailures, requests })).toEqual(['completed', 'in_progress']);
                }, { timeout: 5_000 });

                if (replyCase === 'last answer') devinSays('An initial answer');
                if (replyCase !== 'no answer') devinSays('The final answer to the waited input');
                const answerLocalId = replyCase === 'last answer' ? 'reply-1-1' : 'reply-1';
                const readAnswer = () => db.sessionMessage.findUnique({
                    where: { sessionId_localId: { sessionId, localId: answerLocalId } },
                    select: { id: true, content: true },
                });
                if (replyCase === 'earlier read' || replyCase === 'after restart') {
                    await refresh();
                    expect(await readAnswer()).not.toBeNull();
                    expect(await readTurns()).toEqual(['completed', 'in_progress']);
                }
                if (replyCase === 'after restart') {
                    await restartHomeCloud();
                    socket = createObservationSocket();
                    await homeCloud.takeUpRunningTurns([sessionId]);
                }
                if (replyCase === 'external exchange') vendorExchangeAfter = 1;
                devinState = { status: 'running', status_detail: 'finished' };
                await refresh();
                const settled = await app.inject({
                    method: 'GET', url: `/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(localId)}/reply?wait=settled`, headers,
                });
                if (replyCase === 'no answer') {
                    expect(settled.json(), settled.body).toMatchObject({ reply: { status: 'available', progress: { outcome: { kind: 'failed' } } } });
                } else {
                    const answer = await readAnswer();
                    expect(JSON.stringify(answer?.content)).toContain('The final answer to the waited input');
                    expect(settled.json(), settled.body).toMatchObject({
                        reply: { status: 'available', progress: { outcome: { kind: 'answer', result: { sessionId, messageId: answer?.id } } } },
                    });
                }
                expect(submissions).toHaveLength(2);
                return;
            }
            const texts = () => submissions.map(body => Object.values(body as Record<string, unknown>)[0]);
            const droidPrompts = () => submissions.map(body => (body as { prompt?: unknown }).prompt);
            if (heldStop) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                await refresh();
                const cancelRequests = () => requests.filter(request => request === `POST ${vendorPath}/interrupt`);
                const expectStopped = (response: Awaited<ReturnType<typeof stop>>) =>
                    expect(response.json(), response.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                if (heldStop === 'two clients') {
                    const otherHeaders = { authorization: `Bearer ${await createAccountTokenForTests(owner.id, {
                        kind: 'account', authority: 'present_user', signIn: 'new',
                    })}` };
                    const secondAdmitted = Promise.withResolvers<void>();
                    const stopPublisher = app.stopHomeCloudPublisher;
                    let admitted = 0;
                    app.stopHomeCloudPublisher = input => {
                        const stopping = stopPublisher(input);
                        if (++admitted === 2) secondAdmitted.resolve();
                        return stopping;
                    };
                    // Hold Home retirement after Factory has received the first interrupt.
                    const pause = pauseSqliteRequest(request => cancelRequests().length === 1
                        && request.model === 'Session' && request.action === 'findUnique'
                        && selectsField(request, 'ownerMetadata') && selectsField(request, 'publisherGeneration'));
                    const first = stop();
                    let second: ReturnType<typeof stop> | undefined;
                    try {
                        await pause.reached;
                        second = invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, otherHeaders);
                        await secondAdmitted.promise;
                        pause.release();
                        const results = await Promise.all([first, second]);
                        expect(cancelRequests()).toHaveLength(1);
                        results.forEach(expectStopped);
                        expect(stopAndSendOrder).toEqual([]);
                    } finally {
                        pause.restore();
                        releaseVendorStop.resolve();
                        app.stopHomeCloudPublisher = stopPublisher;
                        await Promise.allSettled([first, second]);
                    }
                    return;
                }
                const resumedAnswer = 'Answer to the resumed message';
                const readMessages = () => db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                const stopping = stop();
                try {
                    await vi.waitFor(() => expect(cancelRequests()).toHaveLength(1));
                    expectStopped(await stopping);
                    await expect(db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true } }))
                        .resolves.toEqual({ active: false });
                    releaseVendorStop.resolve();
                    await vi.waitFor(() => expect(stopAndSendOrder).toContain('cancel accepted'));
                    const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers);
                    expect(reopened.json(), reopened.body).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'next prompt' }, headers);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted', localId: expect.any(String) } } });
                    const localId = sent.json().execution.result.localId as string;
                    await refresh();
                    expect(droidPrompts()).toEqual(['first prompt']);
                    expect(await db.sessionPendingMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId } },
                    })).not.toBeNull();
                } finally {
                    releaseVendorStop.resolve();
                    await stopping;
                }
                droidSays('Factory finished the first answer');
                droidStatus = 'idle';
                await refresh();
                await vi.waitFor(() => expect(droidPrompts()).toEqual(['first prompt', 'next prompt']), { timeout: 30_000 });
                expect(stopAndSendOrder).toEqual(['cancel accepted', 'idle observed', 'send']);
                droidStatus = 'idle';
                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed', 'completed']), { timeout: 30_000 });
                const messages = (await readMessages()).map(({ content }) => JSON.stringify(content));
                expect(messages.filter(content => content.includes('Factory finished the first answer'))).toHaveLength(1);
                expect(messages.filter(content => content.includes(resumedAnswer))).toHaveLength(1);
                expect(droidPrompts()).toEqual(['first prompt', 'next prompt']);
                return;
            }
            if ('concurrentRename' in delivery) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                await refresh();
                const identity = { sessionId, ownerAccountId: owner.id };
                const { runningTurnId } = await readAdmittedHomeCloudOwnerMetadata(identity);
                expect(runningTurnId).not.toBeNull();
                const newTitle = 'Renamed on another device';
                const vendorStop = `POST ${vendorPath}/sleep`;
                let renameStarted = false;
                let renameResult: unknown;
                // Complete a real rename after Home reads the old tuple for the accepted Stop.
                const unobserve = observeSqliteRequests({ after: async request => {
                    if (renameStarted || !requests.includes(vendorStop) || request.model !== 'Session'
                        || request.action !== 'findUnique' || !selectsField(request, 'publisherGeneration')
                        || !selectsField(request, 'ownerMetadata')) return;
                    renameStarted = true;
                    const current = await readAdmittedHomeCloudOwnerMetadata(identity);
                    const renamed = await app.inject({
                        method: 'PATCH', url: `/v2/sessions/${sessionId}`,
                        headers: { ...headers, ...currentAccountStoredContentCompatibilityHeaders },
                        payload: {
                            mode: 'owner', metadataLayoutVersion: 1,
                            expectedOwnerMetadata: current.ownerEnvelope, ownerMetadata: current.ownerEnvelope,
                            sharedMetadata: { ...current.sharedMetadata, ciphertext: JSON.stringify({
                                ...current.admittedSharedMetadata, summary: { text: newTitle, updatedAt: Date.now() },
                            }) },
                            agentState: current.agentState,
                        },
                    });
                    renameResult = renamed.json();
                } });
                try {
                    const stopped = await stop();
                    expect(renameResult).toMatchObject({ success: true });
                    expect(requests.filter(request => request === vendorStop)).toHaveLength(1);
                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    const current = await readAdmittedHomeCloudOwnerMetadata(identity);
                    expect(current.active).toBe(false);
                    expect(current.ownerEnvelope.v.runtime?.cloudStopAcceptedTurnId).toBe(runningTurnId);
                    expect(current.admittedSharedMetadata.summary?.text).toBe(newTitle);
                } finally {
                    unobserve();
                }
                return;
            }
            if ('stopReopen' in delivery) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                await refresh();
                expect((await stop()).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                await expect(db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true } }))
                    .resolves.toEqual({ active: false });
                expect(await readTurns()).toEqual(['in_progress']);
                expect(requests).toContain(`POST ${vendorPath}/${agent === 'devin' ? 'sleep' : 'interrupt'}`);

                if (stopReopen === 'late reply') devinSays('answer after Stop');
                if (stopReopen !== 'refused') {
                    devinState = { status: 'suspended', status_detail: 'user_request' };
                    droidStatus = 'idle';
                }
                const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers);
                expect(reopened.json()).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                await refresh();
                if (stopReopen === 'refused') {
                    expect(await readTurns()).toEqual(['in_progress']);
                    devinState = { status: 'error' };
                    await refresh();
                }
                expect(await readTurns()).toEqual([delivery.finalTurn]);
                if (stopReopen === 'late reply') {
                    const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                    expect(JSON.stringify(messages)).toContain('answer after Stop');
                }
                devinPostState = { status: 'claimed' };
                droidStatus = 'running';
                await send('next prompt');
                await vi.waitFor(async () => expect(await readTurns()).toEqual([delivery.finalTurn, 'in_progress']), { timeout: 30_000 });
                expect(agent === 'devin' ? texts() : droidPrompts()).toEqual(['first prompt', 'next prompt']);
                return;
            }
            if (restartingDroid) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                expect(submissions).toHaveLength(1);
                await restartHomeCloud(() => {
                    if (homeRestart === 'droid_without_answer') {
                        droidStatus = 'idle';
                    }
                });
                await expect(db.session.findUnique({ where: { id: sessionId }, select: { active: true, latestTurnStatus: true } }))
                    .resolves.toEqual({ active: false, latestTurnStatus: 'in_progress' });
                socket = createObservationSocket();
                await homeCloud.takeUpRunningTurns([sessionId]);
                await vi.waitFor(async () => expect(await db.session.findUnique({ where: { id: sessionId }, select: { active: true } }))
                    .toEqual({ active: true }), { timeout: 30_000 });

                if (homeRestart === 'droid_stop') {
                    expect((await stop()).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['cancelled']), { timeout: 30_000 });
                    expect(requests.filter(request => request === `POST ${vendorPath}/interrupt`)).toHaveLength(1);
                    expect(submissions).toHaveLength(1);
                    return;
                }

                await refresh();
                if (homeRestart === 'droid_without_answer') {
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['failed']), { timeout: 30_000 });
                    const failed = await db.sessionTurn.findFirstOrThrow({ where: { sessionId }, select: { lastRuntimeIssueJson: true } });
                    expect(JSON.parse(failed.lastRuntimeIssueJson ?? '{}')).toMatchObject({
                        code: 'empty_provider_response',
                    });
                    expect(submissions).toHaveLength(1);
                    return;
                }

                expect(await readTurns()).toEqual(['in_progress']);
                droidSays('The recovered Droid answer is complete.');
                droidStatus = 'idle';
                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed']), { timeout: 30_000 });
                const recovered = (await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } }))
                    .filter(({ content }) => JSON.stringify(content).includes(JSON.stringify('The recovered Droid answer is complete.')));
                expect(recovered).toHaveLength(1);
                expect(submissions).toHaveLength(1);

                droidStatus = 'running';
                await send('next prompt');
                await vi.waitFor(() => expect(droidPrompts()).toEqual(['first prompt', 'next prompt']), { timeout: 30_000 });
                droidSays('The next Droid answer is complete.');
                droidStatus = 'idle';
                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed', 'completed']), { timeout: 30_000 });
                const recoveredAndNext = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                expect(recoveredAndNext.filter(({ content }) => JSON.stringify(content)
                    .includes(JSON.stringify('The recovered Droid answer is complete.')))).toHaveLength(1);
                expect(recoveredAndNext.filter(({ content }) => JSON.stringify(content)
                    .includes(JSON.stringify('The next Droid answer is complete.')))).toHaveLength(1);
                expect(submissions).toHaveLength(2);
                return;
            }
            if (restartingDevin) {
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                expect(submissions).toHaveLength(1);
                await restartHomeCloud(async () => {
                    if (devinCompletedBeforeTakeUp) {
                        devinSays('The recovered Devin answer is complete.');
                        devinState = { status: 'running', status_detail: 'finished' };
                    }
                });
                const readStatus = () => db.session.findUniqueOrThrow({ where: { id: sessionId },
                    select: { active: true, latestTurnStatus: true, latestReadyEventSeq: true, publisherGeneration: true } });
                const inactive = await readStatus();
                expect(inactive).toMatchObject({ active: false, latestTurnStatus: 'in_progress' });
                socket = createObservationSocket();
                const reopen = () => invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers);
                if (restartEntry === 'open') {
                    expect((await reopen()).json()).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                    await homeCloud.takeUpRunningTurns([sessionId]);
                } else if (restartEntry === 'send') {
                    await send('next prompt');
                } else if (restartEntry === 'race') {
                    await Promise.all([reopen(), homeCloud.takeUpRunningTurns([sessionId])]);
                } else {
                    await homeCloud.takeUpRunningTurns([sessionId]);
                }
                await vi.waitFor(async () => expect(await db.session.findUnique({ where: { id: sessionId }, select: { active: true } }))
                    .toEqual({ active: true }), { timeout: 30_000 });
                if (!restartEntry) await refresh();
                let turnsAtFollowUp: string[] | undefined;
                if (restartEntry) {
                    expect(await readStatus()).toEqual({
                        active: true, latestTurnStatus: 'in_progress', latestReadyEventSeq: null,
                        publisherGeneration: inactive.publisherGeneration + 1n,
                    });
                    expect(submissions).toHaveLength(1);
                    beforeFollowUp = async () => { turnsAtFollowUp = await readTurns(); };
                }
                if (!devinCompletedBeforeTakeUp) {
                    expect(await readTurns()).toEqual(['in_progress']);
                    if (restartEntry === 'send') devinPostState = { status: 'claimed' };
                    devinSays('The recovered Devin answer is complete.');
                    devinState = { status: 'running', status_detail: 'finished' };
                    if (!restartEntry) await refresh();
                }
                await vi.waitFor(async () => expect((await readTurns())[0]).toBe('completed'), { timeout: 30_000 });
                const recovered = (await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } }))
                    .filter(({ content }) => JSON.stringify(content).includes(JSON.stringify('The recovered Devin answer is complete.')));
                expect(recovered).toHaveLength(1);
                if (restartEntry !== 'send') {
                    expect(submissions).toHaveLength(1);
                    devinState = { status: 'suspended', status_detail: 'inactivity' };
                    devinPostState = { status: 'claimed' };
                    await send('next prompt');
                }
                await vi.waitFor(() => expect(texts()).toEqual(['first prompt', 'next prompt']), { timeout: 30_000 });
                if (restartEntry) expect(turnsAtFollowUp?.[0]).toBe('completed');
                devinSays('The next Devin answer is complete.');
                devinState = { status: 'running', status_detail: 'waiting_for_user' };
                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed', 'completed']), { timeout: 30_000 });
                const recoveredAndNext = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                expect(recoveredAndNext.filter(({ content }) => JSON.stringify(content)
                    .includes(JSON.stringify('The recovered Devin answer is complete.')))).toHaveLength(1);
                expect(recoveredAndNext.filter(({ content }) => JSON.stringify(content)
                    .includes(JSON.stringify('The next Devin answer is complete.')))).toHaveLength(1);
                expect(submissions).toHaveLength(2);
                return;
            }
            if (sendThrows) {
                await vi.waitFor(async () => expect(await readWaiting()).toEqual([uncertain]), { timeout: 30_000 });
                await send('throws as well');
                await vi.waitFor(async () => expect(await readWaiting()).toEqual([uncertain, uncertain]), { timeout: 30_000 });
                devinCredentialBoundary.sendThrows = false;
                await send('goes out');
                await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                expect(texts()).toEqual(['goes out']);
                expect(await readWaiting()).toEqual([uncertain, uncertain]);
                return;
            }
            if (startAnswer) {
                if ('historyRefusal' in startAnswer) {
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['in_progress']), { timeout: 30_000 });
                    if ('errorCode' in startAnswer) {
                        await refresh({ status: 'unavailable', code: startAnswer.errorCode });
                    } else {
                        await refresh({ status: 'unavailable', code: expect.any(String) });
                        expect(await readTurns()).toEqual(['in_progress']);
                        expect(submissions).toHaveLength(1);
                        historyRefusal = undefined;
                        await refresh();
                    }
                }
                const firstTurn = await vi.waitFor(async () => {
                    const turn = await db.sessionTurn.findFirstOrThrow({ where: { sessionId } });
                    expect(turn.status).not.toBe('in_progress');
                    return turn;
                }, { timeout: 30_000 });
                expect(firstTurn.status, firstTurn.lastRuntimeIssueJson ?? undefined).toBe(startAnswer.turn);
                if ('reply' in startAnswer) {
                    const { finalAssistantMessageSeq } = JSON.parse(firstTurn.transcriptAnchorsJson ?? '{}');
                    expect(finalAssistantMessageSeq).toEqual(expect.any(Number));
                    const reply = await db.sessionMessage.findFirstOrThrow({
                        where: { sessionId, seq: finalAssistantMessageSeq, messageRole: 'agent' }, select: { content: true },
                    });
                    expect(JSON.stringify(reply.content)).toContain(JSON.stringify(startAnswer.reply));
                    const reads = requests.filter(request => request === `GET ${vendorPath}/messages`);
                    if ('historyRefusal' in startAnswer) expect(reads.length).toBeGreaterThanOrEqual(2);
                    else expect(reads).toHaveLength(1);
                } else if (!('historyRefusal' in startAnswer)) {
                    expect(JSON.parse(firstTurn.lastRuntimeIssueJson ?? '{}')).toMatchObject({ code: startAnswer.errorCode });
                }
                if ('historyRefusal' in startAnswer && 'errorCode' in startAnswer) {
                    const expectFailureOnce = async () => {
                        expect(await readTurns()).toEqual(['failed']);
                        expect(classifyCloudTurnFailure.mock.calls.slice(turnFailuresBefore).map(([event]) => event.diagnostic?.code))
                            .toEqual([startAnswer.errorCode]);
                    };
                    await vi.waitFor(expectFailureOnce, { timeout: 30_000 });
                    expect(submissions).toHaveLength(1);
                    expect(requests.filter(request => request === `GET ${vendorPath}/messages`)).toHaveLength(1);
                    historyRefusal = undefined;
                    if (startAnswer.answer.status === 'exit' && startAnswer.historyRefusal === 404) {
                        await restartHomeCloud();
                        socket = createObservationSocket();
                        expect((await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers)).json())
                            .toMatchObject({ execution: { ok: true } });
                        await expectFailureOnce();
                    }
                    devinState = { status: 'running', status_detail: 'working' };
                    await send('second prompt');
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['failed', 'in_progress']), { timeout: 30_000 });
                    devinSays('Answer to the next message');
                    devinState = { status: 'running', status_detail: 'finished' };
                    await refresh();
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['failed', 'completed']), { timeout: 30_000 });
                    expect(texts()).toEqual(['first prompt', 'second prompt']);
                    return;
                }
                if (startAnswer.ends === 'exited without a reply' || 'historyRefusal' in startAnswer) return;
                await vi.waitFor(async () => expect(await readWaiting()).toEqual([]), { timeout: 30_000 });
                await send('second prompt');
                await vi.waitFor(() => expect(texts()).toEqual(['first prompt', 'second prompt']), { timeout: 30_000 });
                if (startAnswer.ends === 'finished') {
                    // Finished is still the first turn's state, so it can't end the second one.
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed', 'in_progress']), { timeout: 30_000 });
                    await refresh();
                    expect(await readTurns()).toEqual(['completed', 'in_progress']);
                    devinSays('answer to the second prompt');
                    await refresh();
                    await vi.waitFor(async () => expect(await readTurns()).toEqual(['completed', 'completed']), { timeout: 30_000 });
                    await vi.waitFor(async () => expect(await readWaiting()).toEqual([]), { timeout: 30_000 });
                } else {
                    // Nothing tells whether a Devin Session that had ended took this message.
                    await vi.waitFor(async () => expect(await readWaiting()).toEqual([uncertain]), { timeout: 30_000 });
                    expect(await readTurns()).toEqual([startAnswer.turn]);
                }
                devinState = { status: 'running', status_detail: 'working' };
                await send('third prompt');
                await vi.waitFor(async () => expect((await readTurns()).at(-1)).toBe('in_progress'), { timeout: 30_000 });
                expect(texts()).toEqual(['first prompt', 'second prompt', 'third prompt']);
                if (startAnswer.ends !== 'finished') return;
                // Nobody looks from here on: Home reads Devin by itself while a turn runs.
                await send('fourth prompt');
                devinSays('answer to the third prompt');
                devinState = { status: 'running', status_detail: 'waiting_for_user' };
                await vi.waitFor(() => expect(texts().at(-1)).toBe('fourth prompt'), { timeout: 30_000 });
                expect((await readTurns()).at(-2)).toBe('completed');
                const readReady = async () => (await db.sessionMessage.findMany({ where: { sessionId, messageRole: 'event' }, select: { seq: true, content: true } }))
                    .filter(({ content }) => JSON.stringify(content).includes('"type":"ready"'));
                const readyBefore = (await readReady()).length;
                devinSays('answer to the fourth prompt');
                await vi.waitFor(async () => expect((await readTurns()).at(-1)).toBe('completed'), { timeout: 30_000 });
                const stored = JSON.stringify(await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } }));
                expect(stored).toContain('answer to the fourth prompt');
                expect(stored).not.toContain('Devin reported');
                expect(stored).not.toContain('ACUs consumed');
                await vi.waitFor(async () => expect(await readReady()).toHaveLength(readyBefore + 1), { timeout: 30_000 });
                expect(await db.session.findUnique({ where: { id: sessionId }, select: { latestReadyEventSeq: true } }))
                    .toEqual({ latestReadyEventSeq: (await readReady()).at(-1)?.seq });
                // Neither a finished turn nor a stopped Session is read again.
                devinState = { status: 'running', status_detail: 'working' };
                const reads = () => requests.filter(request => request === `GET ${vendorPath}`).length;
                const readsAfterEnd = reads();
                await new Promise(resolve => setTimeout(resolve, 11_000));
                expect(reads()).toBe(readsAfterEnd);
                await send('fifth prompt');
                await vi.waitFor(() => expect(texts().at(-1)).toBe('fifth prompt'), { timeout: 30_000 });
                await vi.waitFor(() => expect(reads()).toBeGreaterThan(readsAfterEnd), { timeout: 30_000 });
                // While Devin can't be reached the turn says so, until Devin answers again, also without anything new.
                const readProgress = async () => (JSON.parse((await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { metadata: true } })).metadata) as
                    { sessionTurnProgressV1?: unknown }).sessionTurnProgressV1;
                const noAnswer = { status: 'unavailable', code: 'devin_rest_request_rejected' };
                devinAnswers = false;
                await refresh(noAnswer);
                await vi.waitFor(async () => expect(await readProgress()).toMatchObject({ phase: 'retrying', reason: 'server_error' }), { timeout: 10_000 });
                expect((await readTurns()).at(-1)).toBe('in_progress');
                devinAnswers = true;
                await refresh();
                await vi.waitFor(async () => expect(await readProgress()).toBeUndefined(), { timeout: 10_000 });
                devinAnswers = false;
                await refresh(noAnswer);
                await vi.waitFor(async () => expect(await readProgress()).toBeDefined(), { timeout: 10_000 });
                expect((await stop()).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                await vi.waitFor(async () => expect(await readProgress()).toBeUndefined(), { timeout: 10_000 });
                devinAnswers = true;
                const readsAfterStop = reads();
                await new Promise(resolve => setTimeout(resolve, 21_000));
                expect(reads()).toBe(readsAfterStop);
                // Each answered turn is announced once: a stopped one never, and reopening announces nothing again.
                expect((await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers)).json()).toMatchObject({ execution: { ok: true } });
                await refresh();
                const announced = (await readReady()).map(({ content }) => JSON.stringify(content).match(/"completedTurnId":"([^"]+)"/)?.[1]);
                expect(announced).toHaveLength(readyBefore + 1);
                expect(new Set(announced).size).toBe(announced.length);

                // A turn that still runs when Home restarts is read on, for whoever sent it and only while they may write here.
                const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
                const guestToken = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                // Devin only runs without asking, so its guest needs the right to approve.
                const share = { sessionId, principalKind: 'account', createdByAccountId: owner.id, accountId: guest.id,
                    accessLevel: 'edit' as const, canApprovePermissions: true };
                await db.sessionGrant.create({ data: share });
                const restart = async () => {
                    const ended = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'lifecycle_control' }, headers);
                    expect(ended.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    const readsAtEnd = reads();
                    await homeCloud.takeUpRunningTurns();
                    return readsAtEnd;
                };
                const readSession = () => db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true, latestTurnStatus: true } });
                const turnsBefore = (await readTurns()).length;
                devinState = { status: 'running', status_detail: 'working' };
                expect((await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'sixth prompt' }, { authorization: `Bearer ${guestToken}` })).json()).toMatchObject({ execution: { ok: true } });
                await refresh();
                // Devin declined Stop. The reopened publisher waits for the fifth turn before sending the guest's message.
                expect(await readSession()).toEqual({ active: true, latestTurnStatus: 'in_progress' });
                expect(await readWaiting()).toEqual([{ deliveryState: null, deliveryBlockedReason: null }]);
                expect(texts().at(-1)).toBe('fifth prompt');
                devinSays('answer to the fifth prompt');
                devinState = { status: 'running', status_detail: 'waiting_for_user' };
                devinPostState = { status: 'running', status_detail: 'working' };
                await refresh();
                await vi.waitFor(async () => expect(await readTurns()).toHaveLength(turnsBefore + 1), { timeout: 30_000 });
                expect((await readTurns()).slice(-2)).toEqual(['completed', 'in_progress']);
                expect(texts()).toHaveLength(turnsBefore + 1);
                expect(texts().at(-1)).toBe('sixth prompt');

                const readStart = () => db.sessionTurn.findFirstOrThrow({ where: { sessionId }, orderBy: { startedAt: 'desc' },
                    select: { turnId: true, agentTurnId: true, initiator: true, startedAt: true, usageActorAccountId: true } });
                const start = await readStart();
                await db.sessionGrant.deleteMany({ where: { sessionId } });
                await restart();
                expect(await readSession()).toEqual({ active: false, latestTurnStatus: 'in_progress' });
                await db.sessionGrant.create({ data: share });
                await homeCloud.takeUpRunningTurns([randomUUID()]);
                expect(await readSession()).toEqual({ active: false, latestTurnStatus: 'in_progress' });

                // What the person sends meanwhile waits for that turn.
                await homeCloud.takeUpRunningTurns([sessionId]);
                expect(await readSession()).toEqual({ active: true, latestTurnStatus: 'in_progress' });
                expect(await readStart()).toEqual(start);
                await send('seventh prompt');
                const readsAfterRestart = await restart();
                await homeCloud.takeUpRunningTurns();
                await vi.waitFor(() => expect(reads()).toBeGreaterThan(readsAfterRestart), { timeout: 30_000 });
                expect(texts().at(-1)).toBe('sixth prompt');
                expect(await readTurns()).toHaveLength(turnsBefore + 1);
                devinSays('answer to the sixth prompt');
                devinState = { status: 'running', status_detail: 'waiting_for_user' };
                await vi.waitFor(() => expect(texts().at(-1)).toBe('seventh prompt'), { timeout: 60_000 });
                expect((await readTurns()).at(-2)).toBe('completed');
                expect(JSON.stringify(await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } })))
                    .toContain('answer to the sixth prompt');

                // A follow-up starts while Devin still reports the end of the turn before. Home restarts in that moment.
                devinSays('answer to the seventh prompt');
                await vi.waitFor(async () => expect((await readTurns()).at(-1)).toBe('completed'), { timeout: 60_000 });
                devinState = { status: 'running', status_detail: 'finished' };
                await new Promise(resolve => setTimeout(resolve, 2_000));
                await send('eighth prompt');
                await vi.waitFor(() => expect(texts().at(-1)).toBe('eighth prompt'), { timeout: 30_000 });
                await vi.waitFor(async () => expect((await readTurns()).at(-1)).toBe('in_progress'), { timeout: 30_000 });
                await restart();
                await homeCloud.takeUpRunningTurns();
                await refresh();
                expect((await readTurns()).at(-1)).toBe('in_progress');
                devinState = { status: 'running', status_detail: 'working' };
                await refresh();
                expect((await readTurns()).at(-1)).toBe('in_progress');
                devinSays('answer to the eighth prompt');
                devinState = { status: 'running', status_detail: 'finished' };
                await vi.waitFor(async () => expect((await readTurns()).at(-1)).toBe('completed'), { timeout: 60_000 });
                expect((await stop()).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                expect((await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers)).json()).toMatchObject({ execution: { ok: true } });
                await refresh();
                expect((await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } }))
                    .filter(({ content }) => JSON.stringify(content).includes('answer to the eighth prompt'))).toHaveLength(1);

                // Stop reaches Devin. When Devin refuses it, the Session still closes and says so.
                const unconfirmedStops = async () => (await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } }))
                    .filter(({ content }) => JSON.stringify(content).includes('Devin did not confirm the Stop')).length;
                for (const [prompt, confirmed] of [['ninth prompt', false], ['tenth prompt', true]] as const) {
                    if (confirmed) {
                        expect((await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers)).json()).toMatchObject({ execution: { ok: true } });
                        devinSays('answer to the ninth prompt');
                        devinState = { status: 'running', status_detail: 'waiting_for_user' };
                        devinPostState = { status: 'running', status_detail: 'working' };
                        await refresh();
                    }
                    devinStops = confirmed;
                    const turnsBeforeStop = (await readTurns()).length;
                    await send(prompt);
                    await vi.waitFor(() => expect(texts().at(-1)).toBe(prompt), { timeout: 30_000 });
                    await vi.waitFor(async () => expect((await readTurns()).slice(turnsBeforeStop)).toEqual(['in_progress']), { timeout: 30_000 });
                    if (confirmed) expect((await readTurns()).at(-2)).toBe('completed');
                    const unconfirmedBefore = await unconfirmedStops();
                    const sleepsBefore = requests.filter(request => request === `POST ${vendorPath}/sleep`).length;
                    expect((await stop()).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect(requests.filter(request => request === `POST ${vendorPath}/sleep`)).toHaveLength(sleepsBefore + 1);
                    // Only Devin ends a turn: unconfirmed, it may still work on it.
                    expect((await readTurns()).at(-1)).toBe(confirmed ? 'cancelled' : 'in_progress');
                    expect(await unconfirmedStops()).toBe(unconfirmedBefore + (confirmed ? 0 : 1));
                }

                // A stopped Session stays stopped.
                await homeCloud.takeUpRunningTurns();
                expect((await readSession()).active).toBe(false);
                return;
            }
            const observe = async (count: number) => {
                await vi.waitFor(async () => {
                    const turns = await db.sessionTurn.findMany({ where: { sessionId }, select: { status: true } });
                    expect(turns, JSON.stringify({ requests, hostFailures, diagnosticCodes }))
                        .toHaveLength(count);
                    expect(turns.some(turn => turn.status === 'in_progress')).toBe(true);
                }, { timeout: 30_000 });
                const result = vi.fn();
                await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, {
                    method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`,
                    params: {},
                }, result);
                expect(result).toHaveBeenCalledExactlyOnceWith({ ok: true, result: { status: 'observed' } });
                await vi.waitFor(async () => {
                    const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                    const text = JSON.stringify(messages);
                    expect(text.includes(`reply from ${agent} ${count}`), JSON.stringify({ requests, hostFailures, diagnosticCodes })).toBe(true);
                    expect(text.includes(canary) || text.includes(rotated)).toBe(false);
                }, { timeout: 30_000 });
            };
            await observe(1);
            expect((await stop()).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
            await expect(db.session.findUnique({ where: { id: sessionId }, select: { active: true } })).resolves.toEqual({ active: false });
            if (refusal === 'reopen') devinCredentialBoundary.refusal = 'refresh';
            const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, headers);
            if (refusal === 'reopen') {
                expect(submissions).toHaveLength(1);
                await expect(db.session.findUnique({ where: { id: sessionId }, select: { active: true } })).resolves.toEqual({ active: false });
                assertCredentialRefusal(reopened);
                return;
            }
            expect(reopened.json()).toMatchObject({ execution: { ok: true } });
            const replacement = await app.inject({
                method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], headers,
                payload: {
                    resourceId: tokenResourceId, expectedRevision: 1, displayName: 'Manual Cloud credential', kind: 'token',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Manual Cloud credential', kind: 'token', value: rotated } },
                },
            });
            expect(replacement.statusCode, replacement.json()?.error ?? '').toBe(200);
            currentCanary = rotated;
            expect((await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'different on reopen' }, headers)).json())
                .toMatchObject({ execution: { ok: true } });
            await observe(2);
            // A Home restart ends the runtime without anybody stopping the Session. The next message starts it again.
            const ended = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'lifecycle_control' }, headers);
            expect(ended.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
            if (agent === 'devin') {
                // The old answer finishes at the vendor while Home is inactive.
                devinState = { status: 'exit', status_detail: 'finished' };
                devinPostState = { status: 'claimed' };
            }
            expect((await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'different on reopen' }, headers)).json())
                .toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
            await vi.waitFor(() => expect(submissions, JSON.stringify({ requests, hostFailures, diagnosticCodes })).toHaveLength(3), { timeout: 30_000 });
            await observe(3);
            expect(usesExpectedCredential).toBe(true);
            // The person sent these, so the App shows them as their own messages.
            const sent = await db.sessionMessage.findMany({ where: { sessionId, messageRole: 'user', authorAccountId: owner.id }, orderBy: { seq: 'asc' },
                select: { content: true } });
            expect(sent.map(({ content }) => (content as { v: { meta: object } }).v.meta)).toEqual(Array.from({ length: 3 }, () =>
                expect.objectContaining({ happierProvenanceV1: { v: 1, kind: 'happierApp', actor: { kind: 'owner' } } })));
            expect(submissions).toEqual(agent === 'devin' ? [
                expect.objectContaining({ prompt: 'first prompt' }), { message: 'different on reopen' }, { message: 'different on reopen' },
            ] : [
                { target: { kind: 'environment', environmentId: 'env-one' }, prompt: 'first prompt' },
                { target: { kind: 'session', sessionId: vendorId }, prompt: 'different on reopen' },
                { target: { kind: 'session', sessionId: vendorId }, prompt: 'different on reopen' },
            ]);
            // A person's Stop still holds: their next message waits until somebody resumes the Session.
            expect((await stop()).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
            expect((await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'waits for Resume' }, headers)).json())
                .toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
            // Longer than the wake above takes to reach the fixture vendor.
            await new Promise(resolve => setTimeout(resolve, 2_000));
            expect(submissions).toHaveLength(3);
            await expect(db.session.findUnique({ where: { id: sessionId }, select: { active: true } })).resolves.toEqual({ active: false });
        } finally {
            devinCredentialBoundary.refusal = undefined;
            devinCredentialBoundary.sendThrows = false;
            devinCredentialBoundary.cancellationUnsupported = false;
            devinCredentialBoundary.beforeOpen = undefined;
            try { await stop?.(); } finally {
                vi.unstubAllGlobals();
                vi.unstubAllEnvs();
            }
        }
    }

    it('serves Account Plan without a Machine through both external Action surfaces', async () => {
        const response = await direct(planCase.actionId, planCase.input);
        expect(response.statusCode, response.body).toBe(200);
        await expect(mcp(planCase.actionId, planCase.input)).resolves.toEqual(response.json());
        const external = await invoke(planCase.actionId, planCase.input);
        expect(external.statusCode, external.body).toBe(200);
        expect(external.json()).toMatchObject({ execution: { ok: true, result: response.json() } });
    });

    it.each([...casesWithStrictRefusals, ...otherReads])('returns the native Home refusal through external HTTP for $actionId', async ({ actionId, input }) => {
        const external = await invoke(actionId, input, fullBearer);
        expect(external.statusCode, external.body).toBe(200);
        expect(external.json()).toMatchObject({ execution: { ok: false, errorCode: 'present_user_required' } });
    });

    it.each([casesWithStrictRefusals[0], ...otherReads])('leaves $actionId to its own Home role check for a token that names it', async ({ actionId, input }) => {
        const external = await invoke(actionId, input);
        expect(external.json(), external.body).toMatchObject({ execution: { ok: false, errorCode: 'home_governance_forbidden' } });
        await expect(mcp(actionId, input)).resolves.toMatchObject({ errorCode: 'home_governance_forbidden' });
    });

    it.each([
        { name: 'admits Cursor credentials on Home', agent: 'cursor', savedEnvironmentId: 'vendor-env-a' },
        { name: 'admits Devin credentials on Home', agent: 'devin', savedEnvironmentId: 'org/owner/repo' },
        { name: 'admits Droid credentials on Home', agent: 'droid', savedEnvironmentId: 'environment:env-one' },
    ] as const)('$name', async ({ agent, savedEnvironmentId }) => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await createAccountTokenForTests(requester.id, {
            kind: 'account', authority: 'present_user', signIn: 'new',
        });
        expect(await db.machine.count({ where: { accountId: requester.id } })).toBe(0);
        const response = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agent}`, localId: agent } },
            directory: { kind: 'managed' },
            sessionPlacement: { kind: 'home' },
            configuration: {
                mode: { value: null, updatedAtMs: 0 },
                model: { value: null, updatedAtMs: 0 },
                permissionIntent: { value: 'yolo', updatedAtMs: 1 },
                options: {},
                providerEnvironment: { selection: { savedEnvironmentId } },
            },
            initialInput: { text: 'Write a short README' },
        }, { authorization: `Bearer ${token}` });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
        expect(await db.session.count({ where: { accountId: requester.id } })).toBe(0);
    });

    it.each(['readable metadata', 'unreadable metadata'] as const)(
        'keeps ordinary Send in stopped Home Pending with %s and refuses an unrelated person’s Open', async metadata => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const cursor = { pluginId: 'happier.agent.cursor', localId: 'cursor' } as const;
        const providerSessionId = 'bc-00000000-0000-0000-0000-000000000075';
        const birth = await createHomeCloudSessionBirth({
            homeId: await getOrCreateServerIdentityId(),
            authentication: createPresentUserSessionAccessAuthentication(),
            input: {
                agentTarget: { kind: 'agent', identity: cursor }, directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' },
                configuration: {
                    mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                    permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: {},
                    providerSessionResume: { kind: 'provider_session.v1', providerSessionId },
                },
            },
            descriptor: { v: 1, agentId: 'cursor', agent: { source: 'cloud', providerSessionId } },
            providerSessionId,
            birth: { accountId: owner.id, tag: randomUUID(), accountEncryptionMode: 'plain',
                defaultAccountMode: 'plain', storagePolicy: 'optional' },
        });
        expect(birth.kind).toBe('created');
        if (birth.kind !== 'created') throw new Error('Expected a retained Home Session');
        const { id: sessionId, publisherGeneration } = birth.session;
        const headers = async (id: string) => ({ authorization: `Bearer ${await createAccountTokenForTests(id, {
            kind: 'account', authority: 'present_user', signIn: 'new',
        })}` });
        const denied = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, await headers(outsider.id));
        expect(denied.json()).toMatchObject({ execution: { ok: false, errorCode: 'session_access_session_not_found' } });
        if (metadata === 'unreadable metadata') {
            await db.session.update({ where: { id: sessionId }, data: { ownerMetadata: 'unreadable-owner-metadata' } });
        }
        const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'Keep this for the next Open' }, await headers(owner.id));
        expect(sent.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted', localId: expect.any(String) } } });
        await expect(db.session.findUnique({ where: { id: sessionId }, select: { active: true, publisherGeneration: true } }))
            .resolves.toEqual({ active: false, publisherGeneration });
        await expect(db.sessionPendingMessage.findMany({ where: { sessionId }, select: { status: true } }))
            .resolves.toEqual([{ status: 'queued' }]);
        if (metadata === 'unreadable metadata') return;
        // Whose words these are: the owner's, a guest's own, and nobody's typing when a program sends them.
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: owner.id,
            accountId: guest.id, accessLevel: 'edit', canApprovePermissions: true } });
        const program = await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, 'Sends messages'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] } } });
        const senders = [['From the guest', await headers(guest.id)],
            ['From a program', { authorization: `Bearer ${program.token}` }]] as const;
        for (const [message, sender] of senders) {
            const response = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message }, sender);
            expect(response.json(), response.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
        }
        const waiting = await db.sessionPendingMessage.findMany({ where: { sessionId }, orderBy: { position: 'asc' }, select: { localId: true, authorAccountId: true, content: true } });
        expect(waiting.map(({ authorAccountId, content }) => ({ authorAccountId,
            producer: (content as { v: { meta: { happierProvenanceV1: { producer?: string } } } }).v.meta.happierProvenanceV1.producer }))).toEqual([
            { authorAccountId: owner.id, producer: 'happierApp' },
            { authorAccountId: guest.id, producer: 'happierApp' },
            { authorAccountId: owner.id, producer: 'sessionAction' },
        ]);
        // Its cloud account isn't connected, so no start can send them: each message says why it waits.
        const missing = { status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'provider_rejected_before_acceptance',
            deliveryFailure: expect.objectContaining({ code: 'cloud_credential_missing' }) };
        await vi.waitFor(async () => expect(await db.sessionPendingMessage.findMany({ where: { sessionId }, select: {
            status: true, deliveryState: true, deliveryBlockedReason: true, deliveryFailure: true,
        } })).toEqual([missing, missing, missing]), { timeout: 10_000 });

        const retry = (localId: string, sender: Awaited<ReturnType<typeof headers>>) => app.inject({
            method: 'PATCH', url: `/v2/sessions/${sessionId}/pending/${localId}/action`, headers: sender,
            payload: { requestedAction: { v: 1, kind: 'send_now' } },
        });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: owner.id,
            accountId: outsider.id, accessLevel: 'view', canApprovePermissions: false } });
        const viewer = await headers(outsider.id);
        const deniedSend = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'Viewer input' }, viewer);
        expect(deniedSend.json()).toMatchObject({ execution: { ok: true, result: { status: 'rejected' } } });
        const deniedRetry = await retry(waiting[0].localId, viewer);
        expect([403, 404], deniedRetry.body).toContain(deniedRetry.statusCode);
        await expect(db.sessionPendingMessage.count({ where: { sessionId } })).resolves.toBe(3);
        for (const [index, [message, sender]] of senders.entries()) {
            const { localId } = waiting[index + 1];
            const response = await retry(localId, sender);
            expect(response.statusCode, response.body).toBe(200);
            // PATCH first clears the refusal. Only the same automatic wake as fresh Send can restore it.
            await vi.waitFor(async () => expect(
                await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } } }), message,
            ).toMatchObject(missing), { timeout: 3000 });
        }
    });

    const cursorRuntimeCases = [
        { name: 'admits a Home start within the token model grant', branch: 'model_start' },
        { name: 'admits a Home message for the Session model within the token grant', branch: 'model_send' },
        { name: 'reopens Cursor as a signed agent', branch: 'reopen' },
        { name: 'explains a signed agent’s queued message when the agent cannot wake Cursor', branch: 'wake_refusal' },
        { name: 'takes up a running Cursor turn after a new Home publisher starts', branch: 'take_up' },
        { name: 'takes up a running Cursor turn after a new Home publisher starts without reported usage', branch: 'take_up_without_usage' },
        { name: 'keeps the Cursor opening across Home restart with vendor replay', branch: 'take_up_replay' },
        { name: 'keeps the Cursor opening across Home restart without vendor replay', branch: 'take_up_no_replay' },
        { name: 'keeps Cursor words and tools ordered across Home restart with vendor replay', branch: 'take_up_tools_replay' },
        { name: 'keeps Cursor words and tools ordered across Home restart without vendor replay', branch: 'take_up_tools_no_replay' },
        { name: 'keeps a last Cursor tool last when the final result repeats the opening across Home restart', branch: 'take_up_tool_last' },
        { name: 'settles a running Cursor tool when the vendor cancels after Home restart', branch: 'take_up_tool_cancelled' },
        { name: 'completes a taken-up Cursor turn when both repeated Begin writes fail', branch: 'take_up_begin_write' },
        { name: 'stores both rows of a failed Cursor take-up and the next answer', branch: 'take_up_failed' },
        { name: 'refuses a withdrawn Cursor credential on Home take-up and explicit reopen', branch: 'take_up_withdrawn' },
        { name: 'encrypted Cursor consent and reopen', branch: 'encrypted' },
        { name: 'Cursor sends again after key and consent change', branch: 'renewed' },
        { name: 'asks for consent before Cursor uses a key after its owner turns encryption on', branch: 'encryption_turned_on' },
        { name: 'cancels a direct Cursor follow-up before reporting the Session stopped', branch: 'cancel_before_receipt' },
        { name: 'sends a waiting Cursor message with the latest saved mode', branch: 'live_mode' },
        { name: 'publishes a delayed Cursor turn Stop refusal and lets the person retry', branch: 'turn_stop_silent' },
        { name: 'omits a delayed Cursor turn Stop refusal after the answer completes', branch: 'turn_stop_completed' },
        { name: 'confirms Cursor turn Stop in the App and publishes the stopped marker', branch: 'turn_stop' },
        { name: 'delivers a fresh Cursor prompt after Archive without a separate Resume', branch: 'archive_send' },
        { name: 'shows a stopped Cursor turn after Archive and Home restart', branch: 'archive_restart' },
        { name: 'shows the disconnected Cursor turn after Archive when cancel is refused', branch: 'archive_refused' },
        { name: 'stops Cursor after Home restarts and the turn sender loses access', branch: 'stop_after_restart' },
        { name: 'keeps a waiting Cursor message unsent when stopping its Session', branch: 'stop_queued_session' },
        { name: 'sends a waiting Cursor message after stopping only its answer', branch: 'stop_queued_turn' },
        { name: 'leaves Cursor Turn uncancelled on 202', branch: 'cancel' },
        { name: 'closes the Home Session when Cursor refuses cancellation', branch: 'cancel_refused' },
        { name: 'closes the Home Session after the Cursor connection is removed', branch: 'cancel_removed' },
        { name: 'starts Cursor via normal Home startup', branch: 'startup' },
        { name: 'reads Cursor usage as the sender when another person observes completion', branch: 'usage_sender' },
        { name: 'retains saved Account work choices and Memory when starting a Cloud Session', branch: 'saved_memory' },
        { name: 'publishes a typed Cursor refusal on the admitted Pending input', branch: 'refusal' },
        { name: 'dispatches the next Home input after Cursor loses a send receipt', branch: 'unknown' },
        { name: 'goes on with a new message after Cursor loses the first receipt and its publisher closes', branch: 'lost_first' },
        { name: 'goes on after a lost first receipt on an encrypted Account', branch: 'lost_first_encrypted' },
        { name: 'goes on after Home ends while the first message is on its way to Cursor', branch: 'interrupted_first' },
        { name: 'says on the message that a started Cursor conversation can no longer be found', branch: 'conversation_lost' },
        { name: 'keeps a quiet Home publisher active until the API exits', branch: 'quiet' },
        { name: 'recovers failed Home publisher retirement through presence', branch: 'retire' },
        { name: 'lets a scoped Plain Embed wake an idle chat and keeps a person’s Stop', branch: 'embed' },
        { name: 'starts Cursor on the Default a limited API token names', branch: 'default' },
        { name: 'starts Cursor without a named permission when Settings are empty', branch: 'empty_default' },
        { name: 'starts Cursor on the saved Default when the start names none', branch: 'saved_default' },
        { name: 'starts Cursor on the saved YOLO when the start names none', branch: 'saved_yolo' },
        { name: 'files a Cursor Home Start into the chosen Section and answers its replay with that Session', branch: 'filed' },
        { name: 'delivers the accepted first input when the start connection closes', branch: 'start_disconnect' },
        { name: 'replays an interrupted Home start and delivers its first input once', branch: 'start_replay' },
        { name: 'delivers a queued Cloud input across Home replicas', branch: 'replica_send' },
        { name: 'saves both the Cursor answer and pull request', branch: 'answer_and_pull_request' },
        { name: 'uses the Cursor pull request as the result when it is the only output', branch: 'pull_request_only' },
    ] as const;
    const cursorPublicationFailureCases = [
        { name: 'recovers the Cursor answer on reopen after only its pull request was saved', branch: 'answer_reopen' },
        { name: 'recovers a Cursor pull request as the only answer on two reopens', branch: 'answer_reopen_pull_request' },
        { name: 'preserves a kept Cursor result when recovering the cut answer is refused', branch: 'answer_reopen_refused' },
        { name: 'recovers the only Cursor answer on reopen after Home restarts', branch: 'answer_reopen_restart' },
        { name: 'recovers the Cursor answer on refresh for an encrypted Account', branch: 'answer_refresh_encrypted' },
        { name: 'drains waiting Cursor inputs after the first answer save fails', branch: 'answer_queue' },
        { name: 'keeps a completed Cursor answer when its pull request save fails', branch: 'other_row_write' },
        { name: 'fails a streamed Cursor answer whose final row is refused and saves the next answer', branch: 'streamed_answer_write' },
        { name: 'completes a streamed Cursor answer when a tool row is refused', branch: 'streamed_tool_write' },
        { name: 'saves the next Cursor answer after an answer write fails', branch: 'answer_write' },
        { name: 'saves the next Cursor answer for an encrypted Account after an answer write fails', branch: 'answer_write_encrypted' },
        { name: 'reports a Cursor turn mutation failure only for the affected turn', branch: 'turn_write' },
        { name: 'records a Cursor turn after its first Begin write fails', branch: 'turn_begin_write' },
        { name: 'records a Cursor turn after its first Begin write fails on an encrypted Account', branch: 'turn_begin_write_encrypted' },
        { name: 'advances to the next Cursor input when Home cannot record an accepted Begin', branch: 'turn_begin_unavailable' },
        { name: 'returns an undelivered Cursor input to its queue position after a Home admission write fails', branch: 'admission_write' },
        { name: 'delivers the waiting Cursor input when Open follows a Home admission write failure', branch: 'admission_write_open' },
        { name: 'reports a Cursor conversation id write failure and still saves the answer', branch: 'conversation_id_write' },
    ] as const;
    for (const testCase of cursorRuntimeCases) {
        it(testCase.name, () => exerciseCursorRuntime(testCase), 300_000);
    }
    it('closes and resumes the Home Session while Cursor cancellation is unanswered', () => exerciseCursorRuntime({ branch: 'cancel_silent' }), 300_000);
    it('uses a replacement Cursor key during an open Home Session', () => exerciseCursorRuntime({ branch: 'read_refused' }), 300_000);
    it('follows a Cursor answer after the owner reconnects and allows Home again', () => exerciseCursorRuntime({ branch: 'key_removed' }), 300_000);
    it('uses a renewed encrypted Account key when a Cursor stream finishes', () => exerciseCursorRuntime({ branch: 'encrypted_rotation' }), 300_000);
    for (const testCase of cursorPublicationFailureCases) {
        it(testCase.name, () => exerciseCursorRuntime(testCase), 300_000);
    }

    it.each([
        { name: 'saves and completes the Home answer when a foreground tool row cannot be saved', rejected: 'tool' },
        { name: 'retains stored Home turn anchors when an answer save fails and a later same-turn message saves', rejected: 'answer' },
    ] as const)('$name', async ({ rejected }) => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({
            data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const placement = { kind: 'home', accountId, sessionId, homeId: await getOrCreateServerIdentityId() } as const;
        await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: placement } });
        const presence = createSessionPublisherPresence();
        const active = await presence.registerHomePublisher(
            { ...placement, expectedPublisherGeneration: 0n }, { state: 'idle', activeCount: 0 },
        );
        if (active.status !== 'registered') throw new Error(`Could not register the test publisher: ${active.reason}`);
        const publisher = { ...placement, publisherGeneration: active.publisherGeneration };
        const publication = createHomeCloudPublication({
            publisher, agentId: 'cursor', provider: 'cursor', signal: new AbortController().signal,
            reopensRetainedSession: false, protectProviderContent: value => value,
            readAdmittedRequester: () => ({
                accountId, requestId: sessionId, authentication: createPresentUserSessionAccessAuthentication(),
            }),
            publishProviderSessionId: async () => {},
            publishTurnProgress: async () => {},
            reportPublicationFailure: error => { throw error; },
            classifyTurnFailure: classifyRuntimeIssue,
            onRuntimeEnded: () => {},
        });
        const turnId = randomUUID();
        const toolCallId = 'native-file-read';
        const { callLocalId } = createAcpToolIdentity({ sessionId, turnId, toolCallId, sidechainId: null });
        const common = { sessionId, turnId, agentTurnId: 'native-turn', emittedAtMs: Date.now() };
        const emit = Promise.withResolvers<Parameters<Parameters<typeof publication.bind>[0]['subscribeRuntimeEvents']>[0]>();
        const binding = publication.bind({
            subscribeRuntimeEvents(listener) {
                emit.resolve(listener);
                return () => {};
            },
        });
        try {
            const rejectedRow = rejected === 'tool' ? callLocalId : 'native-answer';
            await db.$executeRawUnsafe(`CREATE TRIGGER reject_home_transcript_row BEFORE INSERT ON "SessionMessage"
                WHEN NEW."sessionId" = '${sessionId}' AND NEW."localId" = '${rejectedRow}'
                BEGIN SELECT RAISE(ABORT, 'fixture transcript row write failed'); END`);
            const publish = await emit.promise;
            publish({ ...common, sequence: 1, kind: 'turn-start', startedBy: 'provider' });
            await binding.awaitTurnBegin(turnId, new AbortController().signal);
            if (rejected === 'answer') {
                // A stored turn boundary can differ from the first accepted prompt.
                await db.session.update({ where: { id: sessionId }, data: { seq: 2 } });
                await db.sessionMessage.createMany({
                    data: [1, 2].map(seq => ({
                        sessionId, seq, messageRole: 'user', ...(seq === 1 ? { acceptedTurnId: turnId } : {}),
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Prompt' } } },
                    })),
                });
                await db.sessionTurn.update({
                    where: { sessionId_turnId: { sessionId, turnId } },
                    data: { transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 2 }) },
                });
            }
            publish({ ...common, sequence: 2, kind: 'tool-call', toolCallId, toolName: 'readFile', input: { path: 'README.md' } });
            publish({ ...common, sequence: 3, kind: 'transcript-message-committed', role: 'assistant',
                messageId: 'native-answer', text: 'Final answer after the tool call.' });
            if (rejected === 'answer') {
                publish({ ...common, sequence: 4, kind: 'transcript-message-committed', role: 'assistant',
                    messageId: 'later-result', text: 'Additional result.' });
            }
            publish({ ...common, sequence: 5, kind: 'turn-complete' });

            await expect(binding.drain()).rejects.toMatchObject({
                name: 'RuntimeTranscriptRequiredAdmissionError', reason: 'durable_enqueue_failed',
                eventKind: rejected === 'tool' ? 'tool-call' : 'transcript-message-committed',
            });
            const rows = await db.sessionMessage.findMany({
                where: { sessionId, localId: { in: [callLocalId, 'native-answer'] } }, select: { localId: true },
            });
            const turn = await db.sessionTurn.findUniqueOrThrow({
                where: { sessionId_turnId: { sessionId, turnId } },
                select: { status: true, lastRuntimeIssueJson: true, transcriptAnchorsJson: true },
            });
            if (rejected === 'tool') {
                expect(rows).toEqual([{ localId: 'native-answer' }]);
                expect(turn).toMatchObject({ status: 'completed', lastRuntimeIssueJson: null });
            } else {
                expect(rows).toEqual([{ localId: callLocalId }]);
                expect(await db.sessionMessage.findUnique({
                    where: { sessionId_localId: { sessionId, localId: 'later-result' } },
                })).not.toBeNull();
                expect(turn.status).toBe('failed');
                expect(JSON.parse(turn.lastRuntimeIssueJson ?? '{}')).toMatchObject({ code: 'session_cloud_answer_save_failed' });
                expect(JSON.parse(turn.transcriptAnchorsJson ?? '{}')).toEqual({
                    startUserMessageSeq: 2, userMessageSeqs: [1],
                });
            }
        } finally {
            binding.dispose();
            await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reject_home_transcript_row');
            await presence.closeHomePublisher(publisher, randomUUID());
        }
    });

    it('sends Home pictures to Cursor on Start and through a waiting guest Send after restart', () =>
        exerciseCursorRuntime({ branch: 'pictures' }), 300_000);

    it('sends parallel draft pictures in one Home Start and enforces the Agent picture limit', () =>
        exerciseCursorRuntime({ branch: 'pictures_limit' }), 300_000);
    it('sends a Home picture without text through the real Send Action', () =>
        exerciseCursorRuntime({ branch: 'pictures_captionless' }), 300_000);
    it('sends an uncertain Home picture input as new through the Pending recovery route', () =>
        exerciseCursorRuntime({ branch: 'pictures_send_as_new' }), 300_000);

    it('sends Start and later pictures to Cursor in a plain Session on an encrypted Account', () =>
        exerciseCursorRuntime({ branch: 'encrypted_pictures' }), 300_000);

    async function exerciseCursorRuntime({ branch }: (typeof cursorRuntimeCases | typeof cursorPublicationFailureCases)[number] | { branch: 'key_removed' | 'cancel_silent' | 'read_refused' | 'encrypted_rotation' | 'pictures' | 'pictures_limit' | 'pictures_send_as_new' | 'pictures_captionless' | 'encrypted_pictures' }) {
        const losesFirst = branch === 'pictures_send_as_new' || branch === 'lost_first' || branch === 'lost_first_encrypted' || branch === 'interrupted_first';
        const answersQueued = branch === 'answer_queue';
        const refreshEncryptedAnswer = branch === 'answer_refresh_encrypted';
        const recoverPullRequestOnly = branch === 'answer_reopen_pull_request';
        const refuseRecoveredAnswer = branch === 'answer_reopen_refused';
        const reopenLostAnswer = branch === 'answer_reopen' || branch === 'answer_reopen_restart'
            || recoverPullRequestOnly || refuseRecoveredAnswer || refreshEncryptedAnswer;
        const otherRowFails = branch === 'other_row_write';
        const streamedAnswerFails = branch === 'streamed_answer_write';
        const streamedToolFails = branch === 'streamed_tool_write';
        const streamsFirstAnswer = streamedAnswerFails || streamedToolFails;
        const firstReply = 'reply from run-1';
        const answerWriteFails = branch === 'answer_write' || branch === 'answer_write_encrypted' || answersQueued || reopenLostAnswer;
        const lostRun = answersQueued ? 'run-2' : 'run-1';
        const pullRequestUrl = 'https://example.test/repo/pull/42';
        const pullRequestOnly = branch === 'pull_request_only';
        const savesPullRequest = branch === 'answer_reopen' || branch === 'answer_and_pull_request' || pullRequestOnly
            || recoverPullRequestOnly || refuseRecoveredAnswer;
        const pullRequestGit = { branches: [{ prUrl: pullRequestUrl }, { prUrl: pullRequestUrl }] };
        const pullRequestLocalId = 'cursor-pull-request:' + createHash('sha256').update(pullRequestUrl).digest('hex');
        const lostReplyId = recoverPullRequestOnly ? pullRequestLocalId + ':' + lostRun : lostRun;
        const beginUnavailable = branch === 'turn_begin_unavailable';
        const beginWriteFails = branch === 'turn_begin_write' || branch === 'turn_begin_write_encrypted' || beginUnavailable;
        const admissionWriteFails = branch === 'admission_write' || branch === 'admission_write_open';
        const publicationWriteFailure = admissionWriteFails ? {
            target: 'UPDATE OF "content" ON "SessionPendingMessage"',
            match: `OLD."deliveryState" = 'delivering'`, sessionId: 'NEW."sessionId"',
        } : streamsFirstAnswer ? {
            target: 'INSERT ON "SessionMessage"',
            match: streamedAnswerFails
                ? `json_extract(NEW."content", '$.v.meta.happierStreamSegmentV1.segmentState') = 'complete'
                    AND json_extract(NEW."content", '$.v.content.data.message') = '${firstReply}'`
                : `json_extract(NEW."content", '$.v.content.data.type') = 'tool-call'
                    AND json_extract(NEW."content", '$.v.content.data.callId') = 'run-1:file'`,
            sessionId: 'NEW."sessionId"',
        } : answerWriteFails || otherRowFails ? {
            target: 'INSERT ON "SessionMessage"',
            match: otherRowFails
                ? `instr(json_extract(NEW."content", '$.v.content.data.message'), '${pullRequestUrl}') > 0`
                : `NEW."localId" = '${lostReplyId}'`,
            sessionId: 'NEW."sessionId"',
        } : beginWriteFails ? {
            target: 'INSERT ON "SessionTurn"',
            match: beginUnavailable ? `NEW."agentTurnId" = 'run-1'` : `NEW."status" = 'in_progress' AND NOT EXISTS (
                SELECT 1 FROM "SessionMessage" WHERE "sessionId" = NEW."sessionId" AND "messageRole" = 'agent'
            )`,
            sessionId: 'NEW."sessionId"',
        } : branch === 'turn_write' ? {
            target: 'UPDATE OF "status" ON "SessionTurn"', match: `NEW."status" = 'completed'`, sessionId: 'NEW."sessionId"',
        } : branch === 'conversation_id_write' ? {
            target: 'UPDATE OF "ownerMetadata" ON "Session"', match: `instr(NEW."ownerMetadata", 'bc-00000000-0000-0000-0000-000000000001') > 0`,
            sessionId: 'NEW."id"',
        } : null;
        const pictures = branch === 'pictures';
        const encryptedPictures = branch === 'encrypted_pictures';
        const takeUpFails = branch === 'take_up_failed';
        const takeUpBeginWriteFails = branch === 'take_up_begin_write';
        const checksModels = branch === 'model_start' || branch === 'model_send' || pictures || encryptedPictures;
        const selectedModelId = 'composer-2';
        const removesKey = branch === 'key_removed';
        const readsCursor = branch === 'read_refused' || removesKey;
        const watchesCursorUsage = branch === 'usage_sender';
        const rotatesDuringStream = branch === 'encrypted_rotation';
        const refusesCursorTurnStop = branch === 'turn_stop_silent' || branch === 'turn_stop_completed';
        const stopsSecondRun = branch === 'stop_after_restart' || branch === 'stop_queued_session' || branch === 'stop_queued_turn';
        const archivesCursor = branch === 'archive_send' || branch === 'archive_restart' || branch === 'archive_refused';
        const stopsCursor = branch === 'live_mode' || refusesCursorTurnStop || branch === 'turn_stop' || archivesCursor || branch === 'cancel' || branch === 'cancel_refused' || branch === 'cancel_removed' || branch === 'cancel_silent';
        const restartsDuringReply = branch === 'take_up_replay' || branch === 'take_up_no_replay';
        const cancelsRunningTool = branch === 'take_up_tool_cancelled';
        const restartsAfterTools = branch === 'take_up_tools_replay' || branch === 'take_up_tools_no_replay' || branch === 'take_up_tool_last' || cancelsRunningTool;
        const openingPushes = restartsDuringReply || restartsAfterTools || streamsFirstAnswer ? vi.spyOn(eventRouter, 'emitEphemeral') : undefined;
        if (openingPushes) onTestFinished(() => { openingPushes.mockRestore(); });
        const turnPushes = streamsFirstAnswer ? vi.spyOn(eventRouter, 'emitUpdate') : undefined;
        if (turnPushes) onTestFinished(() => { turnPushes.mockRestore(); });
        const opening = 'I will inspect the project. ';
        const closing = branch === 'take_up_tool_last' || cancelsRunningTool ? '' : 'All tests pass.';
        const toolSequence = ['list_directory', opening, 'read_file', 'grep'];
        let streamsOpened = 0;
        const checksRecoveredUsage = branch === 'take_up' || branch === 'take_up_without_usage';
        const takesUp = restartsDuringReply || restartsAfterTools || pictures || checksRecoveredUsage || branch === 'take_up_withdrawn' || takeUpFails || takeUpBeginWriteFails;
        const turnsEncryptionOn = branch === 'encryption_turned_on' ? await createSavedSecretWriteRecipient(57) : null;
        const rotated = turnsEncryptionOn?.rotated
            ?? (rotatesDuringStream || encryptedPictures || branch === 'encrypted' || branch === 'renewed' || branch === 'lost_first_encrypted' || branch === 'answer_write_encrypted' || branch === 'turn_begin_write_encrypted' || refreshEncryptedAnswer ? await createRotatedE2eeAccount() : null);
        const owner = rotated ? { id: rotated.accountId } : await db.account.create({ data: { encryptionMode: 'plain' } });
        const stamp = new Date();
        if (rotated) await db.account.update({ where: { id: owner.id }, data: {
            accountScopedWriteV2At: stamp, ...(turnsEncryptionOn ? { encryptionMode: 'plain' } : {}),
        } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const credential = async (id: string) => ({
            authorization: `Bearer ${await createAccountTokenForTests(id, {
                kind: 'account', authority: 'present_user', signIn: 'new',
            })}`,
        });
        const startHeaders = await credential(owner.id);
        const reopenHeaders = await credential(requester.id);
        const outsiderHeaders = await credential(outsider.id);
        if (branch === 'saved_memory') {
            await db.account.update({ where: { id: owner.id }, data: {
                settings: storePlainAccountSettingsDbValue({
                    accountId: owner.id, content: { t: 'plain', v: {
                        memoryUseInNewSessions: true, coordinationAutonomousCheckIn: { afterTurns: 23 }, sessionMessageCollect: { afterMinutes: 9 },
                    } },
                }),
            } });
        }
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'selected-cursor-account' };
        const resourceId = randomUUID();
        const vendorAgentId = 'bc-00000000-0000-0000-0000-000000000001';
        const agentPath = `/v1/agents/${vendorAgentId}`;
        const selectedEnvironment = 'saved-at-birth';
        const syntheticVendorCanary = 'cursor-owner-fake-boundary-key';
        const rotatedVendorCanary = 'cursor-owner-rotated-boundary-key';
        const requesterCanary = 'cursor-requester-fake-boundary-key';
        const installedCanary = 'cursor-installed-fake-boundary-key';
        const vendorRequests: string[] = [];
        const finishCursorCancellation = Promise.withResolvers<void>();
        const cursorCancelRefusalRead = Promise.withResolvers<void>();
        const cursorStopRefusal = 'Only a workspace admin can stop this answer.';
        const releaseFollowUpReceipt = Promise.withResolvers<void>();
        let followUpReceived = false;
        const usedOwnerCredential: boolean[] = [];
        const vendorSubmissions: Array<{ path: string; input: unknown }> = [];
        const submissionsWithRotatedKey: boolean[] = [];
        let replacementSaved = false;
        let replyAfterReopening = false;
        let firstCursorStreamSignal: AbortSignal | undefined;
        const replacementRequests: { path: string; usesReplacement: boolean }[] = [];
        const releaseCursorStream = Promise.withResolvers<void>();
        const cursorCancelAccepted = Promise.withResolvers<void>();
        let firstRunFinished = false;
        let lateReplyAvailable = false;
        let cancelledRunVisible = false;
        let runReadStatus = 200;
        let holdTakeUpRead = false;
        const releaseTakeUpRead = Promise.withResolvers<void>();
        const releaseReplayOpen = Promise.withResolvers<void>();
        const releaseCursorUsage = Promise.withResolvers<void>();
        const vendorUsageRuns: (string | null)[] = [];
        const readCursorCredentialUses = () => db.homeAdministrationEvent.findMany({
            where: { action: 'hosted_worker.secret_used', targetId: owner.id },
            select: { id: true, actorAccountId: true, summary: true },
        });
        let sendCredentialUses: Awaited<ReturnType<typeof readCursorCredentialUses>> = [];
        let terminalCredentialUses: Awaited<ReturnType<typeof readCursorCredentialUses>> = [];
        let usageCredentialUses: Awaited<ReturnType<typeof readCursorCredentialUses>> = [];
        const recoveredUsageActors: Array<string | null> = [];
        const priorFetch = globalThis.fetch;
        const fetchVendor: typeof globalThis.fetch = async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input);
            if (url.origin !== 'https://api.cursor.com') {
                if (readsCursor || pictures || archivesCursor || pullRequestOnly) throw new Error(`Unexpected request to ${url.origin}`);
                return priorFetch(input, init);
            }
            vendorRequests.push(url.pathname);
            const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
            usedOwnerCredential.push(headers.get('authorization') === `Basic ${Buffer.from(`${syntheticVendorCanary}:`).toString('base64')}`);
            if (replacementSaved) replacementRequests.push({
                path: url.pathname,
                usesReplacement: headers.get('authorization') === `Basic ${Buffer.from(`${rotatedVendorCanary}:`).toString('base64')}`,
            });
            if ((checksModels || branch === 'live_mode') && url.pathname === '/v1/models') {
                return Response.json({ items: [{ id: selectedModelId, parameters: [
                    { id: 'thinking', displayName: 'Thinking', values: [
                        { value: 'low', displayName: 'Low' }, { value: 'high', displayName: 'High' },
                    ] },
                ] }, { id: 'another-hosted-model' }] });
            }
            if (url.pathname === `/v1/environments/${selectedEnvironment}`) {
                if (branch === 'start_replay') await releaseReplayOpen.promise;
                if (branch === 'refusal') {
                    return Response.json({ error: { code: 'UNAUTHORIZED', message: syntheticVendorCanary } }, { status: 401 });
                }
                return Response.json({ id: selectedEnvironment, name: 'Environment selected at birth' });
            }
            if (init?.method === 'POST' && (url.pathname === '/v1/agents' || url.pathname === agentPath + '/runs')) {
                vendorSubmissions.push({ path: url.pathname, input: await new Response(init.body).json() });
                submissionsWithRotatedKey.push(headers.get('authorization') === `Basic ${Buffer.from(`${rotatedVendorCanary}:`).toString('base64')}`);
                if (branch === 'unknown' && vendorSubmissions.length === 2) throw new TypeError('Fixture lost the POST response');
                if (losesFirst && vendorSubmissions.length === 1) {
                    if (branch === 'interrupted_first') {
                        await new Promise<void>(resolve => init.signal?.addEventListener('abort', () => resolve(), { once: true }));
                    }
                    throw new TypeError('Fixture lost the first POST response');
                }
                if (watchesCursorUsage && vendorSubmissions.length === 2) sendCredentialUses = await readCursorCredentialUses();
                if (branch === 'cancel_before_receipt' && vendorSubmissions.length === 2) {
                    followUpReceived = true;
                    await releaseFollowUpReceipt.promise;
                }
                const run = { id: `run-${vendorSubmissions.length}`, agentId: vendorAgentId, status: 'CREATING' };
                return Response.json({ agent: { id: vendorAgentId }, run });
            }
            if (stopsSecondRun && init?.method === 'POST' && url.pathname === agentPath + '/runs/run-2/cancel') {
                cancelledRunVisible = true;
                cursorCancelAccepted.resolve();
                return Response.json({ id: 'run-2' });
            }
            if ((readsCursor || branch === 'cancel_before_receipt') && init?.method === 'POST' && url.pathname === agentPath + '/runs/run-2/cancel') {
                return Response.json({ id: 'run-2' }, { status: 202 });
            }
            if (init?.method === 'POST' && url.pathname === agentPath + '/runs/run-1/cancel') {
                if (refusesCursorTurnStop && vendorRequests.filter(path => path === url.pathname).length === 1) {
                    await finishCursorCancellation.promise;
                    const body = new ReadableStream<Uint8Array>({
                        pull(controller) {
                            controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: {
                                code: 'FORBIDDEN', message: cursorStopRefusal + ' ' + syntheticVendorCanary,
                            } })));
                            controller.close();
                            cursorCancelRefusalRead.resolve();
                        },
                    }, { highWaterMark: 0 });
                    return new Response(body, { status: 403, headers: { 'content-type': 'application/json' } });
                }
                if (branch === 'cancel_silent') {
                    await finishCursorCancellation.promise;
                    return Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 });
                }
                if (branch === 'cancel_refused' || branch === 'archive_refused') return Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 });
                if (branch === 'archive_restart') await finishCursorCancellation.promise;
                cursorCancelAccepted.resolve();
                return Response.json({ id: 'run-1' }, { status: 202 });
            }
            const stream = new RegExp(`^${agentPath}/runs/(run-[1-4])/stream$`).exec(url.pathname);
            if ((stopsCursor || readsCursor || rotatesDuringStream) && url.pathname === agentPath + '/runs/run-1') {
                if (runReadStatus !== 200) return new Response(null, { status: runReadStatus });
                return Response.json({ id: 'run-1', agentId: vendorAgentId,
                    ...(cancelledRunVisible ? { status: 'CANCELLED' } : lateReplyAvailable
                        ? { status: 'FINISHED', result: 'late Cursor reply' } : { status: 'RUNNING' }) });
            }
            if (takesUp && url.pathname === agentPath + '/runs/run-1') {
                if (holdTakeUpRead) await releaseTakeUpRead.promise;
                if (checksRecoveredUsage && firstRunFinished) terminalCredentialUses = await readCursorCredentialUses();
                return Response.json({ id: 'run-1', agentId: vendorAgentId,
                    ...(firstRunFinished && cancelsRunningTool ? { status: 'CANCELLED' } : firstRunFinished ? {
                        status: takeUpFails ? 'ERROR' : 'FINISHED', result: restartsAfterTools ? opening + closing : 'reply from run-1',
                        ...(takeUpFails ? { git: { branches: [{ prUrl: pullRequestUrl }] } } : {}),
                    } : { status: 'RUNNING' }) });
            }
            if ((reopenLostAnswer || otherRowFails) && url.pathname === agentPath + '/runs/run-1') {
                if (runReadStatus !== 200) return new Response(null, { status: runReadStatus });
                return Response.json({ id: 'run-1', agentId: vendorAgentId, status: 'FINISHED',
                    ...(!recoverPullRequestOnly ? { result: 'reply from run-1' } : {}),
                    ...(otherRowFails || savesPullRequest ? { git: pullRequestGit } : {}) });
            }
            if (pullRequestOnly && url.pathname === agentPath + '/runs/run-2') {
                return Response.json({ id: 'run-2', agentId: vendorAgentId, status: 'FINISHED', git: pullRequestGit });
            }
            if (url.pathname === agentPath + '/runs/run-2') {
                if (stopsSecondRun) return Response.json({ id: 'run-2', agentId: vendorAgentId,
                    status: cancelledRunVisible ? 'CANCELLED' : 'RUNNING' });
                if (watchesCursorUsage) {
                    if (lateReplyAvailable) terminalCredentialUses = await readCursorCredentialUses();
                    return Response.json({ id: 'run-2', agentId: vendorAgentId,
                        ...(lateReplyAvailable ? { status: 'FINISHED', result: 'late Cursor reply' } : { status: 'RUNNING' }) });
                }
                if (readsCursor && !replyAfterReopening) return Response.json({ id: 'run-2', agentId: vendorAgentId, status: 'RUNNING' });
                return Response.json({ id: 'run-2', agentId: vendorAgentId, status: 'FINISHED', result: 'reply from run-2' });
            }
            if (stopsSecondRun && stream?.[1] === 'run-2') {
                const signal = init?.signal;
                const body = new ReadableStream<Uint8Array>({
                    start(controller) {
                        const close = () => controller.close();
                        if (signal?.aborted) return close();
                        signal?.addEventListener('abort', close, { once: true });
                        void cursorCancelAccepted.promise.then(() => {
                            if (signal?.aborted) return;
                            controller.enqueue(new TextEncoder().encode('event: result\ndata: {"runId":"run-2","status":"CANCELLED"}\n\n'));
                            signal?.removeEventListener('abort', close);
                            close();
                        });
                    },
                });
                return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
            }
            if (stream?.[1] === 'run-1' && cancelledRunVisible) {
                return new Response('event: result\ndata: {"runId":"run-1","status":"CANCELLED"}\n\n', {
                    headers: { 'content-type': 'text/event-stream' },
                });
            }
            if (streamsFirstAnswer && stream?.[1] === 'run-1') {
                const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
                const encoder = new TextEncoder();
                const body = new ReadableStream<Uint8Array>({
                    async start(controller) {
                        if (streamedToolFails) {
                            controller.enqueue(encoder.encode(frame('tool_call', {
                                callId: 'file', name: 'read_file', status: 'running', args: { path: 'README.md' },
                            })));
                        }
                        controller.enqueue(encoder.encode(frame('assistant', { text: 'reply from ' })));
                        await releaseCursorStream.promise;
                        if (!init?.signal?.aborted) {
                            controller.enqueue(encoder.encode(frame('assistant', { text: 'run-1' })
                                + frame('result', { runId: 'run-1', status: 'FINISHED', text: firstReply })));
                        }
                        controller.close();
                    },
                });
                return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
            }
            if (restartsAfterTools && stream?.[1] === 'run-1') {
                const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
                const tool = (callId: string, name: string) => frame('tool_call', {
                    callId, name, status: 'completed', args: { path: 'README.md' }, result: { success: { content: '# Project' } },
                });
                const search = { callId: 'search', name: 'grep', args: { path: 'README.md' } };
                const runningSearch = frame('tool_call', { ...search, status: 'running' });
                const firstFrames = tool('first', 'list_directory') + frame('assistant', { text: opening })
                    + tool('file', 'read_file') + (cancelsRunningTool ? runningSearch : tool('search', 'grep'));
                const headers = { 'content-type': 'text/event-stream' };
                if (++streamsOpened > 1) {
                    if (cancelsRunningTool) {
                        firstRunFinished = true;
                        return new Response(runningSearch + frame('result', { runId: 'run-1', status: 'CANCELLED' })
                            + frame('tool_call', { ...search, status: 'completed', result: { success: { content: 'late match' } } }), { headers });
                    }
                    const replay = branch === 'take_up_tools_replay' ? firstFrames : '';
                    const lastWords = closing ? frame('assistant', { text: closing }) : '';
                    return new Response(replay + lastWords
                        + frame('result', { runId: 'run-1', status: 'FINISHED', text: opening + closing }), { headers });
                }
                const body = new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode(firstFrames));
                        init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
                    },
                });
                return new Response(body, { headers });
            }
            if (restartsDuringReply && stream?.[1] === 'run-1') {
                const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
                const headers = { 'content-type': 'text/event-stream' };
                if (++streamsOpened > 1) {
                    return new Response(branch === 'take_up_replay'
                        ? frame('assistant', { text: 'I will ' }) + frame('assistant', { text: 'inspect the project. ' })
                            + frame('result', { runId: 'run-1', status: 'FINISHED', text: 'reply from run-1' })
                        : '', { headers });
                }
                const body = new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode(frame('assistant', { text: opening })));
                        init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
                    },
                });
                return new Response(body, { headers });
            }
            if (stream && ((stopsCursor && (!['archive_send', 'cancel', 'live_mode'].includes(branch) || stream[1] === 'run-1')) || readsCursor || (watchesCursorUsage && stream[1] === 'run-2') || rotatesDuringStream || (takesUp && stream[1] === 'run-1'))) {
                const signal = init?.signal;
                const { readable, writable } = new TransformStream<Uint8Array>();
                const writer = writable.getWriter();
                const close = () => { void writer.close().catch(() => undefined); };
                if ((readsCursor || rotatesDuringStream || branch === 'live_mode') && stream[1] === 'run-1') {
                    firstCursorStreamSignal = signal ?? undefined;
                    void releaseCursorStream.promise.then(close);
                }
                if (branch === 'turn_stop_completed' && stream[1] === 'run-1') {
                    void releaseCursorStream.promise.then(async () => {
                        await writer.write(new TextEncoder().encode('event: result\ndata: {"runId":"run-1","status":"FINISHED","text":"Completed answer"}\n\n'));
                        close();
                    }).catch(() => undefined);
                }
                if ((branch === 'turn_stop' || branch === 'turn_stop_silent') && stream[1] === 'run-1') {
                    void cursorCancelAccepted.promise.then(async () => {
                        await writer.write(new TextEncoder().encode('event: result\ndata: {"runId":"run-1","status":"CANCELLED"}\n\n'));
                        close();
                    }).catch(() => undefined);
                }
                if (signal?.aborted) close();
                else signal?.addEventListener('abort', close, { once: true });
                return new Response(readable, { headers: { 'content-type': 'text/event-stream' } });
            }
            if (stream) {
                if (otherRowFails) return new Response('', { headers: { 'content-type': 'text/event-stream' } });
                if (stream[1] === 'run-2' && !publicationWriteFailure && !rotated && branch !== 'embed' && branch !== 'replica_send' && branch !== 'archive_send' && !losesFirst) {
                    return new Response('', { headers: { 'content-type': 'text/event-stream' } });
                }
                const canary = branch === 'renewed' && stream[1] === 'run-2' ? rotatedVendorCanary : syntheticVendorCanary;
                const frame = JSON.stringify({
                    runId: stream[1], status: 'FINISHED',
                    ...(!pullRequestOnly && !(recoverPullRequestOnly && stream[1] === 'run-1')
                        ? { text: `reply from ${stream[1]} and ${canary}` } : {}),
                    ...(savesPullRequest && stream[1] === 'run-1' ? { git: pullRequestGit } : {}),
                });
                return new Response(`event: result\ndata: ${frame}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
            }
            if (url.pathname === agentPath + '/usage') {
                const runId = url.searchParams.get('runId');
                vendorUsageRuns.push(runId);
                const isWatchedRun = watchesCursorUsage && runId === 'run-2';
                if (isWatchedRun) {
                    const priorUses = new Set(terminalCredentialUses.map(({ id }) => id));
                    usageCredentialUses = (await readCursorCredentialUses()).filter(({ id }) => !priorUses.has(id));
                }
                if (branch === 'startup') {
                    await releaseCursorUsage.promise;
                    init?.signal?.throwIfAborted();
                }
                const recoveredRun = checksRecoveredUsage && runId === 'run-1';
                if (recoveredRun) {
                    const priorUses = new Set(terminalCredentialUses.map(({ id }) => id));
                    const uses = (await readCursorCredentialUses()).filter(({ id }) => !priorUses.has(id));
                    recoveredUsageActors.push(...uses.map(({ actorAccountId }) => actorAccountId));
                }
                const reportsUsage = branch === 'startup' || isWatchedRun || branch === 'take_up'
                    || ((branch === 'reopen' || branch === 'take_up_without_usage') && runId === 'run-2');
                const inputTokens = recoveredRun ? 13 : 7;
                return Response.json({
                    runs: reportsUsage ? [{
                        id: runId,
                        usage: { inputTokens, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: inputTokens + 3 },
                    }] : [],
                });
            }
            if (url.pathname === agentPath + '/runs') return Response.json({ runs: [] });
            if (url.pathname === agentPath) return Response.json({ id: vendorAgentId });
            return new Response(null, { status: 404 });
        };
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://home.example.test');
        vi.stubGlobal('fetch', fetchVendor);
        try {
            let targetApp = app;
            const publisherRouter = branch === 'replica_send' ? new EventRouter() : undefined;
            let closePublisherHost: (() => Promise<void>) | undefined;
            if (publisherRouter || (rotated && !publicationWriteFailure) || branch === 'startup' || branch === 'quiet' || branch === 'retire' || branch === 'refusal' || branch === 'unknown' || branch === 'embed'
                || losesFirst || branch === 'conversation_lost') {
                const server = Fastify({ logger: false, bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 }).withTypeProvider<ZodTypeProvider>();
                server.setSerializerCompiler(serializerCompiler);
                server.setValidatorCompiler(validatorCompiler);
                targetApp = server as unknown as AppFastify;
                enableAuthentication(targetApp);
                const publisherHost = publisherRouter ? createHomeCloud(publisherRouter) : undefined;
                const closeHost = publisherHost ? publisherHost.close : startSocket(targetApp);
                if (publisherHost) {
                    targetApp.decorate('openHomeCloudPublisher', publisherHost.openPublisher);
                    targetApp.decorate('stopHomeCloudPublisher', publisherHost.stopPublisher);
                }
                let closing: Promise<void> | undefined;
                const shutdown = () => closing ??= closeHost();
                closePublisherHost = shutdown;
                onTestFinished(async () => {
                    try {
                        await shutdown();
                    } finally {
                        // startSocket installs this branch's adapter in the shared test router.
                        if (!publisherHost) eventRouter.clearIo();
                        await server.close();
                    }
                });
                registerExternalActionRoutes(targetApp, { dispatch: publisherHost
                    ? createExternalActionDaemonDispatcher({ io: new Server() }) : targetApp.forwardExternalActionToMachine });
                registerSavedSecretResourceRoutes(targetApp);
                if (branch === 'refusal' || branch === 'unknown' || branch === 'renewed' || branch === 'embed' || turnsEncryptionOn
                    || losesFirst || branch === 'conversation_lost') sessionPendingRoutes(targetApp);
                if (encryptedPictures || branch === 'pictures_send_as_new') registerHomeSessionInputPictureRoutes(targetApp);
                if (branch === 'embed') {
                    registerAccountApiTokenManagementRoutes(targetApp);
                    registerSessionListingRoutes(targetApp);
                }
                await targetApp.ready();
            }
            const connectFixture = async (accountId: string, apiKey: string) => {
                const connected = await mutateQualifiedConnectedServiceCredential({
                    accountId, ref, expectedCredentialRevision: null, authenticationModeId: 'api-key',
                    content: { t: 'plain', v: QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ v: 1, values: { apiKey } }) },
                    metadata: { scopes: [] },
                });
                if (connected.status !== 'written') throw new Error(`Fixture could not connect: ${connected.status}`);
                return connected;
            };
            const encryptedSource = rotated && !turnsEncryptionOn ? sealQualifiedConnectedAccountContentEnvelope({
                kind: 'credential', accountMode: 'e2ee', material: { type: 'contentRoot', contentRoot: rotated.rotatedRoot },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: stamp.getTime() }),
                randomBytes: tweetnacl.randomBytes, payload: { v: 1, values: { apiKey: syntheticVendorCanary } },
            }) : null;
            const encrypted = encryptedSource ? await mutateQualifiedConnectedServiceCredential({
                accountId: owner.id, ref, expectedCredentialRevision: null, authenticationModeId: 'api-key',
                content: encryptedSource, metadata: { kind: 'token' },
            }) : null;
            if (encrypted && encrypted.status !== 'written') throw new Error(`Fixture could not connect: ${encrypted.status}`);
            const connected = encrypted ?? await connectFixture(owner.id, syntheticVendorCanary);
            await connectFixture(requester.id, requesterCanary);
            const cloudConsent = { service: 'always_on', purpose: 'cloud_session' } as const;
            const otherConsent = { service: 'always_on', purpose: 'growth_x_publish' } as const;
            const storedContent = { t: 'plain', v: {
                v: 3, name: 'Cursor Cloud', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                hostedWorkerConsents: branch === 'reopen' ? [cloudConsent, otherConsent] : [cloudConsent],
                ...(removesKey ? { createdForCloudSession: true } : {}),
            } } as const;
            const save = (content: object, id = resourceId) => targetApp.inject({
                method: 'POST', url: '/v1/account/saved-secrets/resources', headers: startHeaders,
                payload: {
                    resourceId: id, displayName: 'Cursor Cloud', kind: 'token', encryptionMode: 'plain',
                    storedContent: content,
                    termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                },
            });
            const refreshRetainedCloudCopy = async (credentialRevision: typeof connected.credentialRevision) => {
                const listed = await targetApp.inject({
                    method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1[SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1],
                    headers: startHeaders, payload: { ref, purpose: cloudConsent.purpose },
                });
                expect(listed.statusCode, listed.body).toBe(200);
                const { resources } = SharedHostedCredentialListOutputV1Schema.parse(listed.json());
                expect(resources).toEqual([expect.objectContaining({ resourceId, source: 'qualified_connected_account' })]);
                const [permission] = resources;
                if (!permission) throw new Error('Expected the retained Cursor Cloud permission');
                const updated = await targetApp.inject({
                    method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], headers: startHeaders,
                    payload: {
                        resourceId, expectedRevision: permission.revision, displayName: 'Cursor Cloud', kind: 'token', toMode: 'plain',
                        storedContent: { t: 'plain', v: { ...storedContent.v, cloudSessionCredential: {
                            credentialRevision, values: { apiKey: rotatedVendorCanary },
                        } } },
                        termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                    },
                });
                expect(updated.statusCode, updated.body).toBe(200);
            };
            const replaceEncryptedCursorKey = (credentialRevision: typeof connected.credentialRevision, account: NonNullable<typeof rotated>) =>
                mutateQualifiedConnectedServiceCredential({
                    accountId: owner.id, ref, expectedCredentialRevision: credentialRevision,
                    expectedConfigurationRevision: null,
                    authenticationModeId: 'api-key', metadata: { kind: 'token' },
                    content: sealQualifiedConnectedAccountContentEnvelope({
                        kind: 'credential', accountMode: 'e2ee', material: { type: 'contentRoot', contentRoot: account.rotatedRoot },
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: stamp.getTime() }),
                        randomBytes: tweetnacl.randomBytes, payload: { v: 1, values: { apiKey: rotatedVendorCanary } },
                    }),
                });
            if (!encrypted) {
                const saved = await save(storedContent);
                expect(saved.statusCode, saved.body).toBe(200);
            }
            expect(await db.machine.count({ where: { accountId: owner.id } })).toBe(0);
            // The person picked a Section before starting on Home cloud compute.
            const section = branch === 'filed' ? await db.sessionOrganizationFolder.create({ data: {
                accountId: owner.id, folderKey: 'release', folderHash: hashSessionOrganizationKey('release'),
            } }) : null;
            const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } } as const;
            const creationKey = randomUUID();
            const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==';
            const image = { data: imageData, mimeType: 'image/png' };
            const postPicture = (target: URLSearchParams, headers: typeof startHeaders) => targetApp.inject({
                method: 'POST', url: `/v1/session-input-pictures?${target}`,
                headers: { ...headers, 'content-type': 'application/octet-stream' },
                payload: Buffer.from(imageData, 'base64'),
            });
            const upload = async (target: URLSearchParams, headers: typeof startHeaders) => {
                const response = await postPicture(target, headers);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ uploadId: expect.any(String) });
                return response.json().uploadId as string;
            };
            const draftTarget = new URLSearchParams({ creationKey });
            if (pictures) {
                const envKey = 'HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED';
                const previous = process.env[envKey];
                const refused = await (async () => {
                    vi.stubEnv(envKey, '0');
                    try { return await postPicture(draftTarget, startHeaders); }
                    finally { vi.stubEnv(envKey, previous); }
                })();
                expect(refused.statusCode, refused.body).toBe(404);
                expect(refused.json()).toEqual({ error: 'session_input_picture_target_unavailable' });
            }
            const draftUpload = pictures || branch === 'pictures_send_as_new' ? await upload(draftTarget, startHeaders) : null;
            const startInput = {
                ...(draftUpload ? { creationKey, homePictureUploadIds: [draftUpload] } : {}),
                ...(branch === 'saved_memory' ? { creationKey } : {}),
                agentTarget,
                directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' },
                configuration: {
                    mode: { value: branch === 'live_mode' ? 'plan' : null, updatedAtMs: 0 },
                    model: { value: checksModels ? selectedModelId : null, updatedAtMs: checksModels ? 1 : 0 },
                    permissionIntent: { value: branch === 'default' ? 'default' : 'yolo', updatedAtMs: 1 }, options: {},
                    providerEnvironment: { selection: { savedEnvironmentId: selectedEnvironment } },
                },
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.cursor/cursor-account': { source: 'connected', selection: 'profile', profileId: ref.accountId },
                } },
                initialInput: { text: 'first prompt' },
                ...(section ? { creationKey: 'one-start', organizationPlacement: { sectionId: section.id, tagIds: [] } } : {}),
            };
            if (branch === 'pictures_limit') {
                const abandonedUpload = await upload(draftTarget, startHeaders);
                const markedDraftTarget = new URLSearchParams({ creationKey, beginAttempt: 'true', uploadAttemptId: randomUUID() });
                const uploadIds = await Promise.all(
                    Array.from({ length: 6 }, () => upload(markedDraftTarget, startHeaders)),
                );
                expect(await db.uploadedFile.findUnique({ where: { id: abandonedUpload } })).toBeNull();
                const refused = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                    ...startInput, creationKey, homePictureUploadIds: uploadIds,
                }, startHeaders, targetApp);
                expect.soft(refused.json(), refused.body).toMatchObject({
                    execution: { ok: false, errorCode: 'invalid_parameters' },
                });
                expect.soft(await db.session.count({ where: { accountId: owner.id } })).toBe(0);
                expect.soft(vendorSubmissions).toEqual([]);
                const started = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                    ...startInput, creationKey, homePictureUploadIds: uploadIds.slice(0, 5),
                }, startHeaders, targetApp);
                const reply = SessionSpawnNewHomeActionSuccessV1Schema.parse(started.json().execution.result);
                expect(reply.initialInput.status).toBe('accepted');
                await vi.waitFor(() => expect(vendorSubmissions[0]?.input).toMatchObject({
                    prompt: { text: 'first prompt', images: Array(5).fill(image) },
                }), { timeout: 30_000 });
                const sessionTarget = new URLSearchParams({ sessionId: reply.sessionId });
                const sendIds: string[] = [];
                for (let index = 0; index < 6; index++) sendIds.push(await upload(sessionTarget, startHeaders));
                const refusedSend = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId: reply.sessionId, message: 'Too many pictures', homePictureUploadIds: sendIds,
                }, startHeaders, targetApp);
                expect(refusedSend.json(), refusedSend.body).toMatchObject({
                    execution: { ok: false, errorCode: 'invalid_parameters' },
                });
                expect(vendorSubmissions).toHaveLength(1);
                return;
            }
            if (encrypted) {
                const other = await save({ t: 'plain', v: { ...storedContent.v, hostedWorkerConsents: [otherConsent] } }, randomUUID());
                expect(other.statusCode, other.body).toBe(200);
                const denied = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, startInput, startHeaders, targetApp);
                expect(denied.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
                expect(vendorRequests).toEqual([]);
                expect(await db.session.count({ where: { accountId: owner.id } })).toBe(0);
                if (encryptedPictures) expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
                const saved = await save({ t: 'plain', v: { ...storedContent.v, cloudSessionCredential: {
                    credentialRevision: encrypted.credentialRevision, values: { apiKey: syntheticVendorCanary },
                } } });
                expect(saved.statusCode, saved.body).toBe(200);
                const otherStart = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, { ...startInput, connectedServices: {
                    v: 2, bindingsByServiceId: {
                        'happier.agent.cursor/cursor-account': { source: 'connected', selection: 'profile', profileId: 'other-connection' },
                    },
                } }, startHeaders, targetApp);
                expect(otherStart.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
                const team = await db.team.create({ data: { name: 'Cloud Account teammates' } });
                await db.teamMembership.createMany({ data: [
                    { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
                    { teamId: team.id, accountId: requester.id, role: 'member', status: 'active' },
                ] });
                const borrowed = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, startInput, reopenHeaders, targetApp);
                expect(borrowed.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
                expect(vendorRequests).toEqual([]);
            }
            const unnamedInput = { ...startInput, configuration: {
                ...startInput.configuration, permissionIntent: { value: null, updatedAtMs: 0 },
            } };
            const program = async (permissionModes: ('default')[] | null, limits: Partial<ApiTokenGrantV1> = {}) => ({ authorization: `Bearer ${(await auth.createApiToken({
                accountId: owner.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, 'Starts Sessions'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, permissionModes, ...limits } })).token}` });
            if (branch === 'default') {
                for (const limits of [
                    { actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] } },
                    { targets: { machines: ['another-computer'], sessions: [] } },
                ] satisfies Partial<ApiTokenGrantV1>[]) {
                    const refused = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, startInput, await program(null, limits), targetApp);
                    expect(refused.statusCode, refused.body).toBe(403);
                    expect(refused.json()).toMatchObject({ error: 'credential_scope_denied' });
                }
                expect(vendorRequests).toEqual([]);
                expect(await db.session.count({ where: { accountId: owner.id } })).toBe(0);
                expect(await db.sessionPendingMessage.count({ where: { session: { accountId: owner.id } } })).toBe(0);
            }
            if (branch === 'start_replay') {
                const input = { ...startInput, creationKey: randomUUID() };
                const start = () => invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, input, startHeaders);
                const open = app.openHomeCloudPublisher;
                // Simulate Home shutdown at the handoff to the real publisher host.
                app.openHomeCloudPublisher = options => open({
                    ...options, openSignal: AbortSignal.abort(new PluginError({
                        code: 'target_unavailable', effectAttempted: false,
                    })),
                });
                try {
                    const interrupted = await start();
                    expect(interrupted.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
                } finally {
                    app.openHomeCloudPublisher = open;
                }
                const session = await db.session.findFirstOrThrow({
                    where: { accountId: owner.id }, select: { id: true, active: true },
                });
                expect(session.active).toBe(false);
                const sessionId = session.id;
                const queued = await db.sessionPendingMessage.findMany({ where: { sessionId }, select: { localId: true, status: true } });
                expect(queued).toEqual([{ localId: expect.any(String), status: 'queued' }]);
                expect(vendorRequests).toEqual([]);

                const expectReplay = async () => {
                    const replay = await start();
                    expect(replay.statusCode, replay.body).toBe(200);
                    expect(replay.json()).toMatchObject({ execution: { ok: true } });
                    expect(SessionSpawnNewHomeActionSuccessV1Schema.parse(replay.json().execution.result)).toMatchObject({
                        disposition: 'rejoined', sessionId,
                        initialInput: { status: 'alreadyAccepted', localId: queued[0]!.localId },
                    });
                };
                await Promise.all([expectReplay(), expectReplay()]);
                await vi.waitFor(() => expect(vendorRequests).toEqual([`/v1/environments/${selectedEnvironment}`]), { timeout: 30_000 });
                await expectReplay(); // Rejoin while the vendor Open is still waiting.
                releaseReplayOpen.resolve();
                await vi.waitFor(async () => {
                    const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                    expect(messages.some(message => JSON.stringify(message.content).includes('reply from run-1'))).toBe(true);
                    await expect(db.sessionTurn.findMany({ where: { sessionId }, select: { status: true } }))
                        .resolves.toEqual([{ status: 'completed' }]);
                }, { timeout: 30_000 });

                // A successfully delivered input does not start a retired publisher again.
                const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'lifecycle_control' }, startHeaders);
                expect(stopped.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                const readRetirement = () => db.session.findUniqueOrThrow({
                    where: { id: sessionId }, select: { active: true, publisherGeneration: true },
                });
                const retired = await readRetirement();
                expect(retired.active).toBe(false);
                const beforeReplay = [...vendorRequests];
                await expectReplay();
                await expect(readRetirement()).resolves.toEqual(retired);
                expect(vendorRequests).toEqual(beforeReplay);
                expect(vendorRequests.filter(request => request === `/v1/environments/${selectedEnvironment}`)).toHaveLength(1);
                expect(vendorSubmissions).toEqual([
                    { path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt' } }) },
                ]);
                expect(await db.session.count({ where: { accountId: owner.id } })).toBe(1);
                return;
            }
            if (branch === 'default' || branch === 'saved_default' || branch === 'saved_yolo' || branch === 'encrypted') {
                // A first message that nobody present can let through must not leave a Session behind.
                const refusesStart = async (input: object, headers = startHeaders, errorCode = 'cloud_permission_policy_unsupported') => {
                    const refused = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, input, headers, targetApp);
                    expect(refused.json()).toMatchObject({ execution: { ok: false, effectAttempted: false,
                        errorCode, error: expect.stringContaining('No Session was created') } });
                    expect(vendorRequests).toEqual([]);
                    expect(await db.session.count({ where: { accountId: owner.id } })).toBe(0);
                };
                const savePermission = (permission: string) => db.account.update({ where: { id: owner.id }, data: {
                    settings: storePlainAccountSettingsDbValue({ accountId: owner.id, content: { t: 'plain', v: {
                        sessionDefaultPermissionModeByTargetKey: { 'agent:happier.agent.cursor/cursor': permission },
                    } } }),
                } });
                if (encrypted) {
                    await db.account.update({ where: { id: owner.id }, data: { settings: 'opaque-settings' } });
                    await refusesStart(unnamedInput);
                }
                await refusesStart({ ...startInput, permissionMode: 'read-only' });
                if (!encrypted) {
                    await refusesStart({ ...startInput, permissionMode: 'read-only' }, await program(null));
                    await refusesStart({ ...startInput, permissionMode: 'yolo' }, await program(['default']), 'permission_mode_not_granted');
                    await savePermission('read-only');
                    await refusesStart(unnamedInput);
                    await savePermission(branch === 'saved_yolo' ? 'yolo' : 'default');
                }
            }
            if (branch === 'empty_default') {
                await db.account.update({ where: { id: owner.id }, data: {
                    settings: storePlainAccountSettingsDbValue({ accountId: owner.id, content: { t: 'plain', v: {} } }),
                } });
            }
            if (branch === 'start_disconnect') {
                listenForFollowUp ??= app.listen({ host: '127.0.0.1', port: 0 });
                const url = await listenForFollowUp;
                const input = { ...startInput, creationKey: randomUUID() };
                const payload = JSON.stringify({ v: 1, requestId: `new-session-attempt-${randomUUID()}`, input });
                const responseClosed = Promise.withResolvers<void>();
                app.server.prependOnceListener('request', (_request, response) => {
                    response.once('close', () => responseClosed.resolve());
                });
                const publishing = Promise.withResolvers<{ sessionId: string; error?: unknown }>();
                const open = app.openHomeCloudPublisher;
                app.openHomeCloudPublisher = async options => {
                    const { sessionId } = options.placement;
                    try {
                        expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(1);
                        client.destroy();
                        await responseClosed.promise;
                        await open(options);
                        publishing.resolve({ sessionId });
                    } catch (error) {
                        publishing.resolve({ sessionId, error });
                        throw error;
                    } finally {
                        client.destroy();
                    }
                };
                const client = httpRequest(`${url}/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}`, {
                    method: 'POST', headers: { ...startHeaders, 'content-type': 'application/json' },
                });
                client.on('error', () => {});
                onTestFinished(() => {
                    client.destroy();
                    app.openHomeCloudPublisher = open;
                });
                client.end(payload);
                const { sessionId, error } = await publishing.promise;
                expect(error).toBeUndefined();
                await vi.waitFor(async () => {
                    expect(await db.sessionTurn.findFirst({ where: { sessionId }, select: { status: true } }))
                        .toEqual({ status: 'completed' });
                });
                const replay = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, input, startHeaders);
                expect(replay.json()).toMatchObject({ execution: { ok: true, result: { disposition: 'rejoined', sessionId } } });
                expect(vendorSubmissions).toEqual([
                    { path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt' } }) },
                ]);
                return;
            }
            const modelToken = async (modelId: string | null, accountId = owner.id) => ({
                authorization: `Bearer ${(await auth.createApiToken({
                    accountId, tokenId: randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(accountId, 'Cloud Session models'),
                    grant: { ...API_TOKEN_FULL_GRANT_V1, models: modelId === null ? null : [
                        { agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: null, modelId },
                    ] },
                })).token}`,
            });
            const beforePublicationFailure = reportCloudFailure.mock.calls.length;
            if (publicationWriteFailure) {
                const { target, match, sessionId } = publicationWriteFailure;
                await db.$executeRawUnsafe(`CREATE TRIGGER reject_cloud_publication BEFORE ${target}
                    WHEN ${match} AND ${sessionId} IN (SELECT "id" FROM "Session" WHERE "accountId" = '${owner.id}')
                    BEGIN SELECT RAISE(ABORT, 'fixture cloud publication write failed'); END`);
                onTestFinished(async () => { await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reject_cloud_publication'); });
            }
            const consentedDraft = encryptedPictures ? await upload(draftTarget, startHeaders) : null;
            if (branch === 'saved_memory') {
                const refused = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                    ...startInput, startSettings: { coordinationHelperQuietReport: { afterMinutes: 3 } },
                }, startHeaders, targetApp);
                expect(refused.json(), refused.body).toMatchObject({
                    execution: { ok: false, errorCode: 'cloud_start_settings_unsupported',
                        error: 'One-start work settings are unavailable for Cloud Sessions.', effectAttempted: false },
                });
            }
            const withCollectChoice = branch === 'saved_memory' ? {
                ...startInput, startSettings: { sessionMessageCollect: { afterMinutes: 5 }, coordinationWorkAtOnce: { limit: 3 } },
            } : startInput;
            const started = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1,
                consentedDraft ? { ...startInput, creationKey, homePictureUploadIds: [consentedDraft] }
                    : branch === 'saved_default' || branch === 'saved_yolo' || branch === 'empty_default' ? unnamedInput : withCollectChoice,
                branch === 'default' || branch === 'empty_default' ? await program(['default'])
                    : branch === 'model_start' ? await modelToken(selectedModelId) : startHeaders, targetApp);
            expect(started.statusCode, started.body).toBe(200);
            expect(started.json()).toMatchObject({ execution: {
                ok: true, result: { type: 'success', executionTarget: { kind: 'home' } },
            } });
            const start = SessionSpawnNewHomeActionSuccessV1Schema.parse(started.json().execution.result);
            const { sessionId } = start;
            if (branch === 'encrypted') {
                const { ownerEnvelope } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                expect(ownerEnvelope.v).not.toHaveProperty('workCapacityV1');
            }
            if (branch === 'saved_memory' || branch === 'filed') {
                const { ownerEnvelope } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                expect(ownerEnvelope.v).toMatchObject({ work: { memoryEnabled: branch === 'saved_memory' } });
                if (branch === 'saved_memory') {
                    expect(ownerEnvelope.v.runtime?.sessionMessageCollect).toMatchObject({ afterMinutes: 5 });
                    expect(ownerEnvelope.v.workCapacityV1).toEqual({ v: 1, limit: 3 });
                    const readStartSettings = async () => (await readAdmittedHomeCloudOwnerMetadata({
                        sessionId, ownerAccountId: owner.id,
                    })).ownerEnvelope.v.work?.sessionStartSettingsV1;
                    expect(await readStartSettings()).toEqual({
                        sessionMessageCollect: { source: 'request', value: { afterMinutes: 5 } },
                        coordinationWorkAtOnce: { source: 'request', value: { limit: 3 } },
                    });
                    await db.account.update({ where: { id: owner.id }, data: {
                        settings: storePlainAccountSettingsDbValue({
                            accountId: owner.id, content: { t: 'plain', v: { coordinationAutonomousCheckIn: { afterTurns: 2 } } },
                        }),
                    } });
                    const replay = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                        ...startInput, startSettings: { coordinationHelperQuietReport: { afterMinutes: 5 }, coordinationWorkAtOnce: { limit: 8 } },
                    }, startHeaders, targetApp);
                    expect(replay.json(), replay.body).toMatchObject({ execution: { ok: true, result: { disposition: 'rejoined', sessionId } } });
                    expect(await readStartSettings()).toEqual({
                        sessionMessageCollect: { source: 'request', value: { afterMinutes: 5 } },
                        coordinationWorkAtOnce: { source: 'request', value: { limit: 3 } },
                    });
                    return;
                }
            }
            if (branch === 'refusal') {
                expect(start.initialInput?.status).toBe('accepted');
                await vi.waitFor(async () => {
                    const response = await targetApp.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers: startHeaders });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ pending: [{ deliveryStatus: {
                        status: 'blocked', reason: 'provider_rejected_before_acceptance',
                        runtimeIssueV1: { code: 'credential_unavailable' },
                    } }] });
                    expect(response.body).not.toContain(syntheticVendorCanary);
                }, { timeout: 30_000 });
                expect(vendorRequests).toEqual([`/v1/environments/${selectedEnvironment}`]);
                expect(usedOwnerCredential).toEqual([true]);
                return;
            }
            await db.sessionGrant.create({ data: {
                principalKind: 'account', sessionId, createdByAccountId: owner.id,
                accountId: requester.id, accessLevel: 'edit', canApprovePermissions: true,
            } });
            const readSession = () => db.session.findUniqueOrThrow({ where: { id: sessionId }, select: {
                active: true, accountId: true, runtimeMachineTarget: true, publisherGeneration: true,
            } });
            expect(await readSession(), JSON.stringify({ vendorRequests, hostFailures, diagnosticCodes })).toMatchObject({
                active: true, accountId: owner.id,
                runtimeMachineTarget: { ...start.executionTarget, accountId: owner.id, sessionId },
            });
            if (section) {
                expect(start.organizationPlacement).toEqual({ sectionId: section.id, tagIds: [] });
                await expect(db.sessionFolderAssignment.findUnique({ where: { accountId_sessionId: { accountId: owner.id, sessionId } },
                    select: { folderId: true } })).resolves.toEqual({ folderId: section.id });
                const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders);
                expect(stopped.json()).toMatchObject({ execution: { ok: true, result: { sessionId, stopped: true } } });
                // The caller lost the answer and asks again, after the key was taken back.
                await db.savedSecretResource.deleteMany({ where: { ownerAccountId: owner.id } });
                const vendorCalls = vendorRequests.length;
                const replayed = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, startInput, startHeaders, targetApp);
                expect(replayed.json(), replayed.body).toMatchObject({ execution: { ok: true, result: { disposition: 'rejoined', sessionId } } });
                const fresh = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, { ...startInput, creationKey: 'another-start' }, startHeaders, targetApp);
                expect(fresh.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
                expect(vendorRequests).toHaveLength(vendorCalls);
                expect(await db.session.count({ where: { accountId: owner.id } })).toBe(1);
                return;
            }
            if (branch === 'cancel_before_receipt') {
                await vi.waitFor(async () => expect(await db.sessionTurn.findFirst({
                    where: { sessionId }, select: { status: true },
                })).toEqual({ status: 'completed' }), { timeout: 5000 });
                const sending = invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up' }, startHeaders, targetApp);
                try {
                    await vi.waitFor(() => expect(followUpReceived).toBe(true), { timeout: 5000 });
                    const stopping = invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                    try {
                        await Promise.race([stopping, new Promise(resolve => setTimeout(resolve, 250))]);
                        releaseFollowUpReceipt.resolve();
                        const stopped = await stopping;
                        expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                        expect(vendorRequests.filter(path => path === agentPath + '/runs/run-2/cancel')).toHaveLength(1);
                    } finally {
                        releaseFollowUpReceipt.resolve();
                        await stopping;
                    }
                } finally {
                    releaseFollowUpReceipt.resolve();
                    await sending;
                }
                return;
            }
            if (rotatesDuringStream && encrypted && rotated) {
                const firstRun = agentPath + '/runs/run-1';
                await vi.waitFor(() => expect(vendorRequests).toContain(firstRun + '/stream'), { timeout: 30_000 });
                const replacement = await replaceEncryptedCursorKey(encrypted.credentialRevision, rotated);
                if (replacement.status !== 'written') throw new Error(`Fixture could not replace the key: ${replacement.status}`);
                await refreshRetainedCloudCopy(replacement.credentialRevision);
                replacementSaved = true;
                lateReplyAvailable = true;
                expect(firstCursorStreamSignal?.aborted).toBe(false);
                releaseCursorStream.resolve();
                await vi.waitFor(() => expect(replacementRequests[0]).toEqual({
                    path: firstRun, usesReplacement: true,
                }), { timeout: 5_000 });
                await vi.waitFor(async () => {
                    const replies = await db.sessionMessage.findMany({ where: { sessionId, localId: 'run-1' } });
                    expect(replies).toHaveLength(1);
                    expect(JSON.stringify(replies[0]!.content)).toContain('late Cursor reply');
                }, { timeout: 5_000 });
                expect(vendorSubmissions).toHaveLength(1);
                await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                return;
            }
            const createOwnerSocket = () => {
                const ownerSocket = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                    clientType: 'user-scoped', accountStoredContentCompatibility: evaluateAccountStoredContentSocketCompatibility(
                        buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                    ).evaluation,
                } }), { handshake: { auth: { token: startHeaders.authorization.slice('Bearer '.length) } } });
                registerSocketRpcHandlers({
                    userId: owner.id, socket: ownerSocket as unknown as Socket, io: new Server(),
                    sessionPublisherPresence: presence, cancelHomeCloudTurn: homeCloud.cancelAdmittedTurn,
                    observeHomeCloudTranscript: homeCloud.observeAdmittedTranscript,
                });
                return ownerSocket;
            };
            if (stopsSecondRun) {
                const readTurns = () => db.sessionTurn.findMany({ where: { sessionId }, orderBy: { startedAt: 'asc' },
                    select: { agentTurnId: true, status: true } });
                const first = { agentTurnId: 'run-1', status: 'completed' };
                const second = { agentTurnId: 'run-2', status: 'in_progress' };
                const runPath = agentPath + '/runs/run-2';
                await vi.waitFor(async () => expect(await readTurns()).toEqual([first]), { timeout: 5000 });
                const followup = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'second prompt' }, reopenHeaders);
                expect(followup.json(), followup.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await vi.waitFor(async () => {
                    expect(vendorRequests).toContain(runPath + '/stream');
                    expect(await readTurns()).toEqual([first, second]);
                }, { timeout: 5000 });
                const stopSession = () => invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders);
                const resume = async () => {
                    const opened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders);
                    expect(opened.json(), opened.body).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                };
                if (branch === 'stop_after_restart') {
                    await restartHomeCloud(async () => {
                        await db.sessionGrant.deleteMany({ where: { sessionId, accountId: requester.id } });
                    });
                    const beforeTakeUp = vendorRequests.length;
                    await homeCloud.takeUpRunningTurns([sessionId]);
                    expect(vendorRequests).toHaveLength(beforeTakeUp);
                    expect(await readSession()).toMatchObject({ active: false });
                    const guestStop = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, reopenHeaders);
                    expect(guestStop.json()).toMatchObject({ execution: { ok: false, errorCode: 'session_access_session_not_found' } });
                    const stopped = await stopSession();
                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect(vendorRequests.filter(path => path === runPath + '/cancel')).toHaveLength(1);
                    expect(await readSession()).toMatchObject({ active: false });
                    await resume();
                    await vi.waitFor(async () => expect(await readTurns()).toEqual([first, { ...second, status: 'cancelled' }]),
                        { timeout: 5000 });
                    return;
                }

                const localId = randomUUID();
                const queued = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId, localId, message: 'waiting prompt', requestedAction: { v: 1, kind: 'enqueue' },
                }, startHeaders);
                expect(queued.json(), queued.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                const pending = () => db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } },
                    select: { status: true, deliveryState: true, deliveryFailure: true } });
                const waiting = { status: 'queued', deliveryState: null, deliveryFailure: null };
                expect(await pending()).toEqual(waiting);
                if (branch === 'stop_queued_session') {
                    const stopped = await stopSession();
                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect(await readSession()).toMatchObject({ active: false });
                    expect(vendorSubmissions).toHaveLength(2);
                    expect(await pending()).toEqual(waiting);
                    await resume();
                } else {
                    const acknowledgement = vi.fn();
                    await triggerSocketHandler(createOwnerSocket(), SOCKET_RPC_EVENTS.CALL, {
                        method: `${sessionId}:abort`, params: {},
                    }, acknowledgement);
                    expect(acknowledgement).toHaveBeenCalledExactlyOnceWith({ ok: true, result: { requested: true } });
                    expect(await readSession()).toMatchObject({ active: true });
                }
                expect(vendorRequests.filter(path => path === runPath + '/cancel')).toHaveLength(1);
                await vi.waitFor(async () => {
                    expect(vendorSubmissions).toMatchObject([{}, {}, { input: { prompt: { text: 'waiting prompt' } } }]);
                    expect(await readTurns()).toEqual([
                        first, { ...second, status: 'cancelled' }, { agentTurnId: 'run-3', status: 'completed' },
                    ]);
                    expect(await pending()).toBeNull();
                }, { timeout: 5000 });
                return;
            }
            if (stopsCursor || readsCursor || watchesCursorUsage) {
                if (watchesCursorUsage) {
                    await vi.waitFor(() => expect(vendorUsageRuns).toEqual(['run-1']), { timeout: 30_000 });
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, reopenHeaders, targetApp);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                }
                const agentTurnId = watchesCursorUsage ? 'run-2' : 'run-1';
                const turnWhere = { sessionId, agentTurnId };
                await vi.waitFor(async () => {
                    expect(vendorRequests).toContain(agentPath + '/runs/' + agentTurnId + '/stream');
                    const turn = await db.sessionTurn.findFirst({ where: turnWhere, select: { status: true } });
                    expect(turn).toMatchObject({ status: 'in_progress' });
                }, { timeout: 30_000 });
                const cancelPath = agentPath + '/runs/run-1/cancel';
                const cancelRequests = () => vendorRequests.filter(path => path === cancelPath);
                const readTurns = async () => {
                    const response = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/turns`, headers: startHeaders });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().turns;
                };
                const ownerSocket = createOwnerSocket();
                if (archivesCursor) {
                    const archive = () => app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/archive`,
                        headers: startHeaders, payload: {} });
                    const activeArchive = await archive();
                    expect(activeArchive.statusCode, activeArchive.body).toBe(409);
                    if (branch === 'archive_restart') await restartHomeCloud();
                    const stopping = invoke(SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'lifecycle_control' }, startHeaders);
                    if (branch === 'archive_restart') {
                        try {
                            await vi.waitFor(() => expect(cancelRequests()).toHaveLength(1));
                            await expect(readTurns()).resolves.toMatchObject([{ status: 'in_progress' }]);
                        } finally {
                            finishCursorCancellation.resolve();
                            await stopping;
                        }
                    }
                    const stopped = await stopping;
                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect(cancelRequests()).toHaveLength(1);
                    const archived = await archive();
                    expect(archived.statusCode, archived.body).toBe(200);
                    const stoppedTurn = {
                        agentTurnId: 'run-1', status: 'cancelled',
                        lastRuntimeIssue: branch === 'archive_refused' ? { code: SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE } : null,
                    };
                    const expectArchivedTurn = async () => {
                        await expect(readTurns()).resolves.toMatchObject([stoppedTurn]);
                        const messages = await app.inject({
                            method: 'GET', url: `/v1/sessions/${sessionId}/messages?role=event`,
                            headers: { ...startHeaders, ...currentAccountStoredContentCompatibilityHeaders },
                        });
                        expect(messages.statusCode, messages.body).toBe(200);
                        const markers = (messages.json().messages as Array<{ localId: string }>)
                            .filter(message => message.localId === 'run-1:turn_cancelled');
                        if (branch === 'archive_refused') expect(markers).toEqual([]);
                        else expect(markers).toMatchObject([{
                            content: { t: 'plain', v: { content: { data: { type: 'turn_cancelled', id: 'run-1' } } } },
                        }]);
                    };
                    await expectArchivedTurn();
                    await restartHomeCloud();
                    await expectArchivedTurn();
                    expect(cancelRequests()).toHaveLength(1);
                    expect(vendorSubmissions).toHaveLength(1);
                    if (branch !== 'archive_send') return;
                    cancelledRunVisible = true;
                    const unarchived = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/unarchive`, headers: startHeaders });
                    expect(unarchived.statusCode, unarchived.body).toBe(200);
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'fresh prompt' }, startHeaders);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    await vi.waitFor(async () => expect(await readTurns()).toMatchObject([
                        { agentTurnId: 'run-1', status: 'cancelled' },
                        { agentTurnId: 'run-2', status: 'completed' },
                    ]), { timeout: 5000 });
                    expect(vendorSubmissions).toMatchObject([
                        {}, { path: agentPath + '/runs', input: { prompt: { text: 'fresh prompt' } } },
                    ]);
                    const messages = await db.sessionMessage.findMany({ where: { sessionId, localId: 'run-2' } });
                    expect(messages).toHaveLength(1);
                    expect(JSON.stringify(messages[0]?.content)).toContain('reply from run-2');
                    return;
                }
                if (branch === 'live_mode') {
                    const {
                        applyAcpConfigOptionIntentSessionMetadata, applyAcpSessionModeIntentSessionMetadata, applyModelIntentSessionMetadata,
                    } = await import('@happier-dev/agents/session/state/metadataWriters');
                    const {
                        createSessionOwnerMetadataV1, projectAdmittedSessionOwnerCompatibilityViewV1,
                        createPlainSessionOwnerMetadataEnvelopeV1,
                    } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
                    const { updateAdmittedSessionMetadataEnvelopeTuple } = await import('@/app/session/sessionWriteService');
                    const chooseConfiguration = async (modeId: string, updatedAt: number, thinking?: string) => {
                        const now = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                        const metadata = projectAdmittedSessionOwnerCompatibilityViewV1({
                            sharedMetadata: now.admittedSharedMetadata, ownerMetadata: now.ownerEnvelope.v,
                        });
                        const modeIntent = applyAcpSessionModeIntentSessionMetadata(metadata, { v: 1, modeId, updatedAt });
                        const next = createSessionOwnerMetadataV1({ metadata: !thinking ? modeIntent
                            : applyAcpConfigOptionIntentSessionMetadata(applyModelIntentSessionMetadata(modeIntent, {
                                v: 1, updatedAt, selection: {
                                    agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: null, modelId: selectedModelId,
                                },
                            }), { configId: 'thinking', value: thinking, updatedAt }),
                        });
                        if (!next.ok) throw new Error(JSON.stringify(next));
                        const saved = await updateAdmittedSessionMetadataEnvelopeTuple({
                            mode: 'owner', actorUserId: owner.id, sessionId, metadataLayoutVersion: 1,
                            expectedOwnerMetadata: now.ownerEnvelope,
                            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(next.ownerMetadata),
                            sharedMetadata: now.sharedMetadata, agentState: now.agentState,
                        });
                        expect(saved.ok).toBe(true);
                    };
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'waiting prompt' }, startHeaders);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    expect(vendorSubmissions).toHaveLength(1);
                    const timestamp = Date.now();
                    await chooseConfiguration('plan', timestamp, 'low');
                    await chooseConfiguration('agent', timestamp + 1, 'high');
                    lateReplyAvailable = true;
                    releaseCursorStream.resolve();
                    await vi.waitFor(() => expect(vendorSubmissions).toHaveLength(2), { timeout: 5000 });
                    expect(vendorSubmissions).toMatchObject([
                        { input: { mode: 'plan' } },
                        { input: {
                            mode: 'agent', prompt: { text: 'waiting prompt' },
                            model: { id: selectedModelId, params: [{ id: 'thinking', value: 'high' }] },
                        } },
                    ]);
                    await vi.waitFor(async () => {
                        const { ownerEnvelope } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                        expect(ownerEnvelope.v).toMatchObject({ runtime: { sessionModesV2: { currentModeId: 'agent' } } });
                    }, { timeout: 5000 });
                    await chooseConfiguration('unavailable-fixture-mode', timestamp + 2);
                    const refused = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'keep this prompt' }, startHeaders);
                    expect(refused.json(), refused.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    await vi.waitFor(async () => {
                        const response = await targetApp.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers: startHeaders });
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.json()).toMatchObject({ pending: [{ deliveryStatus: {
                            status: 'blocked', reason: 'runtime_config_blocked', runtimeIssueV1: { code: 'cursor_cloud_mode_unavailable' },
                        } }] });
                    }, { timeout: 5000 });
                    expect(vendorSubmissions).toHaveLength(2);
                    return;
                }
                if (refusesCursorTurnStop) {
                    const secondSocket = createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                        userId: requester.id, clientType: 'session-scoped', authAuthority: 'present_user',
                        accountStoredContentCompatibility: evaluateAccountStoredContentSocketCompatibility(
                            buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                        ).evaluation,
                    } });
                    const secondConnection = {
                        connectionType: 'session-scoped' as const, userId: requester.id, sessionId,
                        socket: secondSocket as unknown as Socket,
                    };
                    eventRouter.addConnection(requester.id, secondConnection);
                    onTestFinished(() => eventRouter.removeConnection(requester.id, secondConnection));
                    const acknowledgement = vi.fn();
                    const stop = (reply: typeof acknowledgement) => triggerSocketHandler(ownerSocket, SOCKET_RPC_EVENTS.CALL, {
                        method: `${sessionId}:abort`, params: {},
                    }, reply);
                    const readMessages = async (headers = startHeaders) => {
                        const messages = await app.inject({
                            method: 'GET', url: `/v1/sessions/${sessionId}/messages`, headers,
                        });
                        expect(messages.statusCode, messages.body).toBe(200);
                        return messages;
                    };
                    const stopping = stop(acknowledgement);
                    try {
                        await vi.waitFor(() => expect(cancelRequests()).toHaveLength(1));
                        await vi.waitFor(() => expect(acknowledgement).toHaveBeenCalledExactlyOnceWith({
                            ok: true, result: { requested: true },
                        }));
                        await expect(readTurns()).resolves.toMatchObject([{ status: 'in_progress' }]);
                        expect((await readMessages()).body).not.toContain(cursorStopRefusal);
                        if (branch === 'turn_stop_completed') {
                            releaseCursorStream.resolve();
                            await vi.waitFor(async () => expect(await readTurns()).toMatchObject([{ status: 'completed' }]), { timeout: 5000 });
                        }
                    } finally {
                        finishCursorCancellation.resolve();
                        await stopping;
                    }
                    await cursorCancelRefusalRead.promise;
                    if (branch === 'turn_stop_completed') {
                        const { body } = await readMessages();
                        expect(body).toContain('Completed answer');
                        expect(body).not.toContain(cursorStopRefusal);
                        expect(await readTurns()).toMatchObject([{ status: 'completed' }]);
                        return;
                    }
                    const notice = expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                        meta: expect.objectContaining({
                            runtimeIssueV1: expect.objectContaining({ code: 'provider_endpoint_auth_required' }),
                            runtimeIssueHasNativeReason: true,
                        }),
                    }) } });
                    await vi.waitFor(() => {
                        expect(secondSocket.emit).toHaveBeenCalledWith('update', expect.objectContaining({
                            body: expect.objectContaining({ t: 'new-message', sid: sessionId, message: notice }),
                        }));
                    }, { timeout: 5000 });
                    for (const headers of [startHeaders, reopenHeaders]) {
                        const messages = await readMessages(headers);
                        expect(messages.json().messages).toEqual(expect.arrayContaining([notice]));
                        expect(messages.body).toContain(cursorStopRefusal);
                        expect(messages.body).not.toContain(syntheticVendorCanary);
                    }
                    await expect(readTurns()).resolves.toMatchObject([{ status: 'in_progress' }]);
                    const retry = vi.fn();
                    await stop(retry);
                    expect(retry).toHaveBeenCalledExactlyOnceWith({ ok: true, result: { requested: true } });
                    expect(cancelRequests()).toHaveLength(2);
                    await vi.waitFor(async () => expect(await readTurns()).toMatchObject([{ status: 'cancelled' }]), { timeout: 5000 });
                    return;
                }
                if (branch === 'turn_stop') {
                    const executor = createActionExecutor({
                        sessionTurnCancel: async ({ sessionId: targetId }) => {
                            const acknowledgement = vi.fn<(reply: { ok: true; result: unknown }) => void>();
                            await triggerSocketHandler(ownerSocket, SOCKET_RPC_EVENTS.CALL, {
                                method: `${targetId}:abort`, params: {},
                            }, acknowledgement);
                            const reply = acknowledgement.mock.lastCall?.[0];
                            expect(reply?.ok).toBe(true);
                            return reply?.result;
                        },
                    });
                    expect.soft(await executor.execute(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId }, {
                        surface: 'ui', authority: 'present_user',
                    })).toMatchObject({ ok: true, result: { requested: true } });
                    expect(cancelRequests()).toHaveLength(1);
                    await vi.waitFor(async () => expect(await readTurns()).toMatchObject([{ status: 'cancelled' }]), { timeout: 5000 });
                    await vi.waitFor(async () => {
                        const stoppedMarker = await db.sessionMessage.findMany({
                            where: { sessionId, localId: 'run-1:turn_cancelled' }, select: { content: true },
                        });
                        expect(stoppedMarker).toMatchObject([{
                            content: { t: 'plain', v: { content: { data: { type: 'turn_cancelled', id: 'run-1' } } } },
                        }]);
                    }, { timeout: 5000 });
                    await expect(readSession()).resolves.toMatchObject({ active: true });
                    return;
                }
                if (watchesCursorUsage) {
                    const { turnId } = await db.sessionTurn.findFirstOrThrow({ where: turnWhere });
                    lateReplyAvailable = true;
                    const observation = vi.fn();
                    await triggerSocketHandler(ownerSocket, SOCKET_RPC_EVENTS.CALL, {
                        method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`, params: {},
                    }, observation);
                    expect(observation).toHaveBeenCalledExactlyOnceWith({ ok: true, result: { status: 'observed' } });
                    await expect(db.sessionTurn.findFirstOrThrow({ where: turnWhere, select: { status: true } }))
                        .resolves.toEqual({ status: 'completed' });
                    await vi.waitFor(async () => {
                        await expect(db.usageEvent.findMany({ where: { sessionId }, select: {
                            turnId: true, inputTokens: true, outputTokens: true, totalTokens: true,
                        } })).resolves.toEqual([{ turnId, inputTokens: 7, outputTokens: 3, totalTokens: 10 }]);
                    });
                    const priorUses = new Set(sendCredentialUses.map(({ id }) => id));
                    expect(terminalCredentialUses.filter(({ id }) => !priorUses.has(id)))
                        .toContainEqual(expect.objectContaining({ actorAccountId: owner.id }));
                    expect(usageCredentialUses.map(({ actorAccountId }) => actorAccountId)).toEqual([requester.id]);
                    expect(sendCredentialUses).toContainEqual(expect.objectContaining({
                        actorAccountId: requester.id, summary: usageCredentialUses[0]?.summary,
                    }));
                    expect(vendorUsageRuns).toEqual(['run-1', 'run-2']);
                    return;
                }
                if (readsCursor) {
                    const [{ turnId }] = await readTurns();
                    const refresh = async (result: object = { status: 'observed' }) => {
                        const reply = vi.fn();
                        await triggerSocketHandler(ownerSocket, SOCKET_RPC_EVENTS.CALL, {
                            method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`, params: {},
                        }, reply);
                        expect(reply).toHaveBeenCalledExactlyOnceWith({ ok: true, result });
                    };
                    const readProgress = async () => {
                        const { sharedMetadata } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                        return (JSON.parse(sharedMetadata.ciphertext) as { sessionTurnProgressV1?: unknown }).sessionTurnProgressV1;
                    };
                    await refresh();
                    expect(await readProgress()).toBeUndefined();

                    if (removesKey) {
                        const requestCount = vendorRequests.length;
                        await expect(deleteQualifiedConnectedServiceCredential({
                            accountId: owner.id, ref, expectedStorageMode: 'plain', cleanupGroupReferences: true,
                        })).resolves.toMatchObject({ status: 'deleted' });
                        await vi.waitFor(async () => expect(await readProgress()).toMatchObject({
                            turnId, phase: 'retrying', reason: 'authentication_required',
                        }), { timeout: 30_000 });
                        expect(vendorRequests).toHaveLength(requestCount);
                        await expect(readTurns()).resolves.toMatchObject([{ turnId, status: 'in_progress' }]);

                        await connectFixture(owner.id, rotatedVendorCanary);
                        await refresh({ status: 'unavailable', code: 'cloud_credential_missing' });
                        expect(vendorRequests).toHaveLength(requestCount);
                        // The account detail's Allow creates a new Home credential for this connected account.
                        const restored = await save(storedContent, randomUUID());
                        expect(restored.statusCode, restored.body).toBe(200);
                        replacementSaved = true;
                        lateReplyAvailable = true;
                        expect(firstCursorStreamSignal?.aborted).toBe(false);
                        await vi.waitFor(async () => expect(await readTurns()).toMatchObject([{ turnId, status: 'completed' }]),
                            { timeout: 35_000 });
                        expect(replacementRequests).toContainEqual({ path: agentPath + '/runs/run-1', usesReplacement: true });
                        const messages = await db.sessionMessage.findMany({ where: { sessionId, localId: 'run-1' } });
                        expect(messages).toHaveLength(1);
                        expect(JSON.stringify(messages[0].content)).toContain('late Cursor reply');
                        expect(await readProgress()).toBeUndefined();
                        expect(vendorSubmissions).toHaveLength(1);
                        return;
                    }

                    runReadStatus = 401;
                    await refresh({ status: 'unavailable', code: 'credential_unavailable' });
                    await vi.waitFor(async () => expect(await readProgress()).toMatchObject({
                        turnId, phase: 'retrying', reason: 'authentication_required',
                    }), { timeout: 5_000 });
                    await expect(readTurns()).resolves.toMatchObject([{ turnId, status: 'in_progress' }]);

                    runReadStatus = 200;
                    expect(usedOwnerCredential.length).toBeGreaterThan(0);
                    expect(usedOwnerCredential.every(Boolean)).toBe(true);
                    const replacement = await mutateQualifiedConnectedServiceCredential({
                        accountId: owner.id, ref, expectedCredentialRevision: connected.credentialRevision,
                        expectedConfigurationRevision: null, authenticationModeId: 'api-key',
                        content: { t: 'plain', v: { v: 1, values: { apiKey: rotatedVendorCanary } } },
                        metadata: { scopes: [] },
                    });
                    expect(replacement.status).toBe('written');
                    replacementSaved = true;
                    lateReplyAvailable = true;
                    expect(firstCursorStreamSignal?.aborted).toBe(false);
                    releaseCursorStream.resolve();
                    await vi.waitFor(() => expect(replacementRequests[0]).toEqual({
                        path: agentPath + '/runs/run-1', usesReplacement: true,
                    }), { timeout: 5_000 });
                    await vi.waitFor(async () => expect(await readTurns()).toMatchObject([{ turnId, status: 'completed' }]),
                        { timeout: 5_000 });

                    const send = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                    expect(send.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    const secondRun = agentPath + '/runs/run-2';
                    await vi.waitFor(async () => {
                        expect(vendorRequests).toContain(secondRun + '/stream');
                        expect(await readTurns()).toEqual(expect.arrayContaining([
                            expect.objectContaining({ agentTurnId: 'run-2', status: 'in_progress' }),
                        ]));
                    }, { timeout: 5_000 });
                    const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders);
                    expect(stopped.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect(vendorRequests.filter(path => path === secondRun + '/cancel')).toHaveLength(1);
                    await expect(readSession()).resolves.toMatchObject({ active: false });

                    replyAfterReopening = true;
                    const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders);
                    expect(reopened.json()).toMatchObject({ execution: { ok: true } });
                    await refresh();
                    const messages = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/messages`, headers: startHeaders });
                    expect(messages.statusCode).toBe(200);
                    expect(messages.body).toContain('reply from run-2');
                    for (const canary of [syntheticVendorCanary, rotatedVendorCanary]) expect(messages.body).not.toContain(canary);
                    expect(replacementRequests).toContainEqual({ path: secondRun, usesReplacement: true });
                    expect(replacementRequests.every(request => request.usesReplacement)).toBe(true);
                    expect(submissionsWithRotatedKey).toEqual([false, true]);
                    expect(await readProgress()).toBeUndefined();
                    return;
                }
                async function resumeAndExpectNextPrompt() {
                    const resumed = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders);
                    expect(resumed.json(), resumed.body).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'next prompt' }, startHeaders);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    await vi.waitFor(() => expect(vendorSubmissions).toMatchObject([
                        {}, { path: agentPath + '/runs', input: { prompt: { text: 'next prompt' } } },
                    ]), { timeout: 5000 });
                }
                if (branch === 'cancel_silent') {
                    const beforeFailures = reportCloudFailure.mock.calls.length;
                    const stopping = invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders);
                    try {
                        await vi.waitFor(() => expect(cancelRequests()).toHaveLength(1));
                        await vi.waitFor(async () => expect(await readSession()).toMatchObject({ active: false }), { timeout: 5000 });
                        expect((await stopping).json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                        await expect(readTurns()).resolves.toMatchObject([{
                            status: 'cancelled', lastRuntimeIssue: { code: SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE },
                        }]);
                        await resumeAndExpectNextPrompt();
                    } finally {
                        finishCursorCancellation.resolve();
                        await stopping;
                    }
                    await vi.waitFor(() => expect(reportCloudFailure.mock.calls.slice(beforeFailures))
                        .toContainEqual([expect.objectContaining({ code: 'credential_unavailable' })]));
                    return;
                }
                const isRefused = branch !== 'cancel';
                if (isRefused) {
                    const outsiderStop = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, outsiderHeaders);
                    expect(outsiderStop.json()).toMatchObject({
                        execution: { ok: false, errorCode: 'session_access_session_not_found' },
                    });
                    expect(cancelRequests()).toHaveLength(0);
                    await expect(readSession()).resolves.toMatchObject({ active: true });
                    if (branch === 'cancel_removed') {
                        await expect(deleteQualifiedConnectedServiceCredential({
                            accountId: owner.id, ref, expectedStorageMode: 'plain', cleanupGroupReferences: true,
                        })).resolves.toMatchObject({ status: 'deleted' });
                    }
                    const refuseTurnStop = vi.fn();
                    await triggerSocketHandler(ownerSocket, SOCKET_RPC_EVENTS.CALL,
                        { method: `${sessionId}:abort`, params: { reason: 'user' } }, refuseTurnStop);
                    expect(refuseTurnStop).toHaveBeenCalledExactlyOnceWith({
                        ok: true, result: expect.objectContaining({
                            ok: false, errorCode: branch === 'cancel_removed' ? 'cloud_credential_missing' : 'credential_unavailable',
                        }),
                    });
                    await expect(readTurns()).resolves.toMatchObject([{ status: 'in_progress' }]);
                    await expect(readSession()).resolves.toMatchObject({ active: true });
                }
                const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders);
                expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { sessionId, stopped: true } } });
                expect(cancelRequests()).toHaveLength(branch === 'cancel_removed' ? 0 : isRefused ? 2 : 1);
                await expect(readSession()).resolves.toMatchObject({ active: false });
                expect(vendorSubmissions).toHaveLength(1);
                if (!isRefused) {
                    const turns = await readTurns();
                    expect(turns).toMatchObject([{ status: 'in_progress' }]);
                    const { ownerEnvelope } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                    expect(ownerEnvelope.v.runtime?.cloudStopAcceptedTurnId).toBe(turns[0].turnId);
                    cancelledRunVisible = true;
                    await resumeAndExpectNextPrompt();
                    await vi.waitFor(async () => expect(await readTurns()).toMatchObject([
                        { agentTurnId: 'run-1', status: 'cancelled' },
                        { agentTurnId: 'run-2', status: 'completed' },
                    ]), { timeout: 5000 });
                    return;
                }
                const cancellation = {
                    status: 'cancelled', lastRuntimeIssue: { code: SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE },
                    transcriptAnchors: { userMessageSeqs: [expect.any(Number)] },
                };
                await expect(readTurns()).resolves.toMatchObject([cancellation]);
                const { sharedMetadata } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                expect(JSON.parse(sharedMetadata.ciphertext)).not.toHaveProperty('sessionTurnProgressV1');

                const archived = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/archive`,
                    headers: startHeaders, payload: {} });
                expect(archived.statusCode, archived.body).toBe(200);
                const unarchived = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/unarchive`, headers: startHeaders });
                expect(unarchived.statusCode, unarchived.body).toBe(200);
                if (branch === 'cancel_removed') {
                    await connectFixture(owner.id, syntheticVendorCanary);
                    const restored = await app.inject({
                        method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], headers: startHeaders,
                        payload: { resourceId, expectedRevision: 2, displayName: 'Cursor Cloud', kind: 'token', storedContent },
                    });
                    expect(restored.statusCode, restored.body).toBe(200);
                }
                const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders);
                expect(reopened.json(), reopened.body).toMatchObject({ execution: { ok: true } });
                await expect(readSession()).resolves.toMatchObject({ active: true });
                await expect(readTurns()).resolves.toMatchObject([cancellation]);

                lateReplyAvailable = true;
                const observation = vi.fn();
                await triggerSocketHandler(ownerSocket, SOCKET_RPC_EVENTS.CALL, {
                    method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`, params: {},
                }, observation);
                expect(observation).toHaveBeenCalledExactlyOnceWith({ ok: true, result: { status: 'observed' } });
                const messages = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/messages`, headers: startHeaders });
                expect(messages.statusCode, messages.body).toBe(200);
                expect(messages.body).toContain('first prompt');
                expect(messages.body).toContain('late Cursor reply');
                await expect(readTurns()).resolves.toMatchObject([cancellation]);
                await expect(readSession()).resolves.toMatchObject({ active: true });
                expect(vendorSubmissions).toHaveLength(1);
                return;
            }
            const waitForReply = (text: string) => vi.waitFor(async () => {
                const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                const committed = messages.map(message => JSON.stringify(message.content));
                const replyFound = committed.some(content => content.includes(text));
                if (!replyFound) {
                    const pending = await db.sessionPendingMessage.findMany({ where: { sessionId }, select: {
                        status: true, deliveryState: true, deliveryBlockedReason: true,
                    } });
                    const turns = await db.sessionTurn.findMany({ where: { sessionId }, select: { status: true } });
                    expect(replyFound, JSON.stringify({ vendorRequests, pending, turns, hostFailures, diagnosticCodes })).toBe(true);
                }
                expect(committed.some(content => content.includes(syntheticVendorCanary))).toBe(false);
                expect(committed.some(content => content.includes(rotatedVendorCanary))).toBe(false);
            }, { timeout: 30_000 });
            const readPending = async () => (await targetApp.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers: startHeaders,
            })).json().pending;
            const endRuntime = async () => {
                const ended = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'lifecycle_control' }, startHeaders, targetApp);
                expect(ended.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
            };
            if (streamsFirstAnswer) {
                try {
                    await vi.waitFor(() => expect(openingPushes?.mock.calls.some(([{ payload }]) =>
                        payload.type === 'transcript-stream-segment' && payload.sessionId === sessionId
                        && JSON.stringify(payload.message.content).includes('reply from '))).toBe(true), { timeout: 10_000 });
                } finally {
                    releaseCursorStream.resolve();
                }
                const failureIssue = { code: 'session_cloud_answer_save_failed', status: 'failed' };
                const expectedStatus = streamedAnswerFails ? 'failed' : 'completed';
                const firstTurn = await vi.waitFor(async () => {
                    const turn = await db.sessionTurn.findFirstOrThrow({ where: { sessionId, agentTurnId: 'run-1' } });
                    expect(turn.status).not.toBe('in_progress');
                    return turn;
                });
                const terminalPushes = () => turnPushes?.mock.calls.flatMap(([{ payload: { body } }]) =>
                    body.t === 'update-session' && body.id === sessionId && body.latestTurnId === firstTurn.turnId
                    && (body.latestTurnStatus === 'failed' || body.latestTurnStatus === 'completed') ? [body] : []) ?? [];
                await vi.waitFor(() => expect(terminalPushes().length).toBeGreaterThan(0));
                expect.soft(firstTurn.status).toBe(expectedStatus);
                const reloadTurns = async () => {
                    const response = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/turns`, headers: startHeaders });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().turns;
                };
                const firstTurnStatus = { agentTurnId: 'run-1', status: expectedStatus,
                    lastRuntimeIssue: streamedAnswerFails ? expect.objectContaining(failureIssue) : null };
                expect.soft(await reloadTurns()).toMatchObject([firstTurnStatus]);

                const readAgentRows = async () => {
                    const response = await app.inject({
                        method: 'GET', url: `/v1/sessions/${sessionId}/messages?role=agent`,
                        headers: { ...startHeaders, ...currentAccountStoredContentCompatibilityHeaders },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return (response.json().messages as Array<{ content: unknown }>).map(({ content }) => JSON.stringify(content));
                };
                const firstAgentRows = await readAgentRows();
                expect.soft(firstAgentRows.filter(row => row.includes(firstReply))).toHaveLength(streamedAnswerFails ? 0 : 1);
                if (!streamedAnswerFails) expect.soft(firstAgentRows.filter(row => row.includes('"type":"tool-call"'))).toHaveLength(0);
                await vi.waitFor(() => expect(reportCloudFailure.mock.calls.slice(beforePublicationFailure).map(([error]) => error))
                    .toContainEqual(expect.objectContaining({ name: 'RuntimeTranscriptRequiredAdmissionError',
                        ...(streamedAnswerFails
                            ? { eventKind: 'transcript-message-committed', reason: 'streamed_final_not_durable' }
                            : { eventKind: 'tool-call' }),
                    })), { timeout: 10_000 });
                await db.$executeRawUnsafe('DROP TRIGGER reject_cloud_publication');

                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await waitForReply('reply from run-2');
                const bothTurns = [firstTurnStatus, { agentTurnId: 'run-2', status: 'completed', lastRuntimeIssue: null }];
                await vi.waitFor(async () => expect(await reloadTurns()).toMatchObject([
                    firstTurnStatus, bothTurns[1],
                ]));
                for (const push of terminalPushes()) {
                    expect.soft(push).toMatchObject({
                        latestTurnStatus: expectedStatus,
                        lastRuntimeIssue: streamedAnswerFails ? expect.objectContaining(failureIssue) : null,
                    });
                }
                if (streamedAnswerFails) {
                    const readyRow = await db.sessionMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId: `ready:${firstTurn.turnId}` } },
                    });
                    expect(readyRow).toBeNull();
                }
                await restartHomeCloud();
                expect.soft(await reloadTurns()).toMatchObject(bothTurns);
                expect((await readAgentRows()).filter(row => row.includes('reply from run-2'))).toHaveLength(1);
                expect(vendorSubmissions).toHaveLength(2);
                return;
            }
            if (branch === 'answer_and_pull_request' || pullRequestOnly) {
                if (!pullRequestOnly) await waitForReply('reply from run-1');
                await waitForReply(pullRequestUrl);
                const readTurns = async (): Promise<SessionTurnV1[]> => {
                    const response = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/turns`, headers: startHeaders });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().turns;
                };
                const readAgentRows = async () => {
                    const response = await app.inject({
                        method: 'GET', url: `/v1/sessions/${sessionId}/messages?role=agent`,
                        headers: { ...startHeaders, ...currentAccountStoredContentCompatibilityHeaders },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().messages as Array<{ seq: number; content: unknown }>;
                };
                const pullRequests = async () => (await readAgentRows())
                    .filter(row => JSON.stringify(row.content).includes(pullRequestUrl))
                    .map(row => row.seq).sort((a, b) => a - b);
                const [firstLink] = await pullRequests();
                const answer = pullRequestOnly ? firstLink : (await readAgentRows())
                    .find(row => JSON.stringify(row.content).includes(firstReply))?.seq;
                expect(answer).toEqual(expect.any(Number));
                expect(await pullRequests()).toEqual([firstLink]);
                const first = {
                    agentTurnId: 'run-1', status: 'completed', lastRuntimeIssue: null,
                    transcriptAnchors: { finalAssistantMessageSeq: answer },
                };
                await vi.waitFor(async () => expect(await readTurns()).toMatchObject([first]));
                if (!pullRequestOnly) return;
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await vi.waitFor(async () => {
                    const turns = await readTurns();
                    expect(turns).toHaveLength(2);
                    expect(turns[1]?.status).not.toBe('in_progress');
                });
                const both = [first, {
                    agentTurnId: 'run-2', status: 'completed', lastRuntimeIssue: null,
                    transcriptAnchors: { finalAssistantMessageSeq: expect.any(Number) },
                }];
                expect(await readTurns()).toMatchObject(both);
                const anchors = (await readTurns()).map(turn => turn.transcriptAnchors?.finalAssistantMessageSeq);
                expect(new Set(anchors).size).toBe(2);
                expect(await pullRequests()).toEqual(anchors);

                await endRuntime();
                await restartHomeCloud();
                const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                expect(reopened.json(), reopened.body).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                const observed = vi.fn();
                await triggerSocketHandler(createOwnerSocket(), SOCKET_RPC_EVENTS.CALL, {
                    method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`, params: {},
                }, observed);
                expect(observed).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
                expect(await readTurns()).toMatchObject(both);
                expect(await pullRequests()).toEqual(anchors);
                expect(vendorSubmissions).toHaveLength(2);
                return;
            }
            if (publicationWriteFailure) {
                const failures = () => reportCloudFailure.mock.calls.slice(beforePublicationFailure).map(([error]) => error);
                const expectedFailure = branch === 'conversation_id_write'
                    ? expect.objectContaining({ name: 'PrismaClientKnownRequestError', code: 'P2003',
                        message: expect.stringContaining('prisma.session.updateMany()') })
                    : answerWriteFails || otherRowFails ? expect.objectContaining({
                        name: 'RuntimeTranscriptRequiredAdmissionError', reason: 'durable_enqueue_failed',
                        cause: expect.objectContaining({ name: 'PluginError', code: 'internal' }),
                    }) : expect.objectContaining({ name: 'PluginError', code: 'internal' });
                const reopen = async () => {
                    const response = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                    expect(response.json(), response.body).toMatchObject({ execution: { ok: true } });
                };
                const readTurns = async (): Promise<SessionTurnV1[]> => {
                    const response = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/turns`, headers: startHeaders });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().turns;
                };
                const readReplyMessages = async () => {
                    const response = await app.inject({
                        method: 'GET', url: `/v1/sessions/${sessionId}/messages?role=agent`,
                        headers: { ...startHeaders, ...currentAccountStoredContentCompatibilityHeaders },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return SessionMessagesPageV1Schema.parse(response.json()).messages;
                };
                const readReplyIds = async () => (await readReplyMessages()).map(message => message.localId).sort();
                const observeTranscript = async () => {
                    const socket = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                        clientType: 'user-scoped', accountStoredContentCompatibility: evaluateAccountStoredContentSocketCompatibility(
                            buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                        ).evaluation,
                    } }), { handshake: { auth: { token: startHeaders.authorization.slice('Bearer '.length) } } });
                    registerSocketRpcHandlers({
                        userId: owner.id, socket: socket as unknown as Socket, io: new Server(),
                        sessionPublisherPresence: presence, observeHomeCloudTranscript: homeCloud.observeAdmittedTranscript,
                    });
                    const reply = vi.fn();
                    await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, {
                        method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`, params: {},
                    }, reply);
                    expect(reply).toHaveBeenCalledTimes(1);
                    return reply.mock.lastCall?.[0];
                };
                const observed = { ok: true, result: { status: 'observed' } };
                const observe = async () => expect(await observeTranscript()).toEqual(observed);
                if (answersQueued) {
                    await waitForReply('reply from run-1');
                    const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    for (const message of ['first waiting prompt', 'second waiting prompt', 'third waiting prompt']) {
                        const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message }, startHeaders, targetApp);
                        expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    }
                    expect(await readPending()).toHaveLength(3);
                    expect(vendorSubmissions).toHaveLength(1);
                    await reopen();
                }
                await vi.waitFor(() => expect(failures()).toEqual([expectedFailure]), { timeout: 10_000 });
                if (admissionWriteFails) {
                    const [first] = await readPending();
                    expect(vendorSubmissions).toEqual([]);
                    expect(await readTurns()).toEqual([]);
                    expect.soft(first).toMatchObject({ localId: expect.any(String), deliveryStatus: { status: 'queued' } });
                    await db.$executeRawUnsafe('DROP TRIGGER reject_cloud_publication');
                    if (branch === 'admission_write_open') {
                        const generation = (await readSession()).publisherGeneration;
                        await reopen();
                        await waitForReply('reply from run-1');
                        await vi.waitFor(async () => expect(await readTurns()).toMatchObject([
                            { agentTurnId: 'run-1', status: 'completed' },
                        ]));
                        await vi.waitFor(async () => expect(await readPending()).toEqual([]));
                        expect((await readSession()).publisherGeneration).toBe(generation);
                        expect(vendorSubmissions.map(({ input }) => input)).toMatchObject([
                            { prompt: { text: 'first prompt' } },
                        ]);
                        return;
                    }
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1,
                        { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    await vi.waitFor(() => expect(vendorSubmissions.some(({ input }) =>
                        JSON.stringify(input).includes('follow-up prompt'))).toBe(true));
                    expect.soft(vendorSubmissions.map(({ input }) => input)).toMatchObject([
                        { prompt: { text: 'first prompt' } }, { prompt: { text: 'follow-up prompt' } },
                    ]);
                    await vi.waitFor(async () => expect(await readTurns()).toContainEqual(
                        expect.objectContaining({ agentTurnId: `run-${vendorSubmissions.length}`, status: 'completed' })), { timeout: 10_000 });
                    await vi.waitFor(async () => expect(await readPending()).toEqual([]));
                    const response = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/messages?role=user`,
                        headers: { ...startHeaders, ...currentAccountStoredContentCompatibilityHeaders } });
                    expect(response.statusCode, response.body).toBe(200);
                    const messages = SessionMessagesPageV1Schema.parse(response.json()).messages;
                    expect(messages.sort((a, b) => a.seq - b.seq).map(message => message.localId))
                        .toEqual([first.localId, expect.any(String)]);
                    return;
                }
                if (!beginUnavailable) await db.$executeRawUnsafe('DROP TRIGGER reject_cloud_publication');
                const failedAnswer = expect.objectContaining({
                    agentTurnId: lostRun, status: 'failed',
                    transcriptAnchors: expect.objectContaining({
                        startUserMessageSeq: expect.any(Number), userMessageSeqs: [expect.any(Number)],
                    }),
                    lastRuntimeIssue: {
                        code: 'session_cloud_answer_save_failed', scope: 'primary_session',
                        status: 'failed', source: 'dependency_failure', agentId: 'cursor',
                        v: 1, occurredAt: expect.any(Number), agentTurnId: lostRun,
                    },
                });
                if (answerWriteFails) {
                    const turns = await readTurns();
                    expect(turns).toContainEqual(failedAnswer);
                    expect(turns.find(turn => turn.agentTurnId === lostRun)?.lastRuntimeIssue).not.toHaveProperty('failureCause');
                }
                if (reopenLostAnswer) {
                    const savedResultIds = savesPullRequest && !recoverPullRequestOnly ? [pullRequestLocalId] : [];
                    const sendAndReadNext = async () => {
                        const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1,
                            { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                        expect(sent.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                        await waitForReply('reply from run-2');
                        await vi.waitFor(async () => expect(await readTurns()).toEqual([failedAnswer,
                            expect.objectContaining({ agentTurnId: 'run-2', status: 'completed' })]));
                    };
                    expect(await readReplyIds()).toEqual(savedResultIds);
                    expect(vendorSubmissions).toHaveLength(1);
                    const beforeRecovery = projectTranscriptTurnEnds(await readTurns());
                    expect(beforeRecovery.find(fact => fact.cutOff?.code === SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE)).toBeDefined();
                    const stop = async () => {
                        const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                        expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    };
                    if (branch === 'answer_reopen_restart') {
                        await restartHomeCloud();
                        await homeCloud.takeUpRunningTurns([sessionId]);
                        expect(await readReplyIds()).toEqual([]);
                        expect(vendorSubmissions).toHaveLength(1);
                    } else {
                        await stop();
                    }
                    if (refuseRecoveredAnswer) {
                        runReadStatus = 404;
                        await reopen();
                        expect(await observeTranscript()).toEqual({
                            ok: true, result: { status: 'unavailable', code: 'cursor_cloud_target_unavailable' },
                        });
                        expect(await readTurns()).toEqual([failedAnswer]);
                        expect(await readReplyIds()).toEqual(savedResultIds);
                        await sendAndReadNext();
                        expect(await readReplyIds()).toEqual([...savedResultIds, 'run-2']);
                        return;
                    }
                    const expectedReply = recoverPullRequestOnly ? expect.stringContaining(pullRequestUrl) : `reply from ${lostRun}`;
                    for (const attempt of [1, 2]) {
                        if (attempt === 2) await stop();
                        const beforeReopen = vendorRequests.length;
                        const observation = Promise.withResolvers<PromiseSettledResult<unknown>>();
                        let requested = false;
                        const emitUpdate = eventRouter.emitUpdate.bind(eventRouter);
                        const publication = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(update => {
                            const { body } = update.payload;
                            if (!refreshEncryptedAnswer && !requested && update.userId === owner.id && body.t === 'update-session'
                                && body.id === sessionId && body.active === true) {
                                requested = true;
                                void observeTranscript().then(
                                    value => observation.resolve({ status: 'fulfilled', value }),
                                    reason => observation.resolve({ status: 'rejected', reason }),
                                );
                            }
                            return emitUpdate(update);
                        });
                        try {
                            await reopen();
                            if (refreshEncryptedAnswer) {
                                await observe();
                            } else {
                                await vi.waitFor(() => expect(requested).toBe(true));
                                expect(await observation.promise).toEqual({ status: 'fulfilled', value: observed });
                            }
                        } finally {
                            publication.mockRestore();
                        }
                        expect.soft(vendorRequests.slice(beforeReopen).filter(path => path === agentPath + '/runs/' + lostRun))
                            .toHaveLength(1);
                        const rows = await readReplyMessages();
                        expect.soft(rows.map(row => row.localId).sort()).toEqual([...savedResultIds, lostReplyId]);
                        const turns = await readTurns();
                        expect.soft(turns).toContainEqual(failedAnswer);
                        expect(vendorSubmissions).toHaveLength(1);

                        const row = rows.find(message => message.localId === lostReplyId);
                        if (!row) throw new Error('Expected the saved cloud answer on the transcript page');
                        expect(row).toMatchObject({
                            transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' },
                            // Hosted Cloud sessions also use plain transcript storage on encrypted Accounts.
                            content: { t: 'plain' },
                        });
                        expect(storedSessionMessageAttentionImpact(row)).toBe(SESSION_MESSAGE_USER_ATTENTION_IMPACT);
                        const raw = await readStoredSessionRawRecord({ content: row.content });
                        const normalized = normalizeRawMessage(row.id, row.localId, row.createdAt, raw, {
                            seq: row.seq, messageRole: row.messageRole ?? undefined,
                        });
                        if (!normalized) throw new Error('Expected a readable cloud answer');
                        const { messages } = reducer(createReducer(), [normalized], undefined, [row]);
                        expect(messages).toContainEqual(expect.objectContaining({
                            kind: 'agent-text', text: expectedReply, localId: lostReplyId, seq: row.seq,
                            transcriptObservationProvenance: row.transcriptObservationProvenance,
                        }));
                        const recovered = projectRecoveredTranscriptTurnIds(turns, messages.map(message => message.id),
                            id => messages.find(message => message.id === id));
                        expect.soft(projectTranscriptTurnEnds(turns, recovered).find(
                            fact => fact.cutOff?.code === SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE,
                        )).toBeUndefined();
                    }
                    if (recoverPullRequestOnly) {
                        await sendAndReadNext();
                        expect(await readReplyIds()).toEqual([lostReplyId, 'run-2']);
                    }
                    return;
                }
                if (answersQueued || otherRowFails) {
                    const finalRun = answersQueued ? 'run-4' : 'run-1';
                    await waitForReply(`reply from ${finalRun}`);
                    const completedRuns = answersQueued ? ['run-1', 'run-3', 'run-4'] : ['run-1'];
                    await vi.waitFor(async () => {
                        expect(await readTurns()).toEqual(expect.arrayContaining(completedRuns.map(agentTurnId =>
                            expect.objectContaining({ agentTurnId, status: 'completed', lastRuntimeIssue: null }))));
                    });
                    const submissions = answersQueued
                        ? ['first prompt', 'first waiting prompt', 'second waiting prompt', 'third waiting prompt']
                        : ['first prompt'];
                    expect(vendorSubmissions.map(({ input }) => input)).toEqual(submissions.map(text =>
                        expect.objectContaining({ prompt: { text } })));
                    expect(await readReplyIds()).toEqual(completedRuns);
                    await restartHomeCloud();
                    await homeCloud.takeUpRunningTurns([sessionId]);
                    await reopen();
                    await observe();
                    expect(await readReplyIds()).toEqual(completedRuns);
                    expect(vendorSubmissions).toHaveLength(submissions.length);
                    return;
                }
                if (beginWriteFails) {
                    await waitForReply('reply from run-1');
                    const pending = beginUnavailable ? [expect.objectContaining({
                        localId: expect.any(String),
                        deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' },
                        recovery: { canSendAsNew: true },
                    })] : [];
                    await vi.waitFor(async () => expect(await readPending()).toEqual(pending), { timeout: 10_000 });
                    const replies = await readReplyMessages();
                    expect(replies.map(message => message.localId)).toEqual(['run-1']);
                    const firstTurns = beginUnavailable ? [] : [{
                        agentTurnId: 'run-1', status: 'completed', lastRuntimeIssue: null,
                        transcriptAnchors: { finalAssistantMessageSeq: replies[0].seq },
                    }];
                    if (!beginUnavailable) {
                        await endRuntime();
                        await reopen();
                        await observe();
                        expect(await readPending()).toEqual(pending);
                    }
                    expect(await readTurns()).toMatchObject(firstTurns);
                    const generation = (await readSession()).publisherGeneration;
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1,
                        { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    await waitForReply('reply from run-2');
                    await vi.waitFor(async () => expect(await readTurns()).toContainEqual(
                        expect.objectContaining({ agentTurnId: 'run-2', status: 'completed' })));
                    expect((await readSession()).publisherGeneration).toBe(generation);
                    await vi.waitFor(async () => expect(await readPending()).toEqual(pending), { timeout: 10_000 });
                    expect(vendorSubmissions.map(({ input }) => input)).toMatchObject([
                        { prompt: { text: 'first prompt' } }, { prompt: { text: 'follow-up prompt' } },
                    ]);
                    expect(await readReplyIds()).toEqual(['run-1', 'run-2']);
                } else if (branch === 'conversation_id_write') {
                    const { ownerEnvelope } = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: owner.id });
                    expect(JSON.stringify(ownerEnvelope)).not.toContain(vendorAgentId);
                    await waitForReply('reply from run-1');
                    await endRuntime();
                    expect(vendorSubmissions).toHaveLength(1);
                } else {
                    if (answerWriteFails) {
                        expect(await db.sessionMessage.count({ where: { sessionId, messageRole: 'agent' } })).toBe(0);
                    } else {
                        expect(await db.sessionTurn.findFirst({ where: { sessionId, agentTurnId: 'run-1' }, select: { status: true } }))
                            .toEqual({ status: 'in_progress' });
                    }
                    const originalPublisher = (await readSession()).publisherGeneration;
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    await waitForReply('reply from run-2');
                    expect(await readSession()).toMatchObject({ active: true, publisherGeneration: originalPublisher });
                    await vi.waitFor(async () => {
                        expect(await db.sessionTurn.findFirst({ where: { sessionId, agentTurnId: 'run-2' }, select: { status: true } }))
                            .toEqual({ status: 'completed' });
                    });
                    await endRuntime();
                    expect(failures()).toEqual([expectedFailure]);
                    const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                    expect(reopened.json(), reopened.body).toMatchObject({ execution: { ok: true } });
                    const transcript = await app.inject({
                        method: 'GET', url: `/v1/sessions/${sessionId}/messages?role=agent`,
                        headers: { ...startHeaders, ...currentAccountStoredContentCompatibilityHeaders },
                    });
                    expect(transcript.statusCode, transcript.body).toBe(200);
                    const replies = transcript.json().messages.map((message: unknown) => JSON.stringify(message));
                    expect(replies).toEqual(answerWriteFails
                        ? [expect.stringContaining('reply from run-2')]
                        : [expect.stringContaining('reply from run-2'), expect.stringContaining('reply from run-1')]);
                    expect(vendorSubmissions).toEqual([
                        { path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt' } }) },
                        { path: agentPath + '/runs', input: expect.objectContaining({ prompt: { text: 'follow-up prompt' } }) },
                    ]);
                    await endRuntime();
                }
                expect(failures()).toEqual([expectedFailure]);
                return;
            }
            if (pictures) {
                const runPath = agentPath + '/runs/run-1';
                await vi.waitFor(() => expect(vendorRequests).toContain(runPath + '/stream'), { timeout: 30_000 });
                expect(vendorSubmissions).toEqual([
                    { path: '/v1/agents', input: expect.objectContaining({
                        prompt: { text: 'first prompt', images: [image] }, model: { id: selectedModelId },
                    }) },
                ]);
                const otherPicture = await upload(new URLSearchParams({ sessionId }), reopenHeaders);
                const wrongDraftPicture = await upload(new URLSearchParams({ creationKey: randomUUID() }), startHeaders);
                expect(draftUpload).not.toBeNull();
                const transcript = await targetApp.inject({
                    method: 'GET', url: `/v1/sessions/${sessionId}/messages`, headers: reopenHeaders,
                });
                expect(transcript.statusCode, transcript.body).toBe(200);
                const message = transcript.json().messages.find((row: { content?: { v?: { meta?: { homePictureUploadIdsV1?: string[] } } } }) =>
                    row.content?.v?.meta?.homePictureUploadIdsV1?.includes(draftUpload!));
                expect(message).toMatchObject({ messageRole: 'user' });
                expect(transcript.body).not.toContain('data:image/');
                const readPicture = (messageId: string, uploadId: string, headers = startHeaders) => targetApp.inject({
                    method: 'GET', url: `/v1/sessions/${sessionId}/messages/${messageId}/pictures/${uploadId}`, headers,
                });
                for (const headers of [startHeaders, reopenHeaders]) {
                    const response = await readPicture(message.id, draftUpload!, headers);
                    expect.soft(response.statusCode).toBe(200);
                    expect.soft(response.headers['content-type']).toBe('image/png');
                    expect.soft(response.rawPayload).toEqual(Buffer.from(imageData, 'base64'));
                }
                expect([403, 404]).toContain((await readPicture(message.id, draftUpload!, outsiderHeaders)).statusCode);
                expect((await readPicture(message.id, otherPicture, reopenHeaders)).statusCode).toBe(404);
                expect((await readPicture(randomUUID(), draftUpload!, startHeaders)).statusCode).toBe(404);

                const lookupId = randomUUID();
                const link = await targetApp.inject({
                    method: 'POST', url: '/v1/public-shares', headers: startHeaders, payload: {
                        subject: { kind: 'session', id: sessionId }, lookupId, keyDerivation: 'fragment_v1', maxUses: 1,
                    },
                });
                expect(link.statusCode, link.body).toBe(200);
                const publicHeaders = { host: new URL(link.json().viewerOrigin).host };
                const publicBase = `/v1/public-shares/${lookupId}`;
                const publicTranscript = await targetApp.inject({ method: 'GET', url: publicBase + '/content', headers: publicHeaders });
                expect(publicTranscript.statusCode, publicTranscript.body).toBe(200);
                expect(publicTranscript.json().content.messages).toContainEqual(expect.objectContaining({ id: message.id }));
                const grantHeaders = { ...publicHeaders, 'x-public-share-messages-access-token': publicTranscript.json().messagesAccessToken };
                const readPublicPicture = (messageId: string, uploadId: string, headers = grantHeaders) => targetApp.inject({
                    method: 'GET', url: `${publicBase}/pictures/${messageId}/${uploadId}`, headers,
                });
                const publicPicture = await readPublicPicture(message.id, draftUpload!);
                expect.soft(publicPicture.statusCode).toBe(200);
                expect.soft(publicPicture.headers['content-type']).toBe('image/png');
                expect.soft(publicPicture.rawPayload).toEqual(Buffer.from(imageData, 'base64'));
                expect((await readPublicPicture(message.id, draftUpload!, { ...publicHeaders, 'x-public-share-messages-access-token': '' })).statusCode).toBe(404);
                expect((await readPublicPicture(message.id, otherPicture)).statusCode).toBe(404);
                expect((await readPublicPicture(randomUUID(), draftUpload!)).statusCode).toBe(404);
                for (const uploadId of [otherPicture, wrongDraftPicture]) {
                    const refused = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                        sessionId, message: 'refused picture', homePictureUploadIds: [uploadId],
                    }, startHeaders, targetApp);
                    expect(refused.json(), refused.body).toMatchObject({
                        execution: { ok: true, result: { status: 'rejected', code: 'session_input_invalid' } },
                    });
                }
                const queued = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId, message: 'waiting picture', homePictureUploadIds: [otherPicture],
                }, reopenHeaders, targetApp);
                expect(queued.json(), queued.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                const waitingId = queued.json().execution.result.localId;
                const waiting = (await readPending()).find(({ localId }: { localId: string }) => localId === waitingId);
                const { homePictureUploadIdsV1: omittedPictureRefs, ...editMeta } = waiting.content.v.meta;
                expect(omittedPictureRefs).toEqual([otherPicture]);
                const replacementLocalId = randomUUID();
                const editPictureText = (headers: typeof startHeaders) => targetApp.inject({
                    method: 'PATCH', url: `/v2/sessions/${sessionId}/pending/${waitingId}`, headers,
                    payload: { replacementLocalId, replacementMutationFingerprint: Buffer.alloc(32, 1).toString('base64url'),
                        content: { t: 'plain', v: { ...waiting.content.v, meta: editMeta,
                        content: { type: 'text', text: 'edited waiting picture' } } } },
                });
                const editedByOwner = await editPictureText(startHeaders);
                expect.soft(editedByOwner.statusCode, editedByOwner.body).toBe(403);
                const edited = await editPictureText(reopenHeaders);
                expect(edited.statusCode, edited.body).toBe(200);
                expect(await readPending()).toContainEqual(expect.objectContaining({ localId: replacementLocalId }));
                expect(vendorSubmissions).toHaveLength(1);
                await restartHomeCloud();
                await homeCloud.takeUpRunningTurns([sessionId]);
                firstRunFinished = true;
                await vi.waitFor(async () => {
                    expect(vendorSubmissions).toEqual([
                        { path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt', images: [image] } }) },
                        { path: agentPath + '/runs', input: expect.objectContaining({ prompt: { text: 'edited waiting picture', images: [image] } }) },
                    ]);
                    await expect(db.sessionMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId: replacementLocalId } },
                        select: { authorAccountId: true },
                    })).resolves.toEqual({ authorAccountId: requester.id });
                }, { timeout: 30_000 });
                const { homePictureUploadIds: _firstDraftPictures, ...startFields } = startInput;
                const second = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                    ...startFields, creationKey: randomUUID(), initialInput: { text: 'second session' },
                }, startHeaders, targetApp);
                expect(second.statusCode, second.body).toBe(200);
                const secondSession = SessionSpawnNewHomeActionSuccessV1Schema.parse(second.json().execution.result);
                expect(secondSession.sessionId).not.toBe(sessionId);
                const firstSessionPicture = await upload(new URLSearchParams({ sessionId }), startHeaders);
                const crossSession = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId: secondSession.sessionId, message: 'refused cross-Session picture', homePictureUploadIds: [firstSessionPicture],
                }, startHeaders, targetApp);
                expect(crossSession.json(), crossSession.body).toMatchObject({
                    execution: { ok: true, result: { status: 'rejected', code: 'session_input_invalid' } },
                });
                return;
            }
            if (takesUp) {
                const runPath = agentPath + '/runs/run-1';
                const readTurns = () => db.sessionTurn.findMany({ where: { sessionId }, orderBy: { startedAt: 'asc' },
                    select: { agentTurnId: true, status: true, lastRuntimeIssueJson: true } });
                const running = { agentTurnId: 'run-1', status: 'in_progress', lastRuntimeIssueJson: null };
                const readReplies = async () => (await db.sessionMessage.findMany({ where: { sessionId, messageRole: 'agent' },
                    orderBy: { seq: 'asc' }, select: { content: true } })).map(({ content }) => content);
                await vi.waitFor(async () => {
                    expect(vendorRequests).toContain(runPath + '/stream');
                    expect(await readTurns()).toEqual([running]);
                }, { timeout: 30_000 });
                if (restartsAfterTools) {
                    const readAgentData = async () => {
                        const transcript = await targetApp.inject({
                            method: 'GET', url: `/v1/sessions/${sessionId}/messages`,
                            headers: { ...startHeaders, ...currentAccountStoredContentCompatibilityHeaders },
                        });
                        expect(transcript.statusCode, transcript.body).toBe(200);
                        return (transcript.json().messages as Array<{ seq: number; localId: string; content: {
                            v: { role: string; content: { data: {
                                type: string; message?: string; name?: string; callId?: string; output?: unknown;
                            } } };
                        } }>).sort((a, b) => a.seq - b.seq).flatMap(({ localId, content }) =>
                            content.v.role === 'agent' ? [{ localId, data: content.v.content.data }] : []);
                    };
                    const readAgentRows = async () => (await readAgentData()).flatMap(({ localId, data }) => {
                        if (data.type === 'message') return [{ localId, value: data.message }];
                        if (data.type === 'tool-call') return [{ localId, value: data.name }];
                        return [];
                    });
                    const readToolResults = async () => (await readAgentData())
                        .filter(({ data }) => data.type === 'tool-result')
                        .map(({ data }) => ({ callId: data.callId, output: data.output }));
                    await vi.waitFor(async () => expect((await readAgentRows()).map(row => row.value))
                        .toEqual(toolSequence), { timeout: 5000 });
                    const beforeRestart = await readAgentRows();
                    const wasPushed = (text: string, localId?: string) => openingPushes?.mock.calls.some(([publication]) =>
                        publication.payload.type === 'transcript-stream-segment'
                        && publication.payload.sessionId === sessionId
                        && JSON.stringify(publication.payload).includes(text)
                        && (!localId || JSON.stringify(publication.payload).includes(localId)));
                    expect(wasPushed(opening, beforeRestart[1].localId)).toBe(true);
                    const beforeResults = cancelsRunningTool ? await readToolResults() : [];
                    if (cancelsRunningTool) expect(beforeResults.map(row => row.callId)).toEqual(['run-1:first', 'run-1:file']);
                    await restartHomeCloud();
                    await expect(readTurns()).resolves.toEqual([running]);
                    if (!cancelsRunningTool) firstRunFinished = true;
                    await homeCloud.takeUpRunningTurns([sessionId]);
                    const endStatus = cancelsRunningTool ? 'cancelled' : 'completed';
                    await vi.waitFor(async () => expect(await readTurns()).toMatchObject([
                        { agentTurnId: 'run-1', status: endStatus },
                    ]), { timeout: 30_000 });
                    const stoppedResults = [...beforeResults, { callId: 'run-1:search', output: expect.objectContaining({ status: 'cancelled' }) }];
                    if (cancelsRunningTool) {
                        expect(streamsOpened).toBe(2);
                        await vi.waitFor(async () => expect(await readToolResults()).toEqual(stoppedResults), { timeout: 5000 });
                    }
                    const finalRows = await readAgentRows();
                    expect(finalRows.map(row => row.value)).toEqual(closing ? [...toolSequence, closing] : toolSequence);
                    expect(finalRows.slice(0, beforeRestart.length)).toEqual(beforeRestart);
                    if (closing) expect(wasPushed(closing, finalRows.at(-1)?.localId)).toBe(true);
                    await endRuntime();
                    const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                    expect(reopened.json(), reopened.body).toMatchObject({ execution: { ok: true } });
                    expect(await readAgentRows()).toEqual(finalRows);
                    if (cancelsRunningTool) {
                        expect(await readToolResults()).toEqual(stoppedResults);
                        expect(await readTurns()).toMatchObject([{ agentTurnId: 'run-1', status: endStatus }]);
                    }
                    expect(vendorSubmissions).toHaveLength(1);
                    return;
                }
                const readStoredReply = () => db.sessionMessage.findMany({ where: { sessionId, messageRole: 'agent' },
                    select: { content: true, localId: true } });
                let checkpointId: string | null = null;
                if (restartsDuringReply) {
                    await vi.waitFor(() => expect(openingPushes?.mock.calls.some(([publication]) =>
                        publication.payload.type === 'transcript-stream-segment'
                        && publication.payload.sessionId === sessionId
                        && JSON.stringify(publication.payload).includes(opening))).toBe(true), { timeout: 5000 });
                    await vi.waitFor(async () => {
                        const rows = await readStoredReply();
                        expect(rows).toHaveLength(1);
                        expect(JSON.stringify(rows[0].content)).toContain(opening);
                        checkpointId = rows[0].localId;
                    }, { timeout: 5000 });
                    expect(checkpointId).toBeTruthy();
                }
                await restartHomeCloud();
                await expect(readSession()).resolves.toMatchObject({ active: false });
                await expect(readTurns()).resolves.toEqual([running]);
                if (restartsDuringReply) firstRunFinished = true;

                if (branch === 'take_up_withdrawn') {
                    const updated = prepareSavedSecretResourceUpdateContentV1({ resourceId, resourceMode: 'plain',
                        accountMode: 'plain', storedContent, withdrawHostedWorkerConsent: cloudConsent });
                    const withdrawal = await app.inject({
                        method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], headers: startHeaders,
                        payload: { resourceId, expectedRevision: 1, displayName: 'Cursor Cloud', kind: 'token',
                            storedContent: { t: 'plain', v: updated?.content } },
                    });
                    expect(withdrawal.statusCode, withdrawal.body).toBe(200);
                    expect(withdrawal.json()).toMatchObject({ resourceId, revision: 2 });
                    const beforeTakeUp = vendorRequests.length;
                    const beforeFailures = hostFailures.length;
                    await homeCloud.takeUpRunningTurns([sessionId]);
                    expect(hostFailures.slice(beforeFailures)).toEqual(['cloud_credential_missing']);
                    const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders);
                    expect(reopened.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
                    expect(vendorRequests).toHaveLength(beforeTakeUp);
                    expect(vendorSubmissions).toHaveLength(1);
                    return;
                }

                const beforeTakeUp = vendorRequests.length;
                holdTakeUpRead = takeUpFails || takeUpBeginWriteFails;
                const beforeReplayedBegin = reportCloudFailure.mock.calls.length;
                if (takeUpBeginWriteFails) {
                    await db.$executeRawUnsafe(`CREATE TRIGGER reject_taken_up_begin BEFORE UPDATE OF "status" ON "SessionTurn"
                        WHEN OLD."sessionId" = '${sessionId}' AND OLD."agentTurnId" = 'run-1' AND NEW."status" = 'in_progress'
                        BEGIN SELECT RAISE(ABORT, 'fixture repeated Begin write failed'); END`);
                    onTestFinished(async () => { await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reject_taken_up_begin'); });
                }
                await homeCloud.takeUpRunningTurns([sessionId]);
                if (restartsDuringReply) {
                    await vi.waitFor(async () => expect(await readTurns()).toMatchObject([
                        { agentTurnId: 'run-1', status: 'completed' },
                    ]), { timeout: 30_000 });
                    const rows = await readStoredReply();
                    expect(rows).toHaveLength(1);
                    expect(rows[0].localId).toBe(checkpointId);
                    expect(JSON.stringify(rows[0].content)).toContain(JSON.stringify(opening + '\n\nreply from run-1'));
                    expect(streamsOpened).toBe(2);
                    expect(vendorSubmissions).toHaveLength(1);
                    return;
                }
                await vi.waitFor(() => expect(vendorRequests.slice(beforeTakeUp)).toContain(runPath), { timeout: 30_000 });
                await expect(readSession()).resolves.toMatchObject({ active: true });
                await expect(readTurns()).resolves.toEqual([running]);
                expect(vendorSubmissions).toHaveLength(1);
                if (takeUpBeginWriteFails) {
                    try {
                        await vi.waitFor(() => expect(reportCloudFailure.mock.calls.slice(beforeReplayedBegin))
                            .toContainEqual([expect.objectContaining({ name: 'PluginError', code: 'internal' })]));
                    } finally {
                        firstRunFinished = true;
                        releaseTakeUpRead.resolve();
                    }
                }
                if (takeUpFails) {
                    // The vendor read is waiting while the real SQLite writer is held.
                    const beforeTerminal = diagnosticCodes.length;
                    const writerReady = Promise.withResolvers<void>();
                    const releaseWriter = Promise.withResolvers<void>();
                    const heldWrite = inTx(async tx => {
                        await tx.session.update({ where: { id: sessionId }, data: { active: true } });
                        writerReady.resolve();
                        await releaseWriter.promise;
                    });
                    try {
                        await Promise.race([writerReady.promise, heldWrite]);
                        firstRunFinished = true;
                        releaseTakeUpRead.resolve();
                        await vi.waitFor(() => expect(diagnosticCodes.slice(beforeTerminal)).toContain('cursor_cloud_run_failed'), { timeout: 10_000 });
                    } finally {
                        releaseTakeUpRead.resolve();
                        releaseWriter.resolve();
                        await heldWrite;
                    }
                } else {
                    firstRunFinished = true;
                }
                const readUsage = () => db.usageEvent.findMany({
                    where: { sessionId }, orderBy: { inputTokens: 'asc' },
                    select: { turnId: true, inputTokens: true, outputTokens: true, totalTokens: true },
                });
                const firstStatus = takeUpFails ? 'failed' : 'completed';
                await vi.waitFor(async () => expect(await readTurns()).toMatchObject([
                    { agentTurnId: 'run-1', status: firstStatus },
                ]), { timeout: 30_000 });
                if (!takeUpFails) {
                    expect(JSON.stringify(await readReplies())).toContain('"reply from run-1"');
                    expect(await readReplies()).toHaveLength(1);
                }
                expect(vendorSubmissions).toHaveLength(1);

                const firstTurn = branch === 'take_up'
                    ? await db.sessionTurn.findFirstOrThrow({ where: { sessionId, agentTurnId: 'run-1' } })
                    : undefined;
                const recoveredUsage = firstTurn
                    ? [{ turnId: firstTurn.turnId, inputTokens: 13, outputTokens: 3, totalTokens: 16 }]
                    : [];
                if (checksRecoveredUsage) {
                    await vi.waitFor(async () => {
                        expect(vendorUsageRuns).toEqual(['run-1']);
                        expect(recoveredUsageActors).toEqual([owner.id]);
                        expect(await readUsage()).toEqual(recoveredUsage);
                    });
                    for (let restart = 0; restart < 2; restart++) {
                        await restartHomeCloud();
                        await homeCloud.takeUpRunningTurns([sessionId]);
                        const reopened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders);
                        expect(reopened.json(), reopened.body).toMatchObject({ execution: { ok: true } });
                        expect(await readUsage()).toEqual(recoveredUsage);
                    }
                }
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, reopenHeaders);
                expect(sent.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await vi.waitFor(async () => expect(await readTurns()).toMatchObject([
                    { agentTurnId: 'run-1', status: firstStatus }, { agentTurnId: 'run-2', status: 'completed' },
                ]), { timeout: 30_000 });
                if (checksRecoveredUsage) {
                    const nextTurn = await db.sessionTurn.findFirstOrThrow({ where: { sessionId, agentTurnId: 'run-2' } });
                    await vi.waitFor(async () => {
                        expect(await readUsage()).toEqual([
                            { turnId: nextTurn.turnId, inputTokens: 7, outputTokens: 3, totalTokens: 10 },
                            ...recoveredUsage,
                        ]);
                    });
                    expect(vendorUsageRuns).toEqual(['run-1', 'run-2']);
                }
                const expectedReplies = ['"reply from run-1"', ...(takeUpFails ? [pullRequestUrl] : []), '"reply from run-2"'];
                await vi.waitFor(async () => expect((await readReplies()).map(reply => JSON.stringify(reply)))
                    .toEqual(expectedReplies.map(reply => expect.stringContaining(reply))), { timeout: 5_000 });
                expect(vendorSubmissions).toEqual([
                    { path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt' } }) },
                    { path: agentPath + '/runs', input: expect.objectContaining({ prompt: { text: 'follow-up prompt' } }) },
                ]);
                await endRuntime();
                return;
            }
            if (encryptedPictures || branch === 'pictures_captionless') {
                await waitForReply('reply from run-1');
                if (encryptedPictures) {
                    await expect(db.account.findUnique({ where: { id: owner.id } })).resolves.toMatchObject({ encryptionMode: 'e2ee' });
                    await expect(db.session.findUnique({ where: { id: sessionId } })).resolves.toMatchObject({ encryptionMode: 'plain' });
                    expect(start.initialInput?.status).toBe('accepted');
                    expect(vendorSubmissions.at(0)?.input).toMatchObject({
                        prompt: { text: 'first prompt', images: [image] }, model: { id: selectedModelId },
                    });
                }
                const uploadId = await upload(new URLSearchParams({ sessionId }), startHeaders);
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId, message: '', homePictureUploadIds: [uploadId],
                }, startHeaders, targetApp);
                expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await vi.waitFor(() => expect(vendorSubmissions.at(1)?.input).toMatchObject({
                    prompt: { text: '', images: [image] },
                }), { timeout: 30_000 });
                return;
            }
            if (branch === 'pictures_send_as_new') {
                const original = await vi.waitFor(async () => {
                    const first = (await readPending())[0];
                    expect(first).toMatchObject({ deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' } });
                    return first as { localId: string; recovery?: { canSendAsNew?: boolean } };
                }, { timeout: 30_000 });
                expect.soft(original.recovery?.canSendAsNew).toBe(true);
                const result = await targetApp.inject({
                    method: 'POST', url: `/v2/sessions/${sessionId}/pending/${original.localId}/delivery/send-as-new`,
                    headers: startHeaders, payload: {},
                });
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toMatchObject({ ok: true, newLocalId: expect.any(String) });
                expect(result.json().newLocalId).not.toBe(original.localId);
                await vi.waitFor(() => expect(vendorSubmissions).toEqual([1, 2].map(() => ({
                    path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt', images: [image] } }),
                }))), { timeout: 30_000 });
                return;
            }
            if (losesFirst) {
                const uncertainFirst = [expect.objectContaining({ deliveryStatus: expect.objectContaining({
                    status: 'blocked', reason: 'delivery_outcome_uncertain',
                    runtimeIssueV1: expect.objectContaining({ code: 'cloud_initial_receipt_unknown' }),
                }) })];
                await vi.waitFor(() => expect(vendorSubmissions).toHaveLength(1), { timeout: 30_000 });
                if (branch !== 'interrupted_first') {
                    await vi.waitFor(async () => expect(await readPending()).toEqual(uncertainFirst), { timeout: 30_000 });
                }
                await endRuntime();
                // Opening alone asks nothing of the vendor. Only a new message starts new work there.
                const opened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                expect(opened.json(), opened.body).toMatchObject({ execution: { ok: true } });
                await vi.waitFor(async () => expect(await readPending()).toEqual(uncertainFirst), { timeout: 30_000 });
                expect(vendorSubmissions).toHaveLength(1);
                await endRuntime();
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'different prompt' }, startHeaders, targetApp);
                expect(sent.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await waitForReply('reply from run-2');
                await vi.waitFor(async () => expect(await readPending()).toEqual(uncertainFirst), { timeout: 30_000 });
                expect(vendorSubmissions).toEqual(['first prompt', 'different prompt'].map(text => ({
                    path: '/v1/agents', input: expect.objectContaining({ prompt: expect.objectContaining({ text }) }),
                })));
                return;
            }
            await waitForReply('reply from run-1');
            await vi.waitFor(async () => {
                const turn = await db.sessionTurn.findFirst({ where: { sessionId, agentTurnId: 'run-1' },
                    select: { status: true } });
                expect(turn?.status).toBe('completed');
                if (branch === 'reopen') {
                    const queued = await db.sessionPendingMessage.count({ where: { sessionId, status: 'queued' } });
                    expect(queued, 'The first accepted Turn must settle its Pending predecessor').toBe(0);
                }
            }, { timeout: 30_000 });

            if (publisherRouter) {
                const readReadySequence = async () => (await db.session.findUniqueOrThrow({ where: { id: sessionId },
                    select: { latestReadyEventSeq: true } })).latestReadyEventSeq;
                await vi.waitFor(async () => expect(await readReadySequence()).toBeGreaterThan(0), { timeout: 30_000 });
                const firstReadySequence = (await readReadySequence()) ?? 0;
                const cluster = process.env.HAPPIER_DB_PROVIDER === 'postgres' && process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID
                    ? await (await import('@/testkit/redisAdapterRecoveryCluster')).startRedisAdapterRecoveryCluster({
                        redisUrl: process.env.REDIS_URL, adapterScope: `cloud-wake-${randomUUID()}`,
                    }) : undefined;
                const receiver = cluster?.nodes[0].io ?? new EventEmitter();
                const sender = cluster?.nodes[1].io ?? new Server();
                const notices: SessionInputReplyChange[] = [];
                const unsubscribe = registerSessionInputReplyChangedHandler(receiver, notice => {
                    notices.push(notice);
                    publisherRouter.receiveSessionInputReplyChange(notice);
                });
                let canDeliver = true;
                eventRouter.setIo(sender, cluster ? undefined : { broadcastServerSideEvent(event, ...args) {
                    if (canDeliver && event === SESSION_INPUT_REPLY_CHANGED_EVENT) receiver.emit(event, ...args);
                } });
                try {
                    const sendFromPeer = async (message: string) => {
                        const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message }, startHeaders);
                        expect(sent.json()).toMatchObject({ execution: { ok: true } });
                    };
                    await sendFromPeer('second prompt');
                    await vi.waitFor(() => expect(notices).toContainEqual({ sessionId, queuedPending: true }));
                    await waitForReply('reply from run-2');
                    await vi.waitFor(async () => {
                        expect(await readReadySequence()).toBeGreaterThan(firstReadySequence);
                        expect(await db.sessionPendingMessage.count({ where: { sessionId, status: 'queued' } })).toBe(0);
                    }, { timeout: 30_000 });
                    expect(vendorSubmissions).toHaveLength(2);
                    if (!cluster) {
                        // Exercise the same recovery callback as a lost adapter publish.
                        canDeliver = false;
                        await sendFromPeer('third prompt');
                        expect(vendorSubmissions).toHaveLength(2);
                        publisherRouter.receiveSessionInputReplyChange(null);
                        await waitForReply('reply from run-3');
                        expect(vendorSubmissions).toHaveLength(3);
                    }
                } finally {
                    eventRouter.clearIo();
                    unsubscribe();
                    await cluster?.close();
                }
                return;
            }

            if (branch === 'model_start') {
                const headers = await modelToken(selectedModelId);
                for (const value of ['another-hosted-model', null]) {
                    const refused = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                        ...startInput, configuration: { ...startInput.configuration, model: { value, updatedAtMs: 1 } },
                    }, headers, targetApp);
                    expect(refused.json(), refused.body).toMatchObject({ execution: {
                        ok: false, errorCode: 'model_not_granted', effectAttempted: false,
                    } });
                }
                expect(await db.session.count({ where: { accountId: owner.id } })).toBe(1);
                expect(vendorSubmissions).toEqual([{ path: '/v1/agents', input: expect.objectContaining({ model: { id: selectedModelId } }) }]);
                return;
            }

            if (branch === 'model_send') {
                const send = async (message: string, modelId: string | null, selection: Record<string, unknown> = {}) => {
                    const tokenHeaders = await modelToken(modelId, modelId === null ? owner.id : requester.id);
                    const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                        sessionId, message, permissionModeOverride: 'default', ...selection,
                    }, tokenHeaders, targetApp);
                    expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    return sent.json().execution.result.localId as string;
                };
                await send('follow-up prompt', null);
                await waitForReply('reply from run-2');

                const otherModel = 'another-hosted-model';
                const localId = await send('outside the token model grant', selectedModelId, { modelOverride: otherModel });
                await vi.waitFor(async () => {
                    expect(await db.sessionPendingMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId } },
                        select: { status: true, discardedReason: true },
                    })).toEqual({ status: 'discarded', discardedReason: 'model_not_granted' });
                }, { timeout: 30_000 });

                await send('granted explicit model', otherModel, { modelOverride: otherModel });
                await waitForReply('reply from run-3');
                await send('back to the Session model', selectedModelId);
                await waitForReply('reply from run-4');

                const unavailable = await send('unknown Cursor model', null, { modelOverride: 'unavailable-model' });
                const waitForModelRefusal = (localId: string, code: string) => vi.waitFor(async () => {
                    expect(await readPending()).toContainEqual(expect.objectContaining({
                        localId, deliveryStatus: expect.objectContaining({
                            status: 'blocked', runtimeIssueV1: expect.objectContaining({ code }),
                        }),
                    }));
                }, { timeout: 30_000 });
                await waitForModelRefusal(unavailable, 'cursor_cloud_model_unavailable');
                const removed = await targetApp.inject({
                    method: 'DELETE', url: `/v2/sessions/${sessionId}/pending/${unavailable}`,
                    headers: startHeaders,
                });
                expect(removed.statusCode, removed.body).toBe(200);
                const unsupportedSource = await send('model from an unsupported source', null, {
                    modelSelection: { v: 1, updatedAt: 1, ref: {
                        agentTargetKey: buildBackendTargetKeyV2(agentTarget),
                        modelId: selectedModelId,
                        providerConnectionId: randomUUID(),
                    } },
                });
                await waitForModelRefusal(unsupportedSource, 'model_selection_invalid');

                expect(vendorSubmissions).toEqual([
                    { path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt' }, model: { id: selectedModelId } }) },
                    ...[['follow-up prompt', selectedModelId], ['granted explicit model', otherModel],
                        ['back to the Session model', selectedModelId]].map(([text, id]) => ({
                        path: agentPath + '/runs', input: expect.objectContaining({ prompt: { text }, model: { id } }),
                    })),
                ]);
                return;
            }

            if (branch === 'conversation_lost') {
                await endRuntime();
                // What a Home leaves behind when it ends after the Turn began and before the vendor's id was saved.
                const { ownerMetadata } = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { ownerMetadata: true } });
                const stored = typeof ownerMetadata === 'string' ? ownerMetadata : JSON.stringify(ownerMetadata);
                expect(stored).toContain(vendorAgentId);
                const parsed = JSON.parse(stored, (_key, value) => value === vendorAgentId ? undefined : value);
                await db.session.update({ where: { id: sessionId }, data: {
                    ownerMetadata: typeof ownerMetadata === 'string' ? JSON.stringify(parsed) : parsed,
                } });
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'different prompt' }, startHeaders, targetApp);
                expect(sent.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                const { localId } = sent.json().execution.result;
                await vi.waitFor(async () => expect(await readPending()).toMatchObject([{ localId, deliveryStatus: {
                    status: 'blocked', reason: 'session_input_target_unavailable',
                } }]), { timeout: 10_000 });
                const opened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                expect(opened.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
                expect(vendorSubmissions).toHaveLength(1);
                return;
            }

            if (turnsEncryptionOn && rotated) {
                const ownerEnvelope = await turnsEncryptionOn.seal();
                await inTx(async tx => {
                    await tx.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
                    const target = (await readCurrentAccountResourceRecipientsInTx(tx, [owner.id])).get(owner.id);
                    expect(await migrateSavedSecretResourcesForAccountModeInTx(tx, {
                        accountId: owner.id, fromMode: 'plain', toMode: 'e2ee',
                        ownerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
                        targetRecipient: target?.recipient,
                        directive: { items: [{
                            resourceId, expectedRevision: 1,
                            storedContent: sealSavedSecretResourceStoredContentV1({
                                resourceId, mode: 'e2ee', resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY,
                                content: { ...storedContent.v, hostedWorkerConsents: [...storedContent.v.hostedWorkerConsents] },
                                randomBytes: tweetnacl.randomBytes,
                            }),
                            ownerKeyEnvelope: { ...ownerEnvelope, encryptedDataKey: encodeBase64(ownerEnvelope.encryptedDataKey) },
                        }] },
                    })).toEqual({ status: 'applied' });
                });
                const readSecretUses = () => db.homeAdministrationEvent.count({
                    where: { action: 'hosted_worker.secret_used', targetId: owner.id },
                });
                const vendorCalls = vendorRequests.length;
                const secretUses = await readSecretUses();
                expect(secretUses).toBeGreaterThan(0);
                // A person the Session is shared with writes to it. The Session is still plain, so Home accepts the message.
                const send = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, reopenHeaders, targetApp);
                expect(send.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                const { localId } = send.json().execution.result;
                await vi.waitFor(async () => {
                    const pending = await targetApp.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers: startHeaders });
                    expect(pending.json()).toMatchObject({ pending: [{ localId, deliveryStatus: {
                        status: 'blocked', reason: 'provider_rejected_before_acceptance',
                        runtimeIssueV1: { code: 'cloud_credential_missing' },
                    } }] });
                }, { timeout: 10_000 });
                // Reopening the Session gives its owner the same reason.
                const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                expect(stopped.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                const opened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                expect(opened.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
                expect(vendorRequests).toHaveLength(vendorCalls);
                expect(await readSecretUses()).toBe(secretUses);
                return;
            }

            if (branch === 'renewed' && encrypted && rotated) {
                const replacement = await replaceEncryptedCursorKey(encrypted.credentialRevision, rotated);
                if (replacement.status !== 'written') throw new Error(`Fixture could not replace the key: ${replacement.status}`);
                const pendingUrl = `/v2/sessions/${sessionId}/pending`;
                const callsBeforeRefusal = vendorRequests.length;
                const send = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                expect(send.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                const { localId } = send.json().execution.result;
                await vi.waitFor(async () => {
                    const pending = await targetApp.inject({ method: 'GET', url: pendingUrl, headers: startHeaders });
                    expect(pending.json()).toMatchObject({ pending: [{ localId, deliveryStatus: {
                        status: 'blocked', reason: 'provider_rejected_before_acceptance',
                        runtimeIssueV1: { code: 'cloud_credential_missing' },
                    } }] });
                }, { timeout: 10_000 });
                expect(vendorRequests).toHaveLength(callsBeforeRefusal);
                await refreshRetainedCloudCopy(replacement.credentialRevision);
                expect(vendorSubmissions).toHaveLength(1);
                const resend = await targetApp.inject({ method: 'PATCH', url: `${pendingUrl}/${localId}/action`,
                    headers: startHeaders, payload: { requestedAction: { v: 1, kind: 'send_now' } } });
                expect(resend.statusCode, resend.body).toBe(200);
                await waitForReply('reply from run-2');
                expect(submissionsWithRotatedKey).toEqual([false, true]);
                await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                return;
            }

            if (encrypted) {
                expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { encryptionMode: true } }))
                    .toEqual({ encryptionMode: 'plain' });
                expect(await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref })).toMatchObject({
                    status: 'resolved', credential: { content: encryptedSource },
                });
                const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                expect(stopped.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                const opened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders, targetApp);
                expect(opened.json()).toMatchObject({ execution: { ok: true } });
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' }, startHeaders, targetApp);
                expect(sent.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await waitForReply('reply from run-2');
                expect(usedOwnerCredential.length).toBeGreaterThan(1);
                expect(usedOwnerCredential.every(Boolean)).toBe(true);
                await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                return;
            }

            if (branch === 'unknown') {
                const send = async (message: string) => {
                    const response = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message }, startHeaders, targetApp);
                    expect(response.json()).toMatchObject({ execution: { ok: true } });
                };
                await send('uncertain prompt');
                await vi.waitFor(async () => {
                    const response = await targetApp.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers: startHeaders });
                    expect(response.json()).toMatchObject({ pending: [expect.objectContaining({ deliveryStatus: {
                        status: 'blocked', reason: 'delivery_outcome_uncertain',
                    } })] });
                });
                await send('next prompt');
                await waitForReply('reply from run-3');
                expect(vendorSubmissions).toEqual([
                    { path: '/v1/agents', input: expect.objectContaining({ prompt: expect.objectContaining({ text: 'first prompt' }) }) },
                    { path: agentPath + '/runs', input: expect.objectContaining({ prompt: expect.objectContaining({ text: 'uncertain prompt' }) }) },
                    { path: agentPath + '/runs', input: expect.objectContaining({ prompt: expect.objectContaining({ text: 'next prompt' }) }) },
                ]);
                expect(await db.sessionPendingMessage.count({
                    where: { sessionId, deliveryBlockedReason: 'delivery_outcome_uncertain' },
                })).toBe(1);
                return;
            }

            if (branch === 'embed') {
                const origin = 'https://embed.test';
                const embedConfig = EmbedConfigV1Schema.parse({ v: 1, ui: { attachments: false }, newChat: null,
                    organization: { folderId: null, tagIds: [] }, style: null });
                const grant = buildEmbedParentGrantV1({ send: true, approve: false, changeModel: false, models: null,
                    permissionModes: null, sites: [origin], targets: { sessions: [sessionId], machines: [] }, create: null }, embedConfig);
                const parent = await targetApp.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                    headers: startHeaders, payload: { tokenId: randomUUID(), label: plainPrivateLabel('Fixture Embed'),
                        grant, embedConfig } });
                expect(parent.statusCode, parent.body).toBe(200);
                const host = connect({ endpoint: await targetApp.listen({ host: '127.0.0.1', port: 0 }),
                    token: AccountApiTokensCreateActionOutputV1Schema.parse(parent.json()).token });
                try {
                    const { token } = projectEmbedCredentialV1(await host.embed.createCredential({ sessionId, expiresInSeconds: 900,
                        embedPublicKey: encodeBase64(new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES), 'base64url') }));
                    const visitor = { authorization: `Bearer ${token}`, origin };
                    const idleMs = MachineGuardPolicyV1Schema.parse({}).idleSessions.afterMs;
                    // The resource guard's reclaim reaches the runtime as a lifecycle stop.
                    const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'lifecycle_control' }, startHeaders, targetApp);
                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    await expect(readSession()).resolves.toMatchObject({ active: false });
                    await db.session.update({ where: { id: sessionId }, data: { lastActiveAt: new Date(Date.now() - idleMs - 1) } });
                    const invokeFromFrame = (actionId: ActionId, input: object) => targetApp.inject({
                        method: 'POST', url: `/v1/actions/${actionId}`, headers: visitor,
                        payload: { v: 1, input, target: { kind: 'session', sessionId } },
                    });
                    const write = async (text: string) => {
                        const opened = await invokeFromFrame(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' });
                        if (!opened.json().execution?.ok) return opened.json();
                        return (await invokeFromFrame(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: text })).json();
                    };
                    const afterIdle = await write('Visitor after idle');
                    expect(afterIdle, JSON.stringify(afterIdle)).toMatchObject({ execution: { ok: true } });
                    await waitForReply('reply from run-2');
                    const personStop = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                    expect(personStop.json()).toMatchObject({ execution: { ok: true } });
                    expect(await write('Visitor after the person stopped it')).toMatchObject({ execution: {
                        ok: false, errorCode: 'held_by_person',
                    } });
                    await expect(readSession()).resolves.toMatchObject({ active: false });
                } finally {
                    await host.close();
                }
                return;
            }

            if (branch === 'quiet' || branch === 'retire') {
                const { preparePresenceTimeouts, resolvePresenceTimeoutConfig, runPresenceTimeoutTick } = await import('@/app/presence/timeout');
                const config = resolvePresenceTimeoutConfig();
                const agedFence = new Date(Date.now() - config.sessionTimeoutMs - 1);
                await db.session.update({ where: { id: sessionId }, data: {
                    lastActiveAt: agedFence, publisherGenerationLastActiveAt: agedFence,
                } });
                const observePresence = vi.spyOn(eventRouter, 'emitEphemeral');
                const inactivePublication = { userId: owner.id, payload: expect.objectContaining({
                    type: 'activity', id: sessionId, active: false,
                }), recipientFilter: { type: 'user-scoped-only' } };
                try {
                    await runPresenceTimeoutTick(config);
                    await expect(readSession(), 'a Machine heartbeat deadline cannot retire a running Home publisher')
                        .resolves.toMatchObject({ active: true });
                    expect(observePresence).not.toHaveBeenCalledWith(inactivePublication);
                    const assertRetired = async () => {
                        await expect(readSession()).resolves.toMatchObject({ active: false });
                        await expect(db.session.findUniqueOrThrow({ where: { id: sessionId }, select: {
                            publisherGenerationLastActiveAt: true,
                        } })).resolves.toEqual({ publisherGenerationLastActiveAt: null });
                        expect(observePresence).toHaveBeenCalledWith(inactivePublication);
                    };
                    if (branch === 'retire') {
                        vi.stubEnv('HAPPIER_PRESENCE_TIMEOUT_TICK_MS', '500');
                        // Stand up the deadline owner with no pending wake after the sweep above.
                        const deadlines = preparePresenceTimeouts();
                        try {
                            await db.$executeRawUnsafe(`CREATE TRIGGER reject_publisher_retirement
                                BEFORE UPDATE OF active ON "Session" WHEN NEW.active = FALSE
                                BEGIN SELECT RAISE(ABORT, 'fixture retirement write unavailable'); END`);
                            try {
                                const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders, targetApp);
                                expect(stopped.json()).toMatchObject({ code: 'action_outcome_unknown' });
                                await expect(readSession()).resolves.toMatchObject({ active: true });
                                expect(observePresence).not.toHaveBeenCalledWith(inactivePublication);
                            } finally {
                                await db.$executeRawUnsafe('DROP TRIGGER reject_publisher_retirement');
                            }
                            await vi.waitFor(assertRetired, { timeout: 10_000 });
                        } finally {
                            await deadlines.stop();
                        }
                    } else {
                        if (!closePublisherHost) throw new Error('Expected the single API publisher host');
                        await closePublisherHost();
                        await vi.waitFor(assertRetired);
                    }
                } finally {
                    observePresence.mockRestore();
                }
                return;
            }
            if (branch === 'saved_yolo') {
                const sent = await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId, message: 'follow-up prompt', permissionModeOverride: 'default',
                }, startHeaders, targetApp);
                expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await waitForReply('reply from run-2');
                expect(vendorSubmissions).toHaveLength(2);
                return;
            }
            if (branch === 'startup' || branch === 'default' || branch === 'saved_default' || branch === 'empty_default') {
                if (branch === 'startup') {
                    const turn = await db.sessionTurn.findFirstOrThrow({ where: { sessionId, agentTurnId: 'run-1' } });
                    await expect(db.usageEvent.count({ where: { sessionId } })).resolves.toBe(0);
                    const startMs = Date.now() - 3_600_000;
                    await settleUsageCount(owner.id);
                    await vi.waitFor(async () => {
                        const session = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { latestReadyEventSeq: true } });
                        expect(session.latestReadyEventSeq).toBeGreaterThan(0);
                        expect(vendorRequests.filter(path => path === agentPath + '/usage')).toHaveLength(1);
                    });
                    releaseCursorUsage.resolve();
                    await vi.waitFor(async () => {
                        await expect(db.usageEvent.findMany({ where: { sessionId }, select: {
                            turnId: true, inputTokens: true, outputTokens: true, totalTokens: true,
                        } })).resolves.toEqual([{ turnId: turn.turnId, inputTokens: 7, outputTokens: 3, totalTokens: 10 }]);
                    });
                    await settleUsageCount(owner.id);
                    const counted = await queryUsageAnalytics(owner.id, UsageAnalyticsQueryRequestSchema.parse({
                        dateRange: { startMs, endMs: Date.now() + 1 },
                    }));
                    expect(counted.totals.tokens.total).toBe(10);
                    expect(counted.contributions).toMatchObject([{ sessionId, turnId: turn.turnId, tokens: { total: 10 } }]);
                    expect(vendorRequests.filter(path => path === agentPath + '/usage')).toHaveLength(1);
                }
                expect(vendorSubmissions).toHaveLength(1);
                expect(usedOwnerCredential.length).toBeGreaterThan(0);
                expect(usedOwnerCredential.every(Boolean)).toBe(true);
                return;
            }

            const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.sessionGrant.create({ data: {
                principalKind: 'account', sessionId, createdByAccountId: owner.id,
                accountId: viewer.id, accessLevel: 'view',
            } });
            const compatibility = evaluateAccountStoredContentSocketCompatibility(
                buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            ).evaluation;
            const io = new Server();
            const viewerSocket = createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                userId: viewer.id, clientType: 'session-scoped', authAuthority: 'present_user',
                accountStoredContentCompatibility: compatibility,
            } });
            const viewerConnection = {
                connectionType: 'session-scoped' as const, userId: viewer.id, sessionId,
                socket: viewerSocket as unknown as Socket,
            };
            eventRouter.addConnection(viewer.id, viewerConnection);
            onTestFinished(() => eventRouter.removeConnection(viewer.id, viewerConnection));
            const observeTranscript = async (accountId: string) => {
                const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
                const socket = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                    clientType: 'user-scoped', accountStoredContentCompatibility: compatibility,
                } }), { handshake: { auth: { token } } });
                registerSocketRpcHandlers({
                    userId: accountId, socket: socket as unknown as Socket, io,
                    sessionPublisherPresence: presence,
                    observeHomeCloudTranscript: homeCloud.observeAdmittedTranscript,
                });
                const result = vi.fn();
                await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, {
                    method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`,
                    params: {},
                }, result);
                return result;
            };
            await expect(readSession()).resolves.toMatchObject({ active: true, accountId: owner.id });

            const stopped = await invoke(SESSION_STOP_ACTION_ID_V1, {
                sessionId, ...(branch === 'wake_refusal' ? { stopIntent: 'lifecycle_control' } : {}),
            }, startHeaders);
            expect(stopped.json()).toMatchObject({ execution: { ok: true } });
            const retired = await readSession();
            expect(retired.active).toBe(false);

            const requestsBeforeRefusal = [...vendorRequests];
            const denied = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, outsiderHeaders);
            expect(denied.json()).toMatchObject({
                execution: { ok: false, errorCode: 'session_access_session_not_found' },
            });
            expect(vendorRequests).toEqual(requestsBeforeRefusal);
            await expect(readSession()).resolves.toEqual(retired);

            const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
            await connectFixture(installed.id, installedCanary);
            const keyPair = installationKeyPairFixture();
            const installationId = randomUUID();
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: installed.id, installationId,
                installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'signed-agent-fixture', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier',
                }),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
                active: true, lastActiveAt: new Date(), accessClass: 'full', driveReach: { kind: 'any' },
            } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: installed.id, machineId: machine.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view',
            }))).toMatchObject({ kind: 'saved' });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: installed.id, machineId: machine.id,
                principal: { kind: 'account', accountId: owner.id }, level: 'view',
            }))).toMatchObject({ kind: 'saved' });
            const createAgent = async (accountId: string, headers: typeof startHeaders) => {
                const session = await db.session.create({ data: {
                    accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
                } });
                await db.accessKey.create({ data: {
                    accountId, machineId: machine.id, sessionId: session.id, data: 'test-source-binding',
                } });
                sourceMachineBySession.set(session.id, machine.id);
                return { accountId, headers, sessionId: session.id };
            };
            const requesterAgent = await createAgent(requester.id, reopenHeaders);
            const ownerAgent = await createAgent(owner.id, startHeaders);
            expect(await db.machine.count({ where: { accountId: { in: [owner.id, requester.id] } } })).toBe(0);
            const invokeFromAgent = async (actionId: ActionId, input: object, agent = requesterAgent, authorizationOnly = false) => {
                const origin = SessionActionRpcOriginV1Schema.parse({
                    v: 1, caller: { kind: 'session', sessionId: agent.sessionId, starterDepth: 0, turnDepth: 0 },
                    callerPermissionMode: 'yolo',
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
                    sourceTurnId: 'independent-agent-turn',
                    requestId: randomUUID(),
                });
                const source = { machineId: machine.id, installationId };
                const envelope: ExternalActionRequestEnvelopeV1 = {
                    v: 1, requestId: origin.requestId, target: { kind: 'machine', machineId: machine.id }, input,
                };
                const installationProof = signMachineInstallationProof({
                    privateKey: keyPair.secretKey,
                    payload: { version: 1, accountId: agent.accountId, ...source, externalActionOrigin: {
                        homeId: await getOrCreateServerIdentityId(), actionId, requestId: origin.requestId, origin,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    } },
                });
                return app.inject({
                    method: 'POST', url: authorizationOnly ? bindExternalActionExecutionAuthorizationHttpPathV1(actionId) : `/v1/actions/${actionId}`,
                    headers: agent.headers,
                    payload: { v: 1, machineId: machine.id, envelope, installationProof,
                        sessionActionOrigin: origin, sessionActionSource: source },
                });
            };
            try {
                const beforeManager = [...vendorRequests];
                const notManaged = await invokeFromAgent(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' });
                expect(notManaged.statusCode).toBe(200);
                expect(notManaged.json()).toMatchObject({ execution: {
                    ok: false, errorCode: 'unsupported_action', details: { cause: 'action_scope_restricted' },
                } });
                if (branch === 'wake_refusal') {
                    const waiting = await invokeFromAgent(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'Cannot wake this Session' });
                    expect(waiting.json(), waiting.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                    const { localId } = waiting.json().execution.result as { localId: string };
                    const expectHeld = () => vi.waitFor(async () => expect(
                        await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } } }),
                    ).toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'provider_rejected_before_acceptance',
                        deliveryFailure: expect.objectContaining({ code: 'unsupported_action' }) }), { timeout: 3000 });
                    await expectHeld();
                    const retryFromAgent = async () => {
                        const actionId = 'session.pending.action.set';
                        const body = { requestedAction: { v: 1, kind: 'send_now' } };
                        const issued = await invokeFromAgent(actionId, { sessionId, localId, ...body }, requesterAgent, true);
                        expect(issued.statusCode, issued.body).toBe(200);
                        const { token, binding } = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
                        const path = `/v2/sessions/${encodeURIComponent(sessionId)}/pending/${encodeURIComponent(localId)}/action`;
                        const response = await app.inject({
                            method: 'PATCH', url: path, payload: body, headers: {
                                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: token,
                                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(binding.target),
                                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                                    authorizationToken: token, effectActionId: actionId, installationId,
                                    target: binding.target, requestId: binding.requestId, method: 'PATCH', path, body, privateKey: keyPair.secretKey,
                                }),
                            },
                        });
                        expect(response.statusCode, response.body).toBe(200);
                    };
                    await retryFromAgent();
                    await expectHeld();
                    await expect(readSession()).resolves.toMatchObject({ active: false });
                    expect(vendorSubmissions).toHaveLength(1);
                    await expect(setSessionManager({
                        accountId: requester.id, sessionId, managerSessionId: requesterAgent.sessionId,
                        expectedManagerSessionId: null, authentication: createPresentUserSessionAccessAuthentication(),
                    })).resolves.toMatchObject({ ok: true });
                    await retryFromAgent();
                    await vi.waitFor(() => expect(vendorSubmissions).toHaveLength(2), { timeout: 5000 });
                    return;
                }
                // The owner's own Agent needs no lead; only the person's Stop holds it.
                const ownHeld = await invokeFromAgent(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, ownerAgent);
                expect(ownHeld.json()).toMatchObject({ execution: { ok: false, errorCode: 'held_by_person' } });
                expect(vendorRequests).toEqual(beforeManager);
                await expect(readSession()).resolves.toEqual(retired);
                await expect(setSessionManager({
                    accountId: requester.id, sessionId, managerSessionId: requesterAgent.sessionId,
                    expectedManagerSessionId: null, authentication: createPresentUserSessionAccessAuthentication(),
                })).resolves.toMatchObject({ ok: true });

                // Even its direct manager cannot lift a person's explicit Stop.
                const held = await invokeFromAgent(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' });
                expect(held.json()).toMatchObject({ execution: { ok: false, errorCode: 'held_by_person' } });
                expect(vendorRequests).toEqual(beforeManager);
                await expect(readSession()).resolves.toEqual(retired);
                const ownerOpened = await invoke(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' }, startHeaders);
                expect(ownerOpened.json()).toMatchObject({ execution: { ok: true } });
                const beforeEditorStop = await readSession();
                const requestsBeforeEditorStop = [...vendorRequests];
                const editorStop = await invokeFromAgent(SESSION_STOP_ACTION_ID_V1, { sessionId });
                expect(editorStop.json()).toMatchObject({
                    execution: { ok: false, errorCode: 'session_access_session_not_found' },
                });
                expect(vendorRequests).toEqual(requestsBeforeEditorStop);
                await expect(readSession()).resolves.toEqual(beforeEditorStop);

                const lifecycleStop = await invoke(SESSION_STOP_ACTION_ID_V1, {
                    sessionId, stopIntent: 'lifecycle_control',
                }, startHeaders);
                expect(lifecycleStop.json()).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                const lifecycleRetired = await readSession();
                expect(lifecycleRetired.active).toBe(false);

                const reopened = await invokeFromAgent(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' });
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json()).toMatchObject({ execution: { ok: true } });
                const next = await readSession();
                expect(next.active).toBe(true);
                expect(next.publisherGeneration).toBeGreaterThan(lifecycleRetired.publisherGeneration);
                expect(next.runtimeMachineTarget).toEqual(retired.runtimeMachineTarget);

                // The runtime ended without a person stopping it: the leading Session's message starts it again.
                await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'lifecycle_control' }, startHeaders);
                expect((await readSession()).active).toBe(false);
                const sent = await invokeFromAgent(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: 'follow-up prompt' });
                expect(sent.statusCode, sent.body).toBe(200);
                expect(sent.json()).toMatchObject({ execution: { ok: true } });
                await vi.waitFor(async () => {
                    const turn = await db.sessionTurn.findFirst({ where: { sessionId, agentTurnId: 'run-2' },
                        select: { status: true } });
                    // The stream closes without a result; the run itself says that it finished.
                    if (turn?.status !== 'completed') {
                        const pending = await db.sessionPendingMessage.findMany({ where: { sessionId }, select: {
                            status: true, deliveryState: true, deliveryBlockedReason: true, discardedReason: true,
                        } });
                        expect(turn?.status, JSON.stringify({ vendorRequests, pending, hostFailures, diagnosticCodes })).toBe('completed');
                    }
                }, { timeout: 30_000 });
                await waitForReply('reply from run-2');
                const turn = await db.sessionTurn.findFirstOrThrow({ where: { sessionId, agentTurnId: 'run-2' } });
                await vi.waitFor(async () => {
                    await expect(db.usageEvent.findMany({ where: { sessionId }, select: {
                        accountId: true, turnId: true, totalTokens: true,
                    } })).resolves.toEqual([{ accountId: owner.id, turnId: turn.turnId, totalTokens: 10 }]);
                });
                const requestsBeforeRefresh = [...vendorRequests];
                expect(await observeTranscript(viewer.id)).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                    ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
                }));
                expect(vendorRequests).toEqual(requestsBeforeRefresh);
                expect(await observeTranscript(requester.id)).toHaveBeenCalledExactlyOnceWith({
                    ok: true, result: { status: 'observed' },
                });
                expect(vendorRequests).toEqual(requestsBeforeRefresh);
                const replies = await db.sessionMessage.findMany({ where: { sessionId }, select: { id: true, content: true } });
                const recoveredReplies = replies.filter(message => JSON.stringify(message.content).includes('reply from run-2'));
                expect(recoveredReplies).toHaveLength(1);
                const [recoveredReply] = recoveredReplies;
                await vi.waitFor(() => {
                    expect(viewerSocket.emit).toHaveBeenCalledWith('update', expect.objectContaining({
                        body: expect.objectContaining({
                            t: 'new-message', sid: sessionId,
                            message: expect.objectContaining({ id: recoveredReply?.id }),
                        }),
                    }));
                }, { timeout: 30_000 });
                expect(usedOwnerCredential.length).toBeGreaterThan(1);
                expect(usedOwnerCredential.every(Boolean)).toBe(true);
                const contribution = await db.sessionMessage.findFirstOrThrow({
                    where: { sessionId, messageRole: 'user', authorAccountId: requester.id },
                    select: { content: true, inputAdmissionReceipt: true },
                });
                expect(JSON.stringify(contribution.content)).toContain('follow-up prompt');
                expect(contribution.inputAdmissionReceipt).toMatchObject({
                    issuer: 'authenticatedAccount', actorAccountId: requester.id, sessionRelationship: 'sharedEditor',
                });
                expect(contribution.inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
                const uses = await db.homeAdministrationEvent.findMany({
                    where: { action: 'hosted_worker.secret_used', targetId: owner.id, actorAccountId: requester.id },
                    select: { summary: true },
                });
                expect(uses).toEqual(expect.arrayContaining([{ summary: expect.objectContaining({
                    resourceId, service: 'always_on', purpose: 'cloud_session',
                }) }]));
                expect(vendorSubmissions).toEqual([
                    { path: '/v1/agents', input: expect.objectContaining({ prompt: { text: 'first prompt' },
                        env: { type: 'cloud', name: 'Environment selected at birth' } }) },
                    { path: agentPath + '/runs', input: expect.objectContaining({ prompt: { text: 'follow-up prompt' } }) },
                ]);
                const updated = prepareSavedSecretResourceUpdateContentV1({ resourceId, resourceMode: 'plain',
                    accountMode: 'plain', storedContent, withdrawHostedWorkerConsent: cloudConsent });
                expect(updated?.content).toEqual({ ...storedContent.v, hostedWorkerConsents: [otherConsent] });
                const withdrawal = await app.inject({
                    method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], headers: startHeaders,
                    payload: { resourceId, expectedRevision: 1, displayName: 'Cursor Cloud', kind: 'token',
                        storedContent: { t: 'plain', v: updated?.content },
                    },
                });
                expect(withdrawal.statusCode, withdrawal.body).toBe(200);
                expect(withdrawal.json()).toMatchObject({ resourceId, revision: 2 });
                const beforeWithdrawalSend = [...vendorRequests];
                const afterWithdrawal = await invokeFromAgent(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId, message: 'Send after the Session owner withdrew consent',
                });
                expect(afterWithdrawal.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                await vi.waitFor(() => expect(diagnosticCodes).toContain('cloud_credential_missing'), { timeout: 30_000 });
                const startAfterWithdrawal = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                    ...startInput, initialInput: { text: 'Start after withdrawal' },
                }, startHeaders);
                expect(startAfterWithdrawal.json()).toMatchObject({ execution: { ok: false, errorCode: 'cloud_credential_missing' } });
                expect(vendorRequests).toEqual(beforeWithdrawalSend);
                await invoke(SESSION_STOP_ACTION_ID_V1, { sessionId }, startHeaders);
            } finally {
                for (const agent of [requesterAgent, ownerAgent]) sourceMachineBySession.delete(agent.sessionId);
            }
        } finally {
            releaseTakeUpRead.resolve();
            releaseReplayOpen.resolve();
            releaseCursorStream.resolve();
            releaseCursorUsage.resolve();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
        }
    }

    it('passes the admitted Hosted Analytics query to Home over Action HTTP and MCP while refusing direct PAT access', async () => {
        const { actionId, input } = analyticsCase;
        const native = await direct(actionId, input);
        expect(native.statusCode, native.body).toBe(403);
        expect(native.json()).toEqual({ error: 'present_user_required' });

        const external = await invoke(actionId, input);
        expect(external.statusCode, external.body).toBe(200);
        const failure = { errorCode: 'hosted_analytics_not_configured' };
        expect(external.json()).toMatchObject({ execution: { ok: false, ...failure } });
        await expect(mcp(actionId, input)).resolves.toMatchObject(failure);
    });

    it('serves retained native import counts to an exact bearer-only grant through Action HTTP and remote MCP', async () => {
        const actionId = USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1;
        const other = await db.account.create({ data: { publicKey: 'coverage-other-account' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: 'ciphertext' } });
        const otherMachine = await db.machine.create({ data: { id: randomUUID(), accountId: other.id, metadata: 'ciphertext' } });
        await db.usageEvent.createMany({ data: [machine, otherMachine].map(row => ({
            accountId: row.accountId, machineId: row.id, observedAt: new Date(100),
            agentId: 'codex', source: 'codex-native', scope: 'turn_delta', isCumulative: false,
            externalKey: randomUUID(), metadata: { captureOrigin: 'native' },
        })) });
        const grant = await issue([actionId]);
        const native = bindHomeDomainActionHttpRequestV1(actionId, {});
        const request = { method: 'POST' as const, url: native.path, payload: native.body };
        const person = await auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const owner = await app.inject({ ...request, headers: { authorization: `Bearer ${person}` } });
        expect(owner.statusCode, owner.body).toBe(200);
        const result = UsageNativeImportCoverageResultSchema.parse(owner.json());
        expect(result.imports).toEqual([expect.objectContaining({ machineId: machine.id, recordCount: 1 })]);

        const raw = await app.inject({ ...request, headers: grant });
        expect(raw.statusCode).toBe(403);
        expect(raw.json()).toEqual({ error: 'present_user_required' });
        const wrongAction = await invoke(actionId, {});
        expect(wrongAction.statusCode, wrongAction.body).toBe(403);
        expect(wrongAction.json()).toMatchObject({ error: 'credential_scope_denied' });

        const external = await invoke(actionId, {}, grant);
        expect(external.statusCode, external.body).toBe(200);
        expect(external.json()).toMatchObject({ execution: { ok: true, result } });
        await expect(mcp(actionId, {}, grant)).resolves.toEqual(result);
    });

    it('takes a raw event export to its own check for a full token and a token that names it, and not for another token', async () => {
        const actionId = DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1;
        const [named, other] = [await issue([actionId]), await issue([analyticsCase.actionId])];
        const { serverId, environmentId, since, until } = analyticsCase.input.input;
        const input = { operation: 'export', input: {
            serverId, environmentId, since, until, limit: 1,
        } };
        const response = await invoke(actionId, input, fullBearer);
        expect(response.statusCode, response.body).toBe(200);
        // This Home has no analytics store, so the export's own handler answers.
        expect(response.json(), response.body).toMatchObject({ execution: { ok: false, errorCode: 'hosted_analytics_not_configured' } });
        const refused = await invoke(actionId, input, other);
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toMatchObject({ error: 'credential_scope_denied' });
        // On MCP a full token first meets the approval question, which an encrypted Account can only answer on a computer.
        await expect(mcp(actionId, input, fullBearer)).resolves.toMatchObject({ errorCode: 'e2ee_machine_required' });
        const reached = await invoke(actionId, input, named);
        expect(reached.json(), reached.body).toMatchObject({ execution: { ok: false, errorCode: 'hosted_analytics_not_configured' } });
        await expect(mcp(actionId, input, named)).resolves.toMatchObject({ errorCode: 'hosted_analytics_not_configured' });
    });

    it('requests approval by default for raw event export on external MCP', async () => {
        const actionId = DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1;
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const token = await auth.createToken(id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const { serverId, environmentId, since, until } = analyticsCase.input.input;
        const result = await mcp(actionId, { operation: 'export', input: {
            serverId, environmentId, since, until, limit: 1,
        } }, { authorization: `Bearer ${token}` });
        expect(result).toMatchObject({
            errorCode: 'approval_required', details: { artifactId: expect.any(String), status: 'open' },
        });
        expect(result).not.toHaveProperty('result');
        expect(await db.artifact.findUnique({ where: { id: result.details.artifactId }, select: { accountId: true } }))
            .toEqual({ accountId: id });
    });

    it('refuses another Action on the same origin when the scoped credential only grants Account Plan', async () => {
        const grant = await issue([planCase.actionId]);
        const { actionId, input } = casesWithStrictRefusals[0];
        const response = await invoke(actionId, input, grant);
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toMatchObject({ error: 'credential_scope_denied' });
    });
});
