import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL } from "@happier-dev/protocol/auth/accountApiTokenCredentialV1";
import { isExternalActionRequestVersionAllowedForAccountModeV1 } from "@happier-dev/protocol/actions/externalActionApi";
import type { FastifyRequest } from "fastify";
import { createActionExecutor } from "@happier-dev/protocol/actions/actionExecutor";
import { createWorkflowAccountRunActionOwner } from "@happier-dev/protocol/actions/executor/workflowRunActions";
import type { ActionExecuteResult, ActionExecutorContext } from "@happier-dev/protocol/actions";
import { parseActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import { SessionListActionInputV1Schema } from "@happier-dev/protocol/actions/specs/session/reads";
import { ACTION_SPEC_GET_ACTION_ID_V1, ACTION_SPEC_SEARCH_ACTION_ID_V1, WORKFLOW_RUN_LIST_ACTION_ID_V1, WORKFLOW_RUN_SUMMARY_ACTION_ID_V1, type ActionId } from "@happier-dev/protocol/actions/actionIds";
import { SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 } from "@happier-dev/protocol/actions/sessionCapabilitiesActionIdsV1";
import { TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 } from "@happier-dev/protocol/teams/credentials/actionIdsV1";
import { TEAM_CREDENTIAL_ACTION_INPUT_SCHEMAS_V1 } from "@happier-dev/protocol/teams/credentials/actionsV1";
import {
    DEPLOYMENT_DATA_PAGE_ACTION_ID_V1,
    DEPLOYMENT_DOMAIN_GET_ACTION_ID_V1,
    DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1,
    DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1,
} from "@happier-dev/protocol/deployments/deploymentActionIdsV1";
import {
    DeploymentActionInputSchemasV1,
    DeploymentEnvironmentListInputV1Schema,
} from "@happier-dev/protocol/deployments/deploymentActionsV1";
import { DiscussionListInputV1Schema, DiscussionListResultV1Schema } from "@happier-dev/protocol/discussions/actions";
import { DiscussionMessageContentV1StoredSchema, DiscussionTitleV1StoredSchema } from "@happier-dev/protocol/discussions/content";
import { createDiscussionMessageRefV1 } from "@happier-dev/protocol/discussions/messageRefs";
import { projectSessionSummaryV1 } from "@happier-dev/protocol/sessions/control/contract";
import { USAGE_PRICE_ACTION_IDS } from "@happier-dev/protocol/usage/usageActionIdsV1";
import { projectUsageModelPriceDelivery, UsageModelPriceReadInputSchema } from "@happier-dev/protocol/usage/usageModelPriceDelivery";
import {
    WorkflowActionInputSchemasV1, workflowRunSummariesRequireAccountContentV1,
} from "@happier-dev/protocol/workflows/actionsV1";

import { listHomeActionArtifacts } from "@/app/artifacts/listHomeActionArtifacts";
import type { Fastify } from "@/app/api/types";
import { listDeploymentDataPageInTx, listDeploymentDomainPageInTx } from "@/app/deployments/deploymentAccountPageReadService";
import { listDeploymentDomainsInTx, readDeploymentDomainInTx } from "@/app/deployments/deploymentDomainService";
import {
    listDeploymentEnvironmentsInTx,
    listDeploymentReceiptsInTx,
    readDeploymentEnvironmentInTx,
    readDeploymentReceipt,
} from "@/app/deployments/deploymentReadService";
import { listDiscussions } from "@/app/discussions/queries";
import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { SessionListCredentialScopeDeniedError, SessionListInvalidCursorError, SessionListUnavailableQueryError,
    listSessionsForAccount } from "@/app/session/listing/service";
import { createV2SessionListServerTiming } from "@/app/session/listing/timing";
import { isSessionMetadataPrivacyUpgradeRequiredError } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { discoverCredentialEntitlements, readCredentialEntitlement } from "@/app/teams/credentials/readCredentialEntitlement";
import { readUsageModelPriceCatalog } from "@/app/usage/usageModelPriceCatalog";
import { listStoredWorkflowRuns, readStoredWorkflowRunSummaries, WorkflowRunListStorageOperationSchema } from "@/app/workflows/runs/listStorage";
import { inReadSnapshot } from "@/storage/inTx";

async function listHomeSessions(request: FastifyRequest, rawInput: unknown): Promise<ActionExecuteResult> {
    const input = SessionListActionInputV1Schema.parse(rawInput);
    if (input.project || input.query || input.underSessionId || input.view === "awareness"
        || input.includeLastMessagePreview || input.resumableOnly || input.includeRows) {
        return { ok: false, errorCode: "action_unavailable", error: "This Session list selection requires a keyholding host." };
    }
    if (input.activeOnly && input.archivedOnly) {
        return { ok: false, errorCode: "invalid_parameters", error: "activeOnly and archivedOnly cannot be combined." };
    }
    try {
        const page = await listSessionsForAccount({
            userId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
            source: { kind: "legacy", storage: input.archivedOnly ? "archived" : "active",
                activeOnly: input.activeOnly, cursor: input.cursor ?? undefined, limit: input.limit, includePinned: false },
            rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming(request),
        });
        if (!page || !("sessions" in page)) {
            return { ok: false, errorCode: "action_unavailable", error: "Session listing is unavailable." };
        }
        const { sessions, nextCursor, hasNext, metadataUpgradeRequiredCount } = page;
        return { ok: true, result: { sessions: sessions.flatMap(row => {
            const projection = row.displayProjectionV1;
            const shared = projection?.shared.t === "plain" ? projection.shared.v.display : undefined;
            const owner = projection?.owner?.t === "plain" ? projection.owner.v.display : undefined;
            if (owner?.hiddenSystemSession && !input.includeSystem) return [];
            const metadata = { bot: shared?.bot, botFace: shared?.botFace, summary: { text: shared?.summaryText } };
            return [projectSessionSummaryV1({ row, metadata, encryption: null })];
        }), nextCursor, hasNext, metadataUpgradeRequiredCount } };
    } catch (error) {
        const errorCode = error instanceof SessionListInvalidCursorError ? "invalid_parameters"
            : error instanceof SessionListCredentialScopeDeniedError ? error.code
            : error instanceof SessionListUnavailableQueryError ? "action_unavailable"
            : isSessionMetadataPrivacyUpgradeRequiredError(error) ? "metadata_privacy_upgrade_required" : null;
        if (errorCode) return { ok: false, errorCode, error: errorCode };
        throw error;
    }
}

type HomeAccountRead = Readonly<{
    content: "clear" | "account";
    requiresAccountContentForInput?: (input: unknown) => boolean;
    externalHttp?: true;
    allowsExplicitMachine?: true;
    checksSettingsOnOwnMachine?: true;
    execute: (input: unknown, request: FastifyRequest, context: ActionExecutorContext, app: Fastify, accountMode?: "plain" | "e2ee") => Promise<ActionExecuteResult>;
}>;

async function executeHomeWorkflowRunRead(
    action: Readonly<{ actionId: "workflow.run.list"; input: ReturnType<typeof WorkflowActionInputSchemasV1["workflow.run.list"]["parse"]> }>
        | Readonly<{ actionId: typeof WORKFLOW_RUN_SUMMARY_ACTION_ID_V1; input: ReturnType<typeof WorkflowActionInputSchemasV1[typeof WORKFLOW_RUN_SUMMARY_ACTION_ID_V1]["parse"]> }>,
    request: FastifyRequest,
    context: ActionExecutorContext,
): Promise<ActionExecuteResult> {
    if (action.actionId === WORKFLOW_RUN_LIST_ACTION_ID_V1 && action.input.repositoryWorkflows !== undefined) {
        return { ok: false, errorCode: "client_required", error: "Use a signed-in Happier app or CLI to list repository Workflow history." };
    }
    const owner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => request.userId,
        resolveSubjectServerId: async () => await readCurrentServerIdentityId(),
        resolveReadEncryption: async () => ({ witness: { mode: "plain" } }),
        // The read ports cannot start work, open a Machine workspace, or prepare recipient keys.
        resolveEncryption: async () => { throw new Error("workflow_run_list_requires_read_encryption"); },
        definitions: { get: async () => { throw new Error("workflow_run_list_has_no_definition_port"); } },
        normalizeAbsolutePath: () => null,
        randomBytes: () => { throw new Error("workflow_run_list_has_no_write_port"); },
        storage: { execute: async operation => {
            const authentication = readSessionAccessAuthenticationFromRequest(request);
            if (operation.operation === "summaries") {
                return await readStoredWorkflowRunSummaries(request.userId, operation.request, operation.pageByteLimit, authentication);
            }
            return await listStoredWorkflowRuns(request.userId, WorkflowRunListStorageOperationSchema.parse(operation), authentication);
        } },
    });
    try {
        return { ok: true, result: await owner.execute({ ...action, context }) };
    } catch (error) {
        const failure = parseActionExecuteFailure(error);
        if (failure) return failure;
        throw error;
    }
}

