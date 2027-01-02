import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { API_TOKEN_PRESENT_USER_REFUSAL } from "@happier-dev/protocol/auth/accountApiTokenCredentialV1";
import { toWebRequest } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { memorySkillFiles, SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createRequestAbortSignal } from "@/app/api/utils/createRequestAbortSignal";
import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";

import { buildApprovalRequestArtifactHeaderV1 } from "@happier-dev/protocol/approvals/approvalArtifactHeaderV1";
import { ApprovalRequestV2Schema } from "@happier-dev/protocol/approvals/approvalRequestV1";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol/storage/artifactStoredContent";
import { ACTION_INVOKE_ACTION_ID_V1, isCustomerReferralActionId, MACHINE_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, WORKFLOW_RUN_CANCEL_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from "@happier-dev/protocol/actions/actionIds";
import { bindCallerInput } from "@happier-dev/protocol/actions/executor/callerInput";
import { ACTION_EXECUTE_TOOL_NAME, actionExecuteToolInputSchema } from "@happier-dev/protocol/actions/actionInvokeInput";
import {
    evaluateApiTokenActionDiscoveryV1,
    findActionSpec,
    projectActionAgentToolOutput,
    getActionSpec,
    listActionSpecMcpToolBindings,
    listDefaultDirectMcpToolActionIds,
    resolveActionExecutionPlacementForInput,
} from "@happier-dev/protocol/actions/actionSpecs";
import { isActionDirectToolExposedOn, isActionDiscoverableOnToolSurface } from "@happier-dev/protocol/actions/actionToolExposure";
import { canMachineRunHomeActionV1, isHomeClearInputActionSpecV1, isHomeDomainActionIdV1, isHomeDomainActionInputV1 } from "@happier-dev/protocol/actions/homeDomainActionFamily";
import { isSignedRootActionSpec } from "@happier-dev/protocol/actions/actionSpecNormalization";
import { zodSchemaToJsonSchemaObject } from "@happier-dev/protocol/actions/actionInputJsonSchema";
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import { actionInputValidationFailure } from "@happier-dev/protocol/actions/executor/actionInputValidation";
import {
    isExternalActionRequestVersionAllowedForAccountModeV1,
    type ExternalActionRequestEnvelope,
    type ExternalActionTargetV1,
} from "@happier-dev/protocol/actions/externalActionApi";
import { SESSION_INPUT_STEER_ACCESS_REQUIRED_MESSAGE } from "@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1";
import { projectNativeJsonValueForTransport } from "@happier-dev/protocol/json/strictJsonValue";
import { parseQualifiedPluginActionId } from "@happier-dev/protocol/plugins/actions/qualifiedActionId";
import { resolveExternalActionTargetFromInputV1 } from "@happier-dev/protocol/actions/externalActionTargetSelectors";
import {
    isManagedRetainedControlInvocation,
    ManagedMachineActionInputSchemasV1,
} from "@happier-dev/protocol/machines/managed/actionsV1";
import { evaluateApiTokenGrantV1, isActionWithheldFromApiTokensV1, hasApiTokenEncryptedContentConsentV1, hasApiTokenGrantLimitsV1, isApiTokenSessionListOpenOnAnyMachineV1, readApiTokenActionNamedTargetsV1, readApiTokenGrantAvailabilityV1, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { MCP_EVENTS_EXTENSION_ID, SUPPORTED_MCP_PROTOCOL_VERSIONS } from "@happier-dev/protocol/mcp/protocol2026V1";
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from "@happier-dev/protocol/server/http/requestBodyBoundsV1";
import { WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1 } from "@happier-dev/protocol/workflows/workflowWorkspaceV1";

import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { executeAdmittedHomeDomainAction, executeAdmittedWorkflowRunCancelAction } from "@/app/api/routes/actions/executeAdmittedHomeDomainAction";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { findOwnOnlineExternalActionMachineId } from "@/app/machines/machineStateGuards";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";

import { admitHeadlessAction, readHeadlessActionAccountState, readHeadlessActionToolSettings, type HeadlessActionAccountState } from "../actions/headlessActionAdmission";
import { executeHomeAccountRead, resolveHomeAccountRead } from "../actions/executeHomeAccountRead";
import { readExternalActionRequestPrincipal } from "../actions/requestPrincipal";
import {
    formatRemoteMcpWwwAuthenticateHeader,
    isMcpOAuthResourceAllowedForHome,
    hasHomeMcpOAuthScope,
    registerRemoteMcpOAuthRoutes,
    resolveRemoteMcpPublicBaseUrl,
    type RegisterRemoteMcpOAuthRoutesDependencies,
} from "./registerRemoteMcpOAuthRoutes";
import { createRemoteMcpEvents, type RemoteMcpEventsDependencies } from "./remoteMcpEvents";
import { readRemoteMcpExecution } from "./remoteMcpExecution";
import {
    presentSessionRequestCard, registerSessionRequestCardResource, SESSION_REQUEST_CARD_URI,
    SESSION_REQUEST_SHOW_TOOL_NAME, SessionRequestCardInputSchema, unreadableSessionRequestCard,
} from "./remoteMcpSessionRequestCard";
import { REMOTE_MCP_SESSIONS_SKILL_MARKDOWN, REMOTE_MCP_SESSIONS_SKILL_NAME } from "./remoteMcpSessionsSkill";
import {
    compactRemoteMcpInputSchema,
    createRemoteMcpToolsListCatalog,
    listRemoteMcpTools,
    type RemoteMcpToolsListCatalog,
    type RemoteMcpToolDescriptor,
} from "./remoteMcpToolsListCatalog";

export const REMOTE_MCP_HTTP_PATH = "/mcp" as const;
export const REMOTE_MCP_SERVER_CARD_PATH = "/.well-known/mcp/server-card.json" as const;

const REMOTE_MCP_SERVER_INFO = Object.freeze({
    name: "dev.happier/home-mcp",
    title: "Happier Home MCP",
    version: "0.3.0",
});

const REMOTE_MCP_CAPABILITIES = Object.freeze({
    tools: Object.freeze({
        listChanged: false,
    }),
    extensions: { [MCP_EVENTS_EXTENSION_ID]: {} },
});

export type RegisterRemoteMcpRoutesDependencies = Readonly<{
    dispatch?: ExternalActionDaemonDispatcher;
    oauth?: RegisterRemoteMcpOAuthRoutesDependencies;
    events?: Pick<RemoteMcpEventsDependencies, "fetch">;
}>;

const FALLBACK_OBJECT_JSON_SCHEMA = Object.freeze({
    type: "object",
    properties: {},
});

// The SDK validates the MCP envelope. Happier also supports catalog options
// in tools/list params or _meta, which its core tools/list schema would strip.
const ToolsListParamsSchema = z.looseObject({});
const NamedWorkflowProjectSelectorSchema = z.looseObject({
    projectTarget: z.optional(WorkflowProjectTargetV1Schema),
});
const RemoteActionExecuteInputSchema = z.extend(actionExecuteToolInputSchema, NamedWorkflowProjectSelectorSchema.shape)
    .check(z.refine(({ machineId, projectTarget }) => machineId === undefined || projectTarget === undefined, {
        path: ["projectTarget"], message: "Choose either machineId or projectTarget",
    }));

let cachedRawBindingIndex: ReadonlyMap<string, ActionId> | null = null;
const cachedEligibleActionByToolName = new Map<string, ActionId | null>();
const cachedInputJsonSchemaByTarget = new WeakMap<object, Readonly<Record<string, unknown>>>();
const cachedCatalogs = new Map<boolean, RemoteMcpToolsListCatalog>();
let cachedMachineSelector: unknown;
let cachedProjectSelector: unknown;

function isStandaloneRemoteMcpSpecEligible(spec: ReturnType<typeof getActionSpec>): boolean {
    return (
        isSignedRootActionSpec(spec)
        // Customer referrals share the signed MCP approval ingress. PAT exposure
        // still comes from the public Action catalog in readExternalActionRequestPrincipal.
        && (spec.surfaces.api === true || isCustomerReferralActionId(spec.id))
        && spec.surfaces.mcp === true
        && !isActionWithheldFromApiTokensV1(spec.id)
    );
}

function readRemoteMcpToolInputSchema(spec: ReturnType<typeof getActionSpec>) {
    const mcpBinding = spec.surfaceBindings?.mcp;
    return mcpBinding && "inputSchema" in mcpBinding && mcpBinding.inputSchema ? mcpBinding.inputSchema : spec.inputSchema;
}

function inputAcceptsRemoteMcpMachineSelector(schema: z.core.$ZodType): boolean {
    const definition = (schema as z.core.$ZodTypes)._zod.def;
    if (definition.type === "object") return !Object.hasOwn(definition.shape, "machineId");
    return definition.type === "union" && definition.options.every(inputAcceptsRemoteMcpMachineSelector);
}

/**
 * Named tools accept the same optional machineId as action_execute when the Action
 * supports Machine execution. Account reads can also support explicit Machine requests.
 * Every input branch must be an object without a machineId of its own.
 */
function acceptsRemoteMcpMachineSelector(spec: ReturnType<typeof getActionSpec>): boolean {
    const accountRead = resolveHomeAccountRead(spec.id);
    if (spec.executionPlacement !== "account"
        || (accountRead?.content === "clear" && !accountRead.allowsExplicitMachine)
        || (spec.serverTransport !== undefined && isHomeDomainActionIdV1(spec.id))) return false;
    return inputAcceptsRemoteMcpMachineSelector(readRemoteMcpToolInputSchema(spec));
}

function buildActionExecuteInputJsonSchema(): Readonly<Record<string, unknown>> {
    const schema = compactRemoteMcpInputSchema(
        zodSchemaToJsonSchemaObject(RemoteActionExecuteInputSchema, { target: "draft-7" }),
    );
    cachedMachineSelector ??= (schema.properties as Readonly<Record<string, unknown>>).machineId;
    return schema;
}

function withRemoteMcpMachineSelector(
    schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
    // A named-only page needs this Action input field without the full action_execute schema.
    cachedMachineSelector ??= Object.freeze(compactRemoteMcpInputSchema(
        zodSchemaToJsonSchemaObject(actionExecuteToolInputSchema.shape.machineId, { target: "draft-7" }),
    ));
    const properties = schema.properties && typeof schema.properties === "object"
        ? schema.properties as Readonly<Record<string, unknown>> : {};
    const selected: Record<string, unknown> = { ...schema, properties: { ...properties, machineId: cachedMachineSelector } };
    // Strict union branches also need the selector among their accepted properties.
    for (const keyword of ["anyOf", "oneOf"] as const) {
        const branches = schema[keyword];
        if (Array.isArray(branches)) {
            selected[keyword] = branches.map((branch: unknown) =>
                branch && typeof branch === "object" && !Array.isArray(branch)
                    ? withRemoteMcpMachineSelector(branch as Readonly<Record<string, unknown>>) : branch);
        }
    }
    return Object.freeze(selected);
}

function withRemoteMcpProjectSelector(schema: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    cachedProjectSelector ??= Object.freeze(compactRemoteMcpInputSchema(
        zodSchemaToJsonSchemaObject(NamedWorkflowProjectSelectorSchema.shape.projectTarget, { target: "draft-7" }),
    ));
    const properties = schema.properties && typeof schema.properties === "object"
        ? schema.properties as Readonly<Record<string, unknown>> : {};
    return Object.freeze({ ...schema, properties: { ...properties, projectTarget: cachedProjectSelector } });
}

/** Splits a selector-accepting named tool's machineId from its Action input. */
function readNamedRemoteMcpMachineSelector(
    args: unknown,
): Readonly<{ machineId: string; input: Readonly<Record<string, unknown>> }> | undefined {
    if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
    const { machineId, ...input } = args as Readonly<Record<string, unknown>>;
    if (typeof machineId !== "string" || machineId.length === 0) return undefined;
    return { machineId, input };
}

function getRawMcpBindingIndex(): ReadonlyMap<string, ActionId> {
    if (cachedRawBindingIndex !== null) {
        return cachedRawBindingIndex;
    }
    cachedRawBindingIndex = new Map([
        ...listActionSpecMcpToolBindings(),
        [SESSION_REQUEST_SHOW_TOOL_NAME, SESSION_STATUS_GET_ACTION_ID_V1],
    ]);
    return cachedRawBindingIndex;
}

function resolveStandaloneRemoteMcpActionId(toolName: string): ActionId | undefined {
    const cached = cachedEligibleActionByToolName.get(toolName);
    if (cached !== undefined) {
        return cached ?? undefined;
    }
    const candidateActionId = getRawMcpBindingIndex().get(toolName);
    if (!candidateActionId) {
        return undefined;
    }
    const spec = getActionSpec(candidateActionId);
    const admitted = isStandaloneRemoteMcpSpecEligible(spec) ? candidateActionId : null;
    cachedEligibleActionByToolName.set(toolName, admitted);
    return admitted ?? undefined;
}

function buildInputJsonSchema(targetInputSchema: ReturnType<typeof readRemoteMcpToolInputSchema>): Readonly<Record<string, unknown>> {
    const cached = cachedInputJsonSchemaByTarget.get(targetInputSchema as object);
    if (cached !== undefined) {
        return cached;
    }
    let result: Readonly<Record<string, unknown>>;
    try {
        const projected = zodSchemaToJsonSchemaObject(targetInputSchema, {
            target: "draft-7",
            reused: "ref",
            unrepresentable: "any",
        });
        const normalized =
            projected.type === "object"
                ? projected
                : {
                    ...projected,
                    type: "object",
                    properties:
                        projected.properties && typeof projected.properties === "object"
                            ? projected.properties
                            : {},
                };
        result = Object.freeze(compactRemoteMcpInputSchema(normalized));
    } catch {
        result = FALLBACK_OBJECT_JSON_SCHEMA;
    }
    cachedInputJsonSchemaByTarget.set(targetInputSchema as object, result);
    return result;
}

function getStandaloneRemoteMcpCatalog(publicOnly: boolean): RemoteMcpToolsListCatalog {
    const cached = cachedCatalogs.get(publicOnly);
    if (cached) return cached;
    const tools: RemoteMcpToolDescriptor[] = [{
        name: ACTION_EXECUTE_TOOL_NAME,
        description: "Run an Action by its catalog id. Use machineId with action.spec.search or action.spec.get to discover the selected Machine's installed Actions, and with a qualified contributed Action id to run it. For workflow.run.start, pass the Machine and workspace as projectTarget. Put the Action arguments inside input.",
        projectInputSchema: buildActionExecuteInputJsonSchema,
        annotations: { title: "Execute Action", readOnlyHint: false, destructiveHint: true },
    }];
    for (const toolName of getRawMcpBindingIndex().keys()) {
        const actionId = resolveStandaloneRemoteMcpActionId(toolName);
        if (!actionId) continue;
        const spec = getActionSpec(actionId);
        if (publicOnly && spec.surfaces.api !== true) continue;
        tools.push({
            name: toolName,
            description: toolName === SESSION_REQUEST_SHOW_TOOL_NAME
                ? "Show the person what one Session is waiting for, as a card: a question, or a permission"
                : spec.description ?? spec.title ?? spec.id,
            ...(toolName === SESSION_REQUEST_SHOW_TOOL_NAME ? { _meta: {
                ui: { resourceUri: SESSION_REQUEST_CARD_URI },
                "openai/outputTemplate": SESSION_REQUEST_CARD_URI,
            } } : {}),
            projectInputSchema: () => {
                const schema = buildInputJsonSchema(toolName === SESSION_REQUEST_SHOW_TOOL_NAME
                    ? SessionRequestCardInputSchema : readRemoteMcpToolInputSchema(spec));
                if (spec.id === WORKFLOW_RUN_START_ACTION_ID_V1) return withRemoteMcpProjectSelector(schema);
                return acceptsRemoteMcpMachineSelector(spec) ? withRemoteMcpMachineSelector(schema) : schema;
            },
            annotations: {
                ...(toolName === SESSION_REQUEST_SHOW_TOOL_NAME ? { title: "Show Session request" }
                    : spec.title ? { title: spec.title } : {}),
                readOnlyHint: spec.sideEffectClass === "none" || spec.sideEffectClass === "read",
                destructiveHint: spec.safety === "danger",
            },
        });
    }
    const catalog = createRemoteMcpToolsListCatalog(tools);
    cachedCatalogs.set(publicOnly, catalog);
    return catalog;
}

async function listAccountRemoteMcpTools(
    accountId: string,
    publicOnly: boolean,
    params: Record<string, unknown>,
    grant?: ApiTokenGrantV1,
) {
    const settings = await readHeadlessActionToolSettings(accountId);
    const defaults = listDefaultDirectMcpToolActionIds("mcp");
    const unavailable = grant !== undefined && readApiTokenGrantAvailabilityV1(grant) !== undefined;
    const limited = grant !== undefined && hasApiTokenGrantLimitsV1(grant);
    return listRemoteMcpTools(getStandaloneRemoteMcpCatalog(publicOnly), params, (tool, searching) => {
        if (unavailable) return false;
        if (tool.name === ACTION_EXECUTE_TOOL_NAME) return true;
        const actionId = getRawMcpBindingIndex().get(tool.name);
        if (!actionId) return false;
        if (!searching && !defaults.includes(actionId)
            && settings?.actions[actionId]?.toolExposureModes?.mcp !== "direct") return false;
        const spec = getActionSpec(actionId);
        if (!(searching ? isActionDiscoverableOnToolSurface : isActionDirectToolExposedOn)(spec, "mcp", { settings })) {
            return false;
        }
        if (!limited) return true;
        return evaluateApiTokenActionDiscoveryV1({ grant, actionId, surface: "mcp" }).ok;
    });
}

async function resolveRemoteMcpActionTarget(
    actionId: ActionId,
    args: unknown,
    accountId: string,
): Promise<ExternalActionTargetV1 | undefined> {
    const direct = resolveExternalActionTargetFromInputV1(actionId, args, { surface: "mcp" });
    if (direct) {
        return direct;
    }
    if (!isManagedRetainedControlInvocation(actionId, args)) {
        return undefined;
    }
    const parsed = ManagedMachineActionInputSchemasV1[actionId].safeParse(args);
    if (!parsed.success) {
        return undefined;
    }
    const managedId = "managedMachineId" in parsed.data ? parsed.data.managedMachineId : parsed.data.managedId;
    const row = await db.managedMachine.findFirst({
        where: {
            id: managedId,
            homeId: parsed.data.homeId,
            custodianAccountId: accountId,
        },
        select: { controllerMachineId: true },
    });
    return row?.controllerMachineId ? { kind: "machine", machineId: row.controllerMachineId } : undefined;
}

function formatMcpToolSuccess(result: unknown) {
    const text = JSON.stringify(result ?? null);
    return {
        content: [{ type: "text" as const, text: typeof text === "string" ? text : "null" }],
    };
}

/** What an assistant tells a person who allowed encrypted content while none of their own Machines could open it. */
const OWN_MACHINE_REQUIRED = {
    message: "This content is end-to-end encrypted. Only one of your own Machines can open it, and it must be online. A Machine someone shared with you can’t.",
} as const;

/** Home can neither ask about a change on an encrypted Account nor read whether its person wants to be asked. */
const OWN_CONFIRMATION_REQUIRED = {
    message: "The person has to make this change in the Happier app, or pick this Action for this connection under Limited access in Settings, API tokens. Their account is end-to-end encrypted, so their Home can't ask them about it or read whether they want to be asked.",
} as const;

/** The credential still authenticates, so these stay tool errors: a 401 would make the assistant drop it. */
const GRANT_UNAVAILABLE_MESSAGES = {
    credential_grant_updating: "The rules for this connection were changed and haven't reached it yet. Call again in a moment. If this stays, the person needs to choose Retry for it in Settings, API tokens.",
    credential_grant_unavailable: "The saved profile this connection used is no longer available. The person needs to choose a profile for it in Settings, API tokens.",
} as const;

function formatMcpToolError(
    errorCode: string,
    extra?: Readonly<Record<string, unknown>>,
) {
    return {
        content: [
            {
                type: "text" as const,
                text: JSON.stringify({
                    errorCode,
                    error: errorCode,
                    ...(errorCode === "e2ee_machine_required"
                        ? { message: "This content is end-to-end encrypted and can’t be read by a remote assistant through Home. Open it in the signed-in Happier app." }
                        : {}),
                    ...(errorCode === "credential_scope_denied"
                        ? { message: "This connection is not allowed to use that Action. You can change its access in Settings, API tokens." }
                        : {}),
                    ...(extra ?? {}),
                }),
            },
        ],
        isError: true as const,
    };
}

function formatMcpOpenApproval(artifactId: string) {
    return formatMcpToolError("approval_required", {
        details: { approvalRequestId: artifactId, artifactId, status: "open" },
    });
}

function formatMcpActionFailure(
    { ok: _ok, errorCode, error, ...details }: ActionExecuteFailure,
    presentation?: Readonly<{ retryWith?: "machineId"; message?: string }>,
) {
    return formatMcpToolError(errorCode, { ...details, ...presentation, ...(error === errorCode ? {} : { message: error }) });
}

async function executeRemoteMcpToolCall(params: Readonly<{
    app: Fastify;
    request: FastifyRequest;
    actionId: ActionId;
    args: unknown;
    machineId?: string;
    projectTarget?: WorkflowProjectTargetV1;
    generic?: true;
    requestCard?: true;
    /** Already read by the first admission of this call. */
    accountState?: HeadlessActionAccountState;
    dispatch: ExternalActionDaemonDispatcher | undefined;
    signal: AbortSignal;
}>): Promise<ReturnType<typeof formatMcpToolSuccess> | ReturnType<typeof formatMcpToolError>> {
    const { app, request, actionId, args, machineId: requestedMachineId, generic, dispatch, signal } = params;

    const formatActionSuccess = (value: unknown) => formatMcpToolSuccess(projectActionAgentToolOutput(actionId, value));
    const principal = readExternalActionRequestPrincipal(request, actionId);
    if (principal === "present_user_required") {
        return formatMcpToolError("present_user_required",
            request.apiTokenPrincipal ? { message: API_TOKEN_PRESENT_USER_REFUSAL } : undefined);
    }
    if (!principal) {
        return formatMcpToolError("credential_scope_denied");
    }

    const spec = getActionSpec(actionId);
    const machineSelectable = acceptsRemoteMcpMachineSelector(spec);
    const namedSelector = generic || !machineSelectable ? undefined : readNamedRemoteMcpMachineSelector(args);
    let actionInput = namedSelector ? namedSelector.input : args;
    let projectTarget = params.projectTarget;
    if (actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && !generic) {
        const selected = NamedWorkflowProjectSelectorSchema.safeParse(args);
        if (!selected.success) return formatMcpActionFailure(actionInputValidationFailure(selected.error));
        const { projectTarget: selectedProject, ...input } = selected.data;
        projectTarget = selectedProject;
        actionInput = input;
    } else if (projectTarget && actionId !== WORKFLOW_RUN_START_ACTION_ID_V1) {
        return formatMcpToolError("invalid_parameters", { message: "projectTarget is available on workflow.run.start" });
    }
    let selectedRequestOccurrence = false;
    if (params.requestCard) {
        const cardInput = SessionRequestCardInputSchema.safeParse(actionInput);
        if (!cardInput.success) return formatMcpActionFailure(actionInputValidationFailure(cardInput.error));
        selectedRequestOccurrence = cardInput.data.pendingRequest?.requestCreatedAt !== undefined;
        actionInput = { ...cardInput.data, includePendingRequestPresentation: true };
    }
    const bound = await bindCallerInput(spec, actionInput, { surface: "mcp" });
    if (!bound.ok) return formatMcpActionFailure(bound);
    const parsedInput = spec.inputSchema.safeParse(bound.input);
    if (!parsedInput.success) {
        return formatMcpActionFailure(actionInputValidationFailure(parsedInput.error));
    }
    const chosenMachineId = projectTarget?.machineId ?? requestedMachineId ?? namedSelector?.machineId;
    const accountPlaced = chosenMachineId === undefined
        && resolveActionExecutionPlacementForInput(spec, parsedInput.data, undefined, "mcp") === "account";
    const accountRead = accountPlaced ? resolveHomeAccountRead(actionId) : undefined;
    const homeDomain = accountPlaced && !accountRead && spec.serverTransport !== undefined && isHomeDomainActionInputV1(actionId, parsedInput.data);
    const inputTarget: ExternalActionTargetV1 | undefined = chosenMachineId !== undefined
        ? { kind: "machine", machineId: chosenMachineId, ...(projectTarget ? { project: projectTarget } : {}) }
        : accountRead ? undefined : await resolveRemoteMcpActionTarget(actionId, parsedInput.data, principal.accountId);
    const workflowRunCancel = accountPlaced && !inputTarget && actionId === WORKFLOW_RUN_CANCEL_ACTION_ID_V1;
    const grant = request.apiTokenPrincipal?.grant;
    const consented = grant !== undefined && hasApiTokenEncryptedContentConsentV1(grant);
    const grantedMachineIds = grant?.targets?.machines;
    // Home can't serve an encrypted Account's content. With the person's consent, one of their own
    // online Machines answers; a token limited to exactly one Machine runs there. Never guess.
    const findOwnMachineId = () => findOwnOnlineExternalActionMachineId({ accountId: principal.accountId,
        ...(grantedMachineIds && !(grant && isApiTokenSessionListOpenOnAnyMachineV1(grant, actionId)) ? { withinMachineIds: grantedMachineIds } : {}) });
    // The Home doesn't list computers itself. One of those given to a limited connection answers for all of them.
    const listsGivenMachines = actionId === MACHINE_LIST_ACTION_ID_V1 && grantedMachineIds !== undefined;
    let ownMachineId: string | undefined;
    let accountState: HeadlessActionAccountState | null | undefined = params.accountState;
    if (accountPlaced && !homeDomain && !workflowRunCancel && !inputTarget && accountRead?.content !== "clear"
        && (consented || listsGivenMachines || (machineSelectable && grantedMachineIds?.length === 1))) {
        // A connection that was given no computer has none to answer for it.
        if (grant && grantedMachineIds?.length === 0) {
            const untargeted = evaluateApiTokenGrantV1({ grant, actionId, surface: "mcp" });
            if (!untargeted.ok && untargeted.reason === "target_required") {
                return formatMcpToolError("credential_scope_denied", { reason: untargeted.reason });
            }
        }
        accountState = await readHeadlessActionAccountState(principal.accountId);
        const mode = accountState ? resolveEffectiveAccountEncryptionModeFromAccountRow(accountState) : null;
        if (mode?.status === "ready" && mode.mode === "plain" && listsGivenMachines) {
            const selected = await findOwnMachineId();
            if (!selected) return formatMcpToolError("target_unavailable");
            ownMachineId = selected;
        } else if (mode?.status === "ready" && mode.mode === "e2ee" && (consented || grantedMachineIds?.length === 1)) {
            const selected = consented ? await findOwnMachineId() : grantedMachineIds?.[0];
            if (!selected) return formatMcpToolError("e2ee_machine_required", OWN_MACHINE_REQUIRED);
            ownMachineId = selected;
        }
    }
    const tryHome = accountPlaced && ownMachineId === undefined;
    const homeAccountRead = tryHome ? accountRead : undefined;
    const target = ownMachineId !== undefined ? { kind: "machine" as const, machineId: ownMachineId } : inputTarget;
    const followsOwnMachineReadSettings = tryHome && grant !== undefined && consented
        && !hasApiTokenGrantLimitsV1(grant) && target === undefined
        && (homeAccountRead?.checksSettingsOnOwnMachine === true
            || (homeDomain && spec.safety === "safe" && spec.sideEffectClass === "read"
                && isHomeClearInputActionSpecV1(spec, parsedInput.data)))
        && readApiTokenActionNamedTargetsV1(actionId, parsedInput.data).length === 0;
    const ownMachineRequired = consented ? OWN_MACHINE_REQUIRED : undefined;
    const canRetryHomeDomainOnMachine = () => generic === true && homeDomain && canMachineRunHomeActionV1(spec);
    const withCardUnreadable = async (result: ReturnType<typeof formatMcpToolError>, offline = false) =>
        params.requestCard ? { ...result, structuredContent: await unreadableSessionRequestCard(request, offline) } : result;
    const e2eeMachineRequired = () => withCardUnreadable(formatMcpToolError("e2ee_machine_required", {
        ...ownMachineRequired,
        ...(machineSelectable && target === undefined ? { retryWith: "machineId" } : {}),
    }));
    // Home owns approval for Account Actions it can execute. Machine receivers own the rest.
    const receiverOwned = !tryHome || (!homeAccountRead && !workflowRunCancel && spec.serverTransport === undefined);
    if (request.apiTokenPrincipal && !receiverOwned) {
        const grantCheck = evaluateApiTokenGrantV1({
            grant: request.apiTokenPrincipal.grant,
            actionId,
            surface: "mcp",
            ...(target ? { target } : {}),
        });
        if (!grantCheck.ok) {
            return formatMcpToolError("credential_scope_denied", {
                reason: grantCheck.reason,
            });
        }
    }

    // The person's own Machine can follow their saved Action choices or open encrypted content.
    let ownMachineSelection: ReturnType<typeof findOwnMachineId> | undefined;
    const runOnOwnMachine = async (state: HeadlessActionAccountState) => {
        const machineId = consented && (homeDomain || followsOwnMachineReadSettings)
            && canMachineRunHomeActionV1(spec) && target === undefined
            ? await (ownMachineSelection ??= findOwnMachineId()) : null;
        return machineId ? await executeRemoteMcpToolCall({ ...params, machineId, accountState: state }) : null;
    };
    const admission = await admitHeadlessAction({ actionId, actionInput: parsedInput.data, principal, surface: "mcp",
        ...(receiverOwned ? { approvalOwner: "receiver" } : {}),
        ...(accountState !== undefined ? { accountState } : {}),
    });
    if (!admission.ok) {
        if (admission.errorCode === "approval_required") {
            if (admission.encryptionMode !== "plain") {
                const asked = await runOnOwnMachine(admission.accountState);
                if (asked) return asked;
                return formatMcpToolError("e2ee_machine_required", {
                    ...OWN_CONFIRMATION_REQUIRED,
                    ...(target === undefined && (machineSelectable || canRetryHomeDomainOnMachine()) ? { retryWith: "machineId" } : {}),
                });
            }
            const nowMs = Date.now();
            const artifactId = randomUUID();
            const serverIdentityId = await getOrCreateServerIdentityId();
            const approvalRequest = ApprovalRequestV2Schema.parse({
                v: 2,
                status: "open",
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
                createdBy: { surface: "mcp" },
                requestedSurface: "mcp",
                actionId,
                actionArgs: parsedInput.data,
                summary: spec.title || actionId,
                ...(admission.approval.deciderRequirement ? { deciderRequirement: admission.approval.deciderRequirement } : {}),
                executionOriginV1: {
                    v: 1,
                    authority: principal.authority,
                    surface: "mcp",
                    caller: { kind: "host" },
                    serverId: serverIdentityId,
                    serverIdentityId,
                    accountId: principal.accountId,
                    ...(request.apiTokenPrincipal
                        ? {
                            principalId: request.apiTokenPrincipal.principalId,
                            credentialId: request.apiTokenPrincipal.credentialId,
                        }
                        : {}),
                    ...(target ? { target } : {}),
                    ...(target?.kind === "machine" ? { machineId: target.machineId } : {}),
                    ...(target?.kind === "session" ? { sessionId: target.sessionId } : {}),
                    actionId,
                    requestId: artifactId,
                },
            });
            const header = buildApprovalRequestArtifactHeaderV1(approvalRequest);
            const created = await createArtifact({
                actorUserId: principal.accountId,
                artifactId,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(approvalRequest) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!created.ok) {
                const { ok: _ok, error, ...details } = created;
                return formatMcpToolError(error, details);
            }
            return formatMcpOpenApproval(artifactId);
        }
        return formatMcpToolError(admission.errorCode,
            request.apiTokenPrincipal && admission.errorCode === "present_user_required"
                ? { message: API_TOKEN_PRESENT_USER_REFUSAL } : undefined);
    }

    if (followsOwnMachineReadSettings && admission.accountState.encryptedSettings === "stored") {
        const machineAnswer = await runOnOwnMachine(admission.accountState);
        if (machineAnswer) return machineAnswer;
    }

    // Native Home handlers own their credential and content admission.
    // Carry the exact admitted input into execution rather than raw args.
    const admittedInput = parsedInput.data;
    if (homeDomain) {
        const result = await executeAdmittedHomeDomainAction(
            app,
            request,
            actionId,
            admittedInput,
            { encryptionMode: admission.encryptionMode, namedToken: admission.namedToken, signal },
        );
        if (result) {
            if (result.ok) return formatActionSuccess(result.result);
            return result.errorCode === "e2ee_machine_required"
                ? await runOnOwnMachine(admission.accountState) ?? formatMcpToolError(result.errorCode, {
                    ...ownMachineRequired,
                    ...(canRetryHomeDomainOnMachine() ? { retryWith: "machineId" } : {}),
                })
                : formatMcpActionFailure(result);
        }
    }
    if (homeAccountRead) {
        const result = await executeHomeAccountRead(homeAccountRead, admittedInput, request, admission, signal, app);
        if (result.ok) return formatActionSuccess(result.result);
        // Keep the read owner's typed refusal and say how to run it on a Machine instead.
        return formatMcpActionFailure(result,
            result.errorCode === "e2ee_machine_required" && machineSelectable ? { retryWith: "machineId" } : undefined);
    }
    if (workflowRunCancel) {
        const result = await executeAdmittedWorkflowRunCancelAction(app, request, admittedInput);
        return result.ok ? formatActionSuccess(result.result) : formatMcpActionFailure(result);
    }
    // OAuth/API tokens use the same Home-readable request transport as HTTP
    // Actions. Private Account origination still requires a sealed envelope.
    if (!request.apiTokenPrincipal && !isExternalActionRequestVersionAllowedForAccountModeV1({
        accountEncryptionMode: admission.encryptionMode,
        envelopeVersion: 1,
    })) {
        return e2eeMachineRequired();
    }
    // On an encrypted Account only a Machine can run it. The caller chooses which, or first gives this connection
    // access to encrypted content: "target_required" would say neither.
    if ((machineSelectable || accountPlaced) && target === undefined && admission.encryptionMode !== "plain") {
        return e2eeMachineRequired();
    }
    if (!dispatch) {
        return admission.encryptionMode === "e2ee" ? e2eeMachineRequired() : formatMcpToolError("target_unavailable");
    }

    const envelope: ExternalActionRequestEnvelope = {
        v: 1,
        requestId: randomUUID(),
        ...(target ? { target } : {}),
        input: projectNativeJsonValueForTransport(admittedInput),
    };

    const result = await dispatch(
        {
            actionId,
            envelope,
            principal,
            homeMcp: true,
            homeMcpAuthenticationEvidence: request.apiTokenPrincipal?.authenticationEvidence,
        },
        { signal },
    );

    if (result.kind === "submitted_unknown") {
        return formatMcpToolError("action_outcome_unknown", {
            requestId: envelope.requestId,
            diagnostic: result.cause,
        });
    }
    if (result.kind === "placement_error") {
        if (result.code === "target_required" && accountPlaced && grant?.targets) {
            // Naming one of its own computers wouldn't help a limited connection with a list of the whole Account.
            const machineId = grant.targets.machines[0];
            const check = evaluateApiTokenGrantV1({ grant, actionId, surface: "mcp", ...(machineId ? { target: { kind: "machine", machineId } } : {}) });
            if (!check.ok) return formatMcpToolError("credential_scope_denied", { requestId: envelope.requestId, reason: check.reason });
        }
        let mappedCode: string = result.code;
        if (result.code === "target_unavailable") {
            if (admission.encryptionMode === "e2ee") mappedCode = "e2ee_machine_required";
            else if (result.machineAvailabilityDiagnostic?.reason === "machine_offline") {
                mappedCode = result.machineAvailabilityDiagnostic.reason;
            }
        }
        const refusal = formatMcpToolError(mappedCode, {
            requestId: envelope.requestId,
            ...(mappedCode === "e2ee_machine_required" ? ownMachineRequired : {}),
            ...(mappedCode === "machine_offline" ? { message: "Bring one of your allowed computers online and try again." } : {}),
            ...(mappedCode === "target_required" && machineSelectable ? { retryWith: "machineId" } : {}),
            ...(result.credentialScopeDiagnostic
                ? { credentialScopeDiagnostic: result.credentialScopeDiagnostic }
                : {}),
            ...(result.machineAvailabilityDiagnostic
                ? { details: result.machineAvailabilityDiagnostic }
                : {}),
            ...(result.failureCause ? { failureCause: result.failureCause } : {}),
        });
        return mappedCode === "machine_offline" || (mappedCode === "e2ee_machine_required" && !result.credentialScopeDiagnostic)
            ? withCardUnreadable(refusal, result.machineAvailabilityDiagnostic?.reason === "machine_offline")
            : refusal;
    }
    if (result.kind === "invalid_request") {
        return formatMcpToolError(result.errorCode, {
            requestId: envelope.requestId,
            ...(result.failureCause ? { failureCause: result.failureCause } : {}),
        });
    }

    const { body: parsed, execution } = readRemoteMcpExecution(result, request);
    if (execution) {
        if (execution.ok === true) {
            const outcome = execution.result;
            if (outcome && typeof outcome === "object"
                && "kind" in outcome && outcome.kind === "approval_request_created") {
                const approval = ActionApprovalRequestCreatedResultSchema.safeParse(outcome);
                if (approval.success) return formatMcpOpenApproval(approval.data.artifactId);
            }
            if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && outcome && typeof outcome === 'object'
                && 'status' in outcome && outcome.status === 'rejected'
                && 'code' in outcome && outcome.code === 'session_access_forbidden') {
                return formatMcpToolError(outcome.code, { ...outcome, message: SESSION_INPUT_STEER_ACCESS_REQUIRED_MESSAGE });
            }
            if (params.requestCard) {
                const { textResult, structuredContent } = await presentSessionRequestCard(request, outcome,
                    selectedRequestOccurrence,
                    isStandaloneRemoteMcpSpecEligible(getActionSpec(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1)));
                return { ...formatMcpToolSuccess(textResult), ...(structuredContent ? { structuredContent } : {}) };
            }
            return formatActionSuccess(outcome);
        }
        const refusal = formatMcpActionFailure(execution,
            execution.errorCode === "e2ee_machine_required" ? ownMachineRequired : undefined);
        return execution.errorCode === "e2ee_machine_required" ? withCardUnreadable(refusal) : refusal;
    }

    return formatActionSuccess(parsed);
}

/**
 * Remote Happier MCP endpoint on the Home server (SEP-2127 Server Card +
 * stateless Streamable HTTP `/mcp` supporting dual `2025-11-25` / `2026-07-28`).
 *
 * Delegates authentication to `app.authenticate` (Account API tokens & Account
 * credentials with immediate next-request revocation), tool projection to
 * the signed-root Action catalog, and execution to Home-domain routes
 * and `ExternalActionDaemonDispatcher` with zero E2EE decryption on Home.
 */
export function registerRemoteMcpRoutes(
    app: Fastify,
    dependencies: RegisterRemoteMcpRoutesDependencies = {},
): void {
    const dispatch = dependencies.dispatch ?? app.forwardExternalActionToMachine;

    // Bind the SDK's per-request instance to the authenticated Fastify
    // request. The key is the in-process HTTP exchange, never a client ID.
    const requestContext = new WeakMap<Request, FastifyRequest>();
    let skills: Promise<SkillCatalog> | undefined;
    const events = createRemoteMcpEvents({ dispatch, ...dependencies.events });
    app.retireRemoteMcpSessionStreamAccess = events.retireSessionStreamAccess;
    const mcp = createMcpHandler(async ({ requestInfo }) => {
        const request = requestInfo && requestContext.get(requestInfo);
        const mcpServer = new McpServer(REMOTE_MCP_SERVER_INFO, { capabilities: REMOTE_MCP_CAPABILITIES });
        skills ??= SkillCatalog.load(memorySkillFiles({
            [`${REMOTE_MCP_SESSIONS_SKILL_NAME}/SKILL.md`]: REMOTE_MCP_SESSIONS_SKILL_MARKDOWN,
        }), { strict: true });
        (await skills).attach(mcpServer);
        events.attach(mcpServer, request);
        registerSessionRequestCardResource(mcpServer);
        const { server } = mcpServer;
        server.setRequestHandler("tools/list", { params: ToolsListParamsSchema }, async (params) => {
            if (!request) {
                throw new ProtocolError(ProtocolErrorCode.InternalError, "Missing authenticated MCP request");
            }
            const principal = request.apiTokenPrincipal;
            const listed = await listAccountRemoteMcpTools(request.userId, principal !== undefined, params, principal?.grant);
            if (!listed.ok) {
                throw new ProtocolError(ProtocolErrorCode.InvalidParams, listed.message);
            }
            return listed.result;
        });
        server.setRequestHandler("tools/call", async ({ params }, { mcpReq }) => {
            if (!request) {
                throw new ProtocolError(ProtocolErrorCode.InternalError, "Missing authenticated MCP request");
            }
            const availability = request.apiTokenPrincipal && readApiTokenGrantAvailabilityV1(request.apiTokenPrincipal.grant);
            if (availability) return formatMcpToolError(availability, { message: GRANT_UNAVAILABLE_MESSAGES[availability] });
            if (params.name === ACTION_EXECUTE_TOOL_NAME) {
                const parsed = RemoteActionExecuteInputSchema.safeParse(params.arguments);
                if (!parsed.success) return formatMcpActionFailure(actionInputValidationFailure(parsed.error));
                const { actionId, input, machineId, projectTarget } = parsed.data;
                const contribution = parseQualifiedPluginActionId(actionId);
                const spec = findActionSpec(contribution ? ACTION_INVOKE_ACTION_ID_V1 : actionId);
                if (!spec || !isStandaloneRemoteMcpSpecEligible(spec)) return formatMcpToolError("action_disabled");
                return executeRemoteMcpToolCall({
                    app, request, actionId: spec.id,
                    args: contribution ? { action: contribution, input } : input === undefined ? {} : input,
                    machineId, projectTarget, generic: true, dispatch, signal: mcpReq.signal,
                });
            }
            const actionId = resolveStandaloneRemoteMcpActionId(params.name);
            if (!actionId) {
                throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool "${params.name}" not found`);
            }
            return executeRemoteMcpToolCall({
                app,
                request,
                actionId,
                args: params.arguments ?? {},
                ...(params.name === SESSION_REQUEST_SHOW_TOOL_NAME ? { requestCard: true } : {}),
                dispatch,
                signal: mcpReq.signal,
            });
        });
        return mcpServer;
    }, { maxRequestBodySize: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    // Consent has the Account's settings. The person chooses the token's grant on that page.
    const prepareToolList = (accountId: string) => {
        void listAccountRemoteMcpTools(accountId, true, {}).catch((err: unknown) => {
            app.log.warn({ err }, "Remote MCP tool list could not be prepared");
        });
    };
    app.addHook("preClose", () => {
        events.close();
        return mcp.close();
    });

    const handleMcpRequest = async (request: FastifyRequest, reply: FastifyReply) => {
        const exchange = await toWebRequest(request.raw, request.body, {
            signal: createRequestAbortSignal(reply),
            maxRequestBodySize: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
        });
        requestContext.set(exchange, request);
        const response = await mcp.fetch(exchange, { parsedBody: request.body });
        reply.code(response.status).headers(Object.fromEntries(response.headers));
        // Forward SDK bodies through Fastify so the existing HTTP compression
        // and response hooks still apply.
        if (response.status === 405) reply.header("allow", "POST");
        const noTransform = response.headers.get("cache-control")?.includes("no-transform");
        reply.header("cache-control", noTransform ? "no-store, no-transform" : "no-store");
        // The global stream type is the browser's; at run time it is Node's own class.
        return reply.send(response.body ? Readable.fromWeb(response.body as NodeReadableStream) : undefined);
    };

    registerRemoteMcpOAuthRoutes(app, { onConsentOpened: prepareToolList, ...dependencies.oauth });

    app.get(REMOTE_MCP_SERVER_CARD_PATH, async (request, reply) => {
        const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(
            request,
            dependencies.oauth?.resolvePublicBaseUrl,
        );
        return reply
            .code(200)
            .header("cache-control", "no-cache")
            .type("application/mcp-server-card+json")
            .send({
                $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
                ...REMOTE_MCP_SERVER_INFO,
                description: "Use Happier Home account and session tools from an MCP client.",
                remotes: [{
                    type: "streamable-http",
                    url: `${publicBaseUrl}${REMOTE_MCP_HTTP_PATH}`,
                    supportedProtocolVersions: SUPPORTED_MCP_PROTOCOL_VERSIONS,
                }],
            });
    });

    // Register the stateless session methods so the UI fallback cannot
    // intercept them. The SDK supplies their transport response.
    app.get(REMOTE_MCP_HTTP_PATH, handleMcpRequest);
    app.delete(REMOTE_MCP_HTTP_PATH, handleMcpRequest);

    app.post(
        REMOTE_MCP_HTTP_PATH,
        {
            bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
            config: {
                allowApiToken: true,
                allowScopedApiToken: true,
                allowOAuthMcpToken: true,
                connectionAuthFailureError: "invalid_token",
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "actions"),
            },
            preHandler: app.authenticate,
            onSend: async (request, reply, payload) => {
                if (reply.statusCode === 401 && !reply.getHeader("www-authenticate")) {
                    const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(
                        request,
                        dependencies.oauth?.resolvePublicBaseUrl,
                    );
                    reply.header(
                        "www-authenticate",
                        formatRemoteMcpWwwAuthenticateHeader(publicBaseUrl),
                    );
                }
                return payload;
            },
        },
        async (request, reply) => {
            const oauthBinding = request.apiTokenPrincipal?.grant.oauth;
            if (oauthBinding !== undefined) {
                const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(
                    request,
                    dependencies.oauth?.resolvePublicBaseUrl,
                );
                const hasRequiredScope = hasHomeMcpOAuthScope(oauthBinding.scope);
                if (!isMcpOAuthResourceAllowedForHome(oauthBinding.resource, publicBaseUrl) || !hasRequiredScope) {
                    return reply
                        .code(403)
                        .header("cache-control", "no-store")
                        .header("www-authenticate", formatRemoteMcpWwwAuthenticateHeader(publicBaseUrl))
                        .send({ error: "credential_scope_denied" });
                }
            }
            return handleMcpRequest(request, reply);
        },
    );
}