async function listHomeDiscussions(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    if (!await isServerFeatureEnabledForHome("sessions.conversations", { request })) {
        return { ok: false, errorCode: "discussions_unavailable", error: "discussions_unavailable" };
    }
    const serverId = await readCurrentServerIdentityId();
    if (!serverId) return { ok: false, errorCode: "server_identity_unavailable", error: "server_identity_unavailable" };
    const page = await listDiscussions({ ...DiscussionListInputV1Schema.parse(input),
        actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
    });
    if (!page.ok) return { ok: false, errorCode: page.error, error: page.error };
    const discussions = page.value.discussions.map(({ titleContent, firstMessage, taskKey: _taskKey, artifactKey: _artifactKey, latestMessage, ...row }) => {
        const title = DiscussionTitleV1StoredSchema.safeParse(titleContent.t === "plain" ? titleContent.v : null);
        const readMessage = (content: typeof titleContent | undefined) => {
            const parsed = DiscussionMessageContentV1StoredSchema.safeParse(content?.t === "plain" ? content.v : null);
            return parsed.success ? parsed.data : null;
        };
        const openedFirst = firstMessage && { ...firstMessage, content: readMessage(firstMessage.content),
            messageRef: createDiscussionMessageRefV1({ serverId, discussionId: row.id }, firstMessage) };
        return { ...row, title: title.success ? title.data.title : null,
            ...(firstMessage !== undefined ? { firstMessage: openedFirst } : {}),
            latestMessage: { ...latestMessage,
                ...(latestMessage.content !== undefined ? { content: readMessage(latestMessage.content) } : {}),
            },
        };
    });
    return { ok: true, result: DiscussionListResultV1Schema.parse({ v: 1, serverId, discussions,
        nextCursor: page.value.nextCursor, hasArchived: page.value.hasArchived,
        incomplete: discussions.some(row => row.title === null || row.firstMessage?.content === null || row.latestMessage.content === null),
    }) };
}

function deploymentReadResult<Result extends { ok: true } | { ok: false; error: string; errorCode?: string; details?: unknown; signInTeamId?: string }>(
    result: Result,
): ActionExecuteResult {
    if (result.ok) return { ok: true, result };
    const errorCode = result.errorCode ?? result.error;
    const details = result.details ?? (result.signInTeamId === undefined ? undefined : { signInTeamId: result.signInTeamId });
    return { ok: false, errorCode, error: errorCode, ...(details === undefined ? {} : { details }) };
}

async function listHomeDeploymentEnvironments(input: unknown, request: FastifyRequest, context: ActionExecutorContext): Promise<ActionExecuteResult> {
    const selection = DeploymentEnvironmentListInputV1Schema.parse(input);
    const authentication = readTeamOperationAuthenticationFromRequest(request);
    const result = await inReadSnapshot(tx => listDeploymentEnvironmentsInTx(
        tx, request.userId, selection, authentication,
    ));
    if (result.ok && selection.projection === 'findPreview' && selection.machineId === undefined
        && selection.previewRepository && selection.findPreview) {
        const { readHostedNativePreviewsForRepository } = await import('@/app/deployments/hostedDeploymentFindPreview');
        const preview = await readHostedNativePreviewsForRepository({
            serverId: selection.serverId,
            ...(selection.projectSourceId ? { projectSourceId: selection.projectSourceId } : {}),
            repository: selection.previewRepository,
            findPreview: selection.findPreview,
            includeNativePreviewCandidates: selection.includeNativePreviewCandidates,
            previewBrokerJob: selection.previewBrokerJob,
            requesterAccountId: request.userId,
            requestId: request.id,
            authentication,
            signal: context.signal ?? new AbortController().signal,
        });
        return 'nativePreviews' in preview ? deploymentReadResult({ ...result, ...preview }) : preview;
    }
    return deploymentReadResult(result);
}

async function getHomeDeploymentEnvironment(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const selection = DeploymentActionInputSchemasV1["deployments.environments.get"].parse(input);
    const result = await inReadSnapshot(tx => readDeploymentEnvironmentInTx(
        tx, request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
    ));
    return deploymentReadResult(result);
}

async function getHomeDeploymentReceipt(input: unknown, request: FastifyRequest, context: ActionExecutorContext): Promise<ActionExecuteResult> {
    const selection = DeploymentActionInputSchemasV1[DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1].parse(input);
    const result = await readDeploymentReceipt(request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
        undefined, { id: request.id, abortSignal: () => context.signal ?? new AbortController().signal });
    return deploymentReadResult(result);
}

async function listHomeDeploymentReceipts(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const selection = DeploymentActionInputSchemasV1["deployments.receipts.list"].parse(input);
    const result = await inReadSnapshot(tx => listDeploymentReceiptsInTx(
        tx, request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
    ));
    return deploymentReadResult(result);
}

async function getHomeDeploymentDomain(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const selection = DeploymentActionInputSchemasV1["deployments.domains.get"].parse(input);
    const result = await inReadSnapshot(tx => readDeploymentDomainInTx(
        tx, request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
    ));
    return deploymentReadResult(result);
}

async function listHomeDeploymentDomains(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const selection = DeploymentActionInputSchemasV1["deployments.domains.list"].parse(input);
    const result = await inReadSnapshot(tx => listDeploymentDomainsInTx(
        tx, request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
    ));
    return deploymentReadResult(result);
}

async function pageHomeDeploymentDomains(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const selection = DeploymentActionInputSchemasV1["deployments.domains.page"].parse(input);
    const result = await inReadSnapshot(tx => listDeploymentDomainPageInTx(
        tx, request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
    ));
    return deploymentReadResult(result);
}

async function pageHomeDeploymentData(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const selection = DeploymentActionInputSchemasV1["deployments.data.page"].parse(input);
    const result = await inReadSnapshot(tx => listDeploymentDataPageInTx(
        tx, request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
    ));
    return deploymentReadResult(result);
}

function listHomeArtifacts(input: unknown, request: FastifyRequest, context: ActionExecutorContext, _app: Fastify, accountMode?: "plain" | "e2ee"): Promise<ActionExecuteResult> {
    return createActionExecutor({
        artifactAction: async invocation => {
            if (invocation.actionId !== "artifact.list") throw new Error("artifact_list_has_no_write_port");
            const result = await listHomeActionArtifacts(request, invocation.input, accountMode, invocation.signal);
            return result.ok ? result.result : result;
        },
    }).execute("artifact.list", input, context);
}

let cachedCatalogActionExecutor: ReturnType<typeof createActionExecutor> | undefined;
function getCatalogActionExecutor() {
    cachedCatalogActionExecutor ??= createActionExecutor({});
    return cachedCatalogActionExecutor;
}

const accountReadPorts = new Map<ActionId, HomeAccountRead>([
    [SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1, {
        content: "clear",
        externalHttp: true,
        execute: async () => ({
            ok: false,
            errorCode: "client_required",
            error: "Use a signed-in Happier app or CLI to preview capabilities for this Temporary Computer.",
        }),
    }],
    [USAGE_PRICE_ACTION_IDS.get, {
        content: "clear",
        checksSettingsOnOwnMachine: true,
        externalHttp: true,
        execute: async input => {
            const selection = UsageModelPriceReadInputSchema.parse(input);
            return { ok: true, result: projectUsageModelPriceDelivery(await readUsageModelPriceCatalog(), selection) };
        },
    }],
    [TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1, {
        content: "clear",
        checksSettingsOnOwnMachine: true,
        externalHttp: true,
        execute: async (input, request, _context, app) => {
            if (!await isServerFeatureEnabledForHome("teams.credentialResources", { request })) {
                return { ok: false, errorCode: "feature_disabled", error: "feature_disabled" };
            }
            const selection = TEAM_CREDENTIAL_ACTION_INPUT_SCHEMAS_V1[TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1].parse(input);
            const authentication = readTeamOperationAuthenticationFromRequest(request);
            const result = 'teamIds' in selection
                ? await discoverCredentialEntitlements(app, selection, request.userId, authentication)
                : await readCredentialEntitlement(app, selection, request.userId, authentication);
            return result.ok ? { ok: true, result: result.page } : { ok: false, errorCode: result.error, error: result.error };
        },
    }],
    ["session.list", { content: "account", execute: (input, request) => listHomeSessions(request, input) }],
    ["discussion.list", { content: "account", execute: listHomeDiscussions }],
    ["artifact.list", { content: "account", execute: listHomeArtifacts }],
    ["workflow.run.list", { content: "account", externalHttp: true,
        execute: (input, request, context) => executeHomeWorkflowRunRead({
            actionId: "workflow.run.list", input: WorkflowActionInputSchemasV1["workflow.run.list"].parse(input),
        }, request, context) }],
    [WORKFLOW_RUN_SUMMARY_ACTION_ID_V1, { content: "clear", externalHttp: true, allowsExplicitMachine: true,
        requiresAccountContentForInput: workflowRunSummariesRequireAccountContentV1,
        execute: (input, request, context) => executeHomeWorkflowRunRead({
            actionId: WORKFLOW_RUN_SUMMARY_ACTION_ID_V1, input: WorkflowActionInputSchemasV1[WORKFLOW_RUN_SUMMARY_ACTION_ID_V1].parse(input),
        }, request, context) }],
    [DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, { content: "account", externalHttp: true, execute: listHomeDeploymentEnvironments }],
    [DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { content: "account", externalHttp: true, execute: getHomeDeploymentEnvironment }],
    [DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, { content: "account", externalHttp: true, execute: getHomeDeploymentReceipt }],
    [DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, { content: "account", externalHttp: true, execute: listHomeDeploymentReceipts }],
    [DEPLOYMENT_DOMAIN_GET_ACTION_ID_V1, { content: "account", externalHttp: true, execute: getHomeDeploymentDomain }],
    [DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, { content: "account", externalHttp: true, execute: listHomeDeploymentDomains }],
    [DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1, { content: "account", externalHttp: true, execute: pageHomeDeploymentDomains }],
    [DEPLOYMENT_DATA_PAGE_ACTION_ID_V1, { content: "account", externalHttp: true, execute: pageHomeDeploymentData }],
    ["workflow.starters.list", {
        content: "clear",
        checksSettingsOnOwnMachine: true,
        externalHttp: true,
        execute: (input, _request, context) => getCatalogActionExecutor().execute("workflow.starters.list", input, context),
    }],
    ["workflow.starters.resolve", {
        content: "clear",
        checksSettingsOnOwnMachine: true,
        externalHttp: true,
        execute: (input, _request, context) => getCatalogActionExecutor().execute("workflow.starters.resolve", input, context),
    }],
    [ACTION_SPEC_SEARCH_ACTION_ID_V1, {
        content: "clear",
        externalHttp: true,
        execute: (input, _request, context) => getCatalogActionExecutor().execute(ACTION_SPEC_SEARCH_ACTION_ID_V1, input, context),
    }],
    [ACTION_SPEC_GET_ACTION_ID_V1, {
        content: "clear",
        externalHttp: true,
        execute: (input, _request, context) => getCatalogActionExecutor().execute(ACTION_SPEC_GET_ACTION_ID_V1, input, context),
    }],
]);

/** Select a Home execution port after placement has been resolved by the Action spec. */
export function resolveHomeAccountRead(actionId: ActionId): HomeAccountRead | undefined {
    return accountReadPorts.get(actionId);
}

/** Open an admitted Home read using the plaintext transport shared by HTTP and remote MCP. */
export async function executeHomeAccountRead(
    read: HomeAccountRead,
    input: unknown,
    request: FastifyRequest,
    admission: Readonly<{ context: ActionExecutorContext; encryptionMode: "plain" | "e2ee" }>,
    signal: AbortSignal,
    app: Fastify,
): Promise<ActionExecuteResult> {
    if ((read.content === "account" || read.requiresAccountContentForInput?.(input)) && !isExternalActionRequestVersionAllowedForAccountModeV1({
        accountEncryptionMode: admission.encryptionMode,
        envelopeVersion: 1,
    })) {
        return { ok: false, errorCode: "e2ee_machine_required",
            error: request.apiTokenPrincipal
                ? API_TOKEN_ENCRYPTED_CONTENT_REFUSAL
                : "This action requires end-to-end encrypted Machine execution and cannot be decrypted on the Home server." };
    }
    return await read.execute(input, request, { ...admission.context, signal }, app, admission.encryptionMode);
}
