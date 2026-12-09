import { randomUUID } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";
import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";

import { buildApprovalRequestArtifactHeaderV1 } from "@happier-dev/protocol/approvals/approvalArtifactHeaderV1";
import { ApprovalRequestV2Schema } from "@happier-dev/protocol/approvals/approvalRequestV1";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";
import {
    getActionSpec,
    listActionSpecMcpToolBindings,
    resolveActionExecutionPlacementForInput,
} from "@happier-dev/protocol/actions/actionSpecs";
import { isSignedRootActionSpec } from "@happier-dev/protocol/actions/actionSpecNormalization";
import { isActionExecutableFromStandaloneMcp } from "@happier-dev/protocol/actions/actionToolExposure";
import { zodSchemaToJsonSchemaObject } from "@happier-dev/protocol/actions/actionInputJsonSchema";
import {
    bindHomeDomainActionHttpRequestV1,
    isHomeDomainActionIdV1,
    readHomeDomainActionErrorV1,
} from "@happier-dev/protocol/actions/homeDomainActionFamily";
import {
    isExternalActionRequestVersionAllowedForAccountModeV1,
    type ExternalActionRequestEnvelope,
    type ExternalActionTargetV1,
} from "@happier-dev/protocol/actions/externalActionApi";
import { resolveExternalActionTargetFromInputV1 } from "@happier-dev/protocol/actions/externalActionTargetSelectors";
import {
    isManagedRetainedControlInvocation,
    ManagedMachineActionInputSchemasV1,
} from "@happier-dev/protocol/machines/managed/actionsV1";
import { evaluateApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import {
    buildMcpServerDiscoverResultV1,
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
    SUPPORTED_MCP_PROTOCOL_VERSIONS,
    readMcpRequestProtocolVersionV1,
    wrapMcp2026ResultV1,
    type McpProtocolVersion,
} from "@happier-dev/protocol/mcp/protocol2026V1";
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from "@happier-dev/protocol/server/http/requestBodyBoundsV1";

import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { runWithAdmittedInternalMcpDispatch } from "@/app/api/utils/enableAuthentication";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";

import { admitHeadlessAction } from "../actions/headlessActionAdmission";
import { resolveHomeAccountRead } from "../actions/executeHomeAccountRead";
import { readExternalActionRequestPrincipal } from "../actions/requestPrincipal";
import {
    formatRemoteMcpWwwAuthenticateHeader,
    isMcpOAuthResourceAllowedForHome,
    MCP_OAUTH_DEFAULT_SCOPE,
    OAUTH_PROTECTED_RESOURCE_PATH,
    registerRemoteMcpOAuthRoutes,
    resolveRemoteMcpPublicBaseUrl,
    type RegisterRemoteMcpOAuthRoutesDependencies,
} from "./registerRemoteMcpOAuthRoutes";
import {
    compactRemoteMcpInputSchema,
    createRemoteMcpToolsListCatalog,
    sendRemoteMcpToolsListResponse,
    type RemoteMcpToolsListCatalog,
    type RemoteMcpWireTool,
} from "./remoteMcpToolsListWire";

export const REMOTE_MCP_HTTP_PATH = "/mcp" as const;
export const REMOTE_MCP_SERVER_CARD_PATH = "/.well-known/mcp/server-card.json" as const;

const REMOTE_MCP_SERVER_INFO = Object.freeze({
    name: "happier-home-mcp",
    title: "Happier Home MCP",
    version: "0.3.0",
});

const REMOTE_MCP_CAPABILITIES = Object.freeze({
    tools: Object.freeze({
        listChanged: false,
    }),
});

export type RegisterRemoteMcpRoutesDependencies = Readonly<{
    dispatch?: ExternalActionDaemonDispatcher;
    oauth?: RegisterRemoteMcpOAuthRoutesDependencies;
    serverCardAuthentication?: Readonly<{
        required: boolean;
        schemes: readonly string[];
        oauthProtectedResource?: string;
    }>;
}>;

const FALLBACK_OBJECT_JSON_SCHEMA = Object.freeze({
    type: "object",
    properties: {},
});

const JsonRpcRequestSchema = z.object({
    jsonrpc: z.literal("2.0"),
    id: z.optional(z.union([z.string(), z.number(), z.null()])),
    method: z.string().check(z.minLength(1)),
    params: z.optional(z.unknown()),
});

const ToolsCallParamsSchema = z.object({
    name: z.string().check(z.minLength(1)),
    arguments: z.optional(z.record(z.string(), z.unknown())),
});

let cachedRawBindingIndex: ReadonlyMap<string, ActionId> | null = null;
const cachedEligibleActionByToolName = new Map<string, ActionId | null>();
const cachedInputJsonSchemaByTarget = new WeakMap<object, Readonly<Record<string, unknown>>>();
let cachedCatalog: RemoteMcpToolsListCatalog | null = null;
let pendingCatalogPromise: Promise<RemoteMcpToolsListCatalog> | null = null;

// Yield between bounded schema-projection chunks during one-time cold materialization
// (outside any DB transaction or lock) so cold POST /mcp tools/list does not block the
// event loop for multiple seconds across 1,200+ Action specs.
const REMOTE_MCP_CATALOG_YIELD_BATCH_SIZE = 32;

function yieldEventLoopTurn(): Promise<void> {
    return new Promise((resolve) => {
        setImmediate(resolve);
    });
}

function isStandaloneRemoteMcpSpecEligible(spec: ReturnType<typeof getActionSpec>): boolean {
    return (
        isSignedRootActionSpec(spec)
        && spec.surfaces.api === true
        && spec.surfaces.mcp === true
        && isActionExecutableFromStandaloneMcp(spec)
    );
}

function getRawMcpBindingIndex(): ReadonlyMap<string, ActionId> {
    if (cachedRawBindingIndex !== null) {
        return cachedRawBindingIndex;
    }
    const byToolName = new Map<string, ActionId>();
    for (const [toolName, actionId] of listActionSpecMcpToolBindings()) {
        if (!byToolName.has(toolName)) {
            byToolName.set(toolName, actionId);
        }
    }
    cachedRawBindingIndex = byToolName;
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

function buildInputJsonSchema(spec: ReturnType<typeof getActionSpec>): Readonly<Record<string, unknown>> {
    const mcpBinding = spec.surfaceBindings?.mcp;
    const targetInputSchema =
        mcpBinding && "inputSchema" in mcpBinding && mcpBinding.inputSchema
            ? mcpBinding.inputSchema
            : spec.inputSchema;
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

function getStandaloneRemoteMcpCatalog(): RemoteMcpToolsListCatalog | Promise<RemoteMcpToolsListCatalog> {
    if (cachedCatalog !== null) {
        return cachedCatalog;
    }
    if (pendingCatalogPromise !== null) {
        return pendingCatalogPromise;
    }
    const build = (async (): Promise<RemoteMcpToolsListCatalog> => {
        const rawBindings = getRawMcpBindingIndex();
        const wireTools: RemoteMcpWireTool[] = [];
        let processed = 0;
        for (const [toolName, actionId] of rawBindings) {
            const spec = getActionSpec(actionId);
            if (!isStandaloneRemoteMcpSpecEligible(spec)) {
                cachedEligibleActionByToolName.set(toolName, null);
            } else {
                cachedEligibleActionByToolName.set(toolName, actionId);
                const readOnlyHint = spec.sideEffectClass === "none" || spec.sideEffectClass === "read";
                const destructiveHint = spec.safety === "danger";
                wireTools.push({
                    name: toolName,
                    description: spec.description ?? spec.title ?? spec.id,
                    inputSchema: buildInputJsonSchema(spec),
                    annotations: {
                        ...(spec.title ? { title: spec.title } : {}),
                        readOnlyHint,
                        destructiveHint,
                    },
                });
            }
            processed += 1;
            if (processed % REMOTE_MCP_CATALOG_YIELD_BATCH_SIZE === 0) {
                await yieldEventLoopTurn();
            }
        }
        const catalog = createRemoteMcpToolsListCatalog(wireTools);
        cachedCatalog = catalog;
        return catalog;
    })();
    pendingCatalogPromise = build;
    void build.finally(() => {
        if (pendingCatalogPromise === build) {
            pendingCatalogPromise = null;
        }
    });
    return build;
}

function readNegotiatedProtocolVersion(
    request: FastifyRequest,
    requestParams?: unknown,
    initializeRequested?: unknown,
): McpProtocolVersion {
    const rawHeader = request.headers["mcp-protocol-version"];
    const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    return readMcpRequestProtocolVersionV1({
        headerVersion: headerValue,
        requestParams,
        initializeProtocolVersion: initializeRequested,
    });
}

async function resolveRemoteMcpActionTarget(
    actionId: ActionId,
    args: Readonly<Record<string, unknown>>,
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
                    ...(extra ?? {}),
                }),
            },
        ],
        isError: true as const,
    };
}

function createRequestAbortSignal(
    request: FastifyRequest,
    reply: FastifyReply,
): Readonly<{ signal: AbortSignal; dispose: () => void }> {
    const controller = new AbortController();
    const abort = (): void => {
        if (!controller.signal.aborted) {
            controller.abort(new Error("Remote MCP request ended"));
        }
    };
    const abortIfUnfinished = (): void => {
        if (!reply.raw.writableEnded) abort();
    };
    request.raw.once("aborted", abort);
    reply.raw.once("close", abortIfUnfinished);
    if (request.raw.aborted) abort();
    return {
        signal: controller.signal,
        dispose: () => {
            request.raw.removeListener("aborted", abort);
            reply.raw.removeListener("close", abortIfUnfinished);
        },
    };
}

function tryParseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

async function tryExecuteHomeDomainAction(
    app: Fastify,
    request: FastifyRequest,
    actionId: ActionId,
    args: Readonly<Record<string, unknown>>,
): Promise<ReturnType<typeof formatMcpToolSuccess> | ReturnType<typeof formatMcpToolError> | null> {
    if (!isHomeDomainActionIdV1(actionId)) {
        return null;
    }
    const spec = getActionSpec(actionId);
    if (!spec.serverTransport) {
        return null;
    }
    let bound: ReturnType<typeof bindHomeDomainActionHttpRequestV1>;
    try {
        bound = bindHomeDomainActionHttpRequestV1(actionId, args);
    } catch (error) {
        return formatMcpToolError("invalid_parameters", {
            message: error instanceof Error ? error.message : "Invalid action input",
        });
    }
    const injected = await runWithAdmittedInternalMcpDispatch(
        {
            sourceRequest: request,
            targetMethod: bound.method,
            targetUrl: bound.path,
        },
        (internalHeaders) => app.inject({
            method: bound.method as "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
            url: bound.path,
            headers: {
                ...internalHeaders,
                ...(bound.body !== undefined ? { "content-type": "application/json" } : {}),
            },
            ...(bound.body !== undefined ? { payload: bound.body } : {}),
        }),
    );
    const parsedBody = injected.body.length > 0 ? tryParseJson(injected.body) : null;
    if (injected.statusCode >= 200 && injected.statusCode < 300) {
        return formatMcpToolSuccess(parsedBody);
    }
    if (
        injected.statusCode === 404
        && parsedBody !== null
        && typeof parsedBody === "object"
        && "message" in parsedBody
        && typeof (parsedBody as { message?: unknown }).message === "string"
        && (parsedBody as { message: string }).message.startsWith("Route ")
    ) {
        // Route not mounted on this Fastify instance; let daemon dispatcher handle if available.
        return null;
    }
    const domainError = readHomeDomainActionErrorV1(parsedBody);
    if (domainError) {
        return formatMcpToolError(domainError.code, {
            details: domainError.details,
        });
    }
    if (
        parsedBody !== null
        && typeof parsedBody === "object"
        && "error" in parsedBody
        && typeof (parsedBody as { error?: unknown }).error === "string"
    ) {
        return formatMcpToolError((parsedBody as { error: string }).error, {
            httpStatus: injected.statusCode,
        });
    }
    return formatMcpToolError("action_failed", { httpStatus: injected.statusCode });
}

async function executeRemoteMcpToolCall(params: Readonly<{
    app: Fastify;
    request: FastifyRequest;
    actionId: ActionId;
    args: Readonly<Record<string, unknown>>;
    dispatch: ExternalActionDaemonDispatcher | undefined;
    signal: AbortSignal;
}>) {
    const { app, request, actionId, args, dispatch, signal } = params;

    const principal = readExternalActionRequestPrincipal(request, actionId);
    if (principal === "present_user_required") {
        return formatMcpToolError("present_user_required");
    }
    if (!principal) {
        return formatMcpToolError("credential_scope_denied");
    }

    const spec = getActionSpec(actionId);
    const parsedInput = spec.inputSchema.safeParse(args);
    if (!parsedInput.success) {
        return formatMcpToolError("invalid_parameters", { details: parsedInput.error.issues });
    }
    const placement = resolveActionExecutionPlacementForInput(spec, parsedInput.data, undefined, "mcp");
    const homeAccountRead = placement === "account" ? resolveHomeAccountRead(actionId) : undefined;
    // Account inventory has no Machine or Session selector that can witness a PAT target grant.
    const target = homeAccountRead ? undefined : await resolveRemoteMcpActionTarget(actionId, args, principal.accountId);
    if (request.apiTokenPrincipal) {
        const grantCheck = evaluateApiTokenGrantV1({
            grant: request.apiTokenPrincipal.grant,
            actionId,
            ...(target ? { target } : {}),
        });
        if (!grantCheck.ok) {
            return formatMcpToolError("credential_scope_denied", {
                reason: grantCheck.reason,
            });
        }
    }

    const admission = await admitHeadlessAction({ actionId, actionInput: parsedInput.data, principal, surface: "mcp" });
    if (!admission.ok) {
        if (admission.errorCode === "approval_required") {
            if (admission.encryptionMode !== "plain") {
                return formatMcpToolError("e2ee_machine_required", {
                    message:
                        "This action requires approval and end-to-end encrypted Machine execution and cannot be decrypted on the Home server.",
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
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent(approvalRequest)),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!created.ok) {
                return formatMcpToolError("approval_required", {
                    error: created.error,
                });
            }
            return formatMcpToolError("approval_required", {
                details: {
                    approvalRequestId: artifactId,
                    artifactId,
                    status: "open",
                },
            });
        }
        return formatMcpToolError(admission.errorCode);
    }

    // Native Home handlers own their credential and content admission.
    // Carry the exact admitted input into execution rather than raw args.
    const admittedInput = parsedInput.data;
    if (placement === "account" && !homeAccountRead) {
        const homeDomainResult = await tryExecuteHomeDomainAction(
            app,
            request,
            actionId,
            (admittedInput && typeof admittedInput === "object" && !Array.isArray(admittedInput)
                ? admittedInput
                : args) as Readonly<Record<string, unknown>>,
        );
        if (homeDomainResult !== null) return homeDomainResult;
    }
    if (
        homeAccountRead?.content !== "catalog"
        && !isExternalActionRequestVersionAllowedForAccountModeV1({
            accountEncryptionMode: admission.encryptionMode,
            envelopeVersion: 1,
        })
    ) {
        return formatMcpToolError("e2ee_machine_required", {
            message:
                "This action requires end-to-end encrypted Machine execution and cannot be decrypted on the Home server.",
        });
    }

    if (homeAccountRead) {
        const result = await homeAccountRead.execute(parsedInput.data, request, { ...admission.context, signal }, app);
        return result.ok ? formatMcpToolSuccess(result.result) : formatMcpToolError(result.errorCode, {
            ...(result.details === undefined ? {} : { details: result.details }),
        });
    }
    if (!dispatch) {
        return formatMcpToolError("target_unavailable");
    }

    const envelope: ExternalActionRequestEnvelope = {
        v: 1,
        requestId: randomUUID(),
        ...(target ? { target } : {}),
        input: admittedInput,
    };

    const result = await dispatch(
        {
            actionId,
            envelope,
            principal,
        },
        { signal },
    );

    if (result.kind === "submitted_unknown") {
        return formatMcpToolError("action_outcome_unknown", {
            diagnostic: result.cause,
        });
    }
    if (result.kind === "placement_error") {
        const mappedCode =
            result.code === "encrypted_action_unsupported"
                ? "e2ee_machine_required"
                : result.code;
        return formatMcpToolError(mappedCode, {
            ...(result.credentialScopeDiagnostic
                ? { credentialScopeDiagnostic: result.credentialScopeDiagnostic }
                : {}),
            ...(result.machineAvailabilityDiagnostic
                ? { details: result.machineAvailabilityDiagnostic }
                : {}),
            ...(result.failureCause ? { failureCause: result.failureCause } : {}),
        });
    }
    if (result.kind === "invalid_request") {
        return formatMcpToolError(result.errorCode, {
            ...(result.failureCause ? { failureCause: result.failureCause } : {}),
        });
    }

    const parsed = "response" in result.prepared
        ? result.prepared.response
        : tryParseJson(result.prepared.body);
    if (
        parsed !== null
        && typeof parsed === "object"
        && "execution" in parsed
        && (parsed as { execution?: unknown }).execution !== null
        && typeof (parsed as { execution?: unknown }).execution === "object"
    ) {
        const execution = (parsed as {
            execution: {
                ok?: boolean;
                result?: unknown;
                errorCode?: string;
                error?: string;
                details?: unknown;
                failureCause?: unknown;
            };
        }).execution;
        if (execution.ok === true) {
            return formatMcpToolSuccess(execution.result ?? null);
        }
        const errorCode =
            typeof execution.errorCode === "string" && execution.errorCode.length > 0
                ? execution.errorCode
                : typeof execution.error === "string" && execution.error.length > 0
                    ? execution.error
                    : "action_failed";
        return formatMcpToolError(errorCode, {
            ...(execution.details !== undefined ? { details: execution.details } : {}),
            ...(execution.failureCause !== undefined
                ? { failureCause: execution.failureCause }
                : {}),
        });
    }

    return formatMcpToolSuccess(parsed);
}

function sendJsonRpcResult(
    reply: FastifyReply,
    protocolVersion: McpProtocolVersion,
    id: string | number | null,
    result: unknown,
): FastifyReply {
    return reply
        .code(200)
        .header("cache-control", "no-store")
        .header("mcp-protocol-version", protocolVersion)
        .header("content-type", "application/json; charset=utf-8")
        .send({
            jsonrpc: "2.0",
            id,
            result,
        });
}

function sendJsonRpcError(
    reply: FastifyReply,
    protocolVersion: McpProtocolVersion,
    id: string | number | null,
    code: number,
    message: string,
    httpStatus = 200,
): FastifyReply {
    return reply
        .code(httpStatus)
        .header("cache-control", "no-store")
        .header("mcp-protocol-version", protocolVersion)
        .header("content-type", "application/json; charset=utf-8")
        .send({
            jsonrpc: "2.0",
            id,
            error: {
                code,
                message,
            },
        });
}

/**
 * Remote Happier MCP endpoint on the Home server (SEP-2127 Server Card +
 * stateless Streamable HTTP `/mcp` supporting dual `2025-11-25` / `2026-07-28`).
 *
 * Delegates authentication to `app.authenticate` (Account API tokens & Account
 * credentials with immediate next-request revocation), tool projection to
 * `isActionExecutableFromStandaloneMcp`, and execution to Home-domain routes
 * and `ExternalActionDaemonDispatcher` with zero E2EE decryption on Home.
 */
export function registerRemoteMcpRoutes(
    app: Fastify,
    dependencies: RegisterRemoteMcpRoutesDependencies = {},
): void {
    const dispatch = dependencies.dispatch ?? app.forwardExternalActionToMachine;

    registerRemoteMcpOAuthRoutes(app, dependencies.oauth);

    app.get(REMOTE_MCP_SERVER_CARD_PATH, async (request, reply) => {
        const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(
            request,
            dependencies.oauth?.resolvePublicBaseUrl,
        );
        const serverCardAuthentication = dependencies.serverCardAuthentication ?? {
            required: true,
            schemes: ["oauth2", "bearer"],
            oauthProtectedResource: `${publicBaseUrl}${OAUTH_PROTECTED_RESOURCE_PATH}`,
        };
        return reply
            .code(200)
            .header("cache-control", "no-cache")
            .header("content-type", "application/json; charset=utf-8")
            .send({
                version: "1.0",
                protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
                supportedProtocolVersions: [...SUPPORTED_MCP_PROTOCOL_VERSIONS],
                serverInfo: REMOTE_MCP_SERVER_INFO,
                transport: {
                    type: "streamable-http",
                    endpoint: REMOTE_MCP_HTTP_PATH,
                    stateless: true,
                },
                capabilities: REMOTE_MCP_CAPABILITIES,
                authentication: serverCardAuthentication,
            });
    });

    // Stateless Streamable HTTP server accepts POST only; register GET/DELETE
    // explicitly so UI root-mount fallbacks never serve index.html on `/mcp`.
    app.get(REMOTE_MCP_HTTP_PATH, async (_request, reply) => {
        return reply
            .code(405)
            .header("allow", "POST")
            .header("cache-control", "no-store")
            .send({ error: "method_not_allowed" });
    });

    app.delete(REMOTE_MCP_HTTP_PATH, async (_request, reply) => {
        return reply
            .code(405)
            .header("allow", "POST")
            .header("cache-control", "no-store")
            .send({ error: "method_not_allowed" });
    });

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
                const hasRequiredScope = oauthBinding.scope.split(/\s+/u).includes(MCP_OAUTH_DEFAULT_SCOPE);
                if (!isMcpOAuthResourceAllowedForHome(oauthBinding.resource, publicBaseUrl) || !hasRequiredScope) {
                    return reply
                        .code(403)
                        .header("cache-control", "no-store")
                        .header("www-authenticate", formatRemoteMcpWwwAuthenticateHeader(publicBaseUrl))
                        .send({ error: "credential_scope_denied" });
                }
            }
            const parsed = JsonRpcRequestSchema.safeParse(request.body);
            const fallbackVersion = readNegotiatedProtocolVersion(
                request,
                parsed.success ? parsed.data.params : undefined,
            );
            if (!parsed.success) {
                return sendJsonRpcError(
                    reply,
                    fallbackVersion,
                    null,
                    -32600,
                    "Invalid Request",
                    400,
                );
            }

            const message = parsed.data;
            const isNotification = message.id === undefined;
            const requestId = message.id ?? null;

            if (isNotification) {
                return reply
                    .code(202)
                    .header("cache-control", "no-store")
                    .header("mcp-protocol-version", fallbackVersion)
                    .send();
            }

            if (message.method === "initialize") {
                const requestedVersion =
                    message.params !== null
                    && typeof message.params === "object"
                    && "protocolVersion" in message.params
                        ? (message.params as { protocolVersion?: unknown }).protocolVersion
                        : undefined;
                const protocolVersion = readNegotiatedProtocolVersion(request, message.params, requestedVersion);
                return sendJsonRpcResult(reply, protocolVersion, requestId, {
                    protocolVersion,
                    capabilities: REMOTE_MCP_CAPABILITIES,
                    serverInfo: REMOTE_MCP_SERVER_INFO,
                });
            }

            if (message.method === "server/discover") {
                return sendJsonRpcResult(
                    reply,
                    MCP_PROTOCOL_VERSION_2026_07_28,
                    requestId,
                    buildMcpServerDiscoverResultV1({
                        capabilities: REMOTE_MCP_CAPABILITIES,
                        serverInfo: REMOTE_MCP_SERVER_INFO,
                    }),
                );
            }

            if (message.method === "ping") {
                return sendJsonRpcResult(
                    reply,
                    fallbackVersion,
                    requestId,
                    wrapMcp2026ResultV1(fallbackVersion, {}),
                );
            }

            if (message.method === "tools/list") {
                const catalog = await getStandaloneRemoteMcpCatalog();
                const is2026 = fallbackVersion === MCP_PROTOCOL_VERSION_2026_07_28;
                const prefixBuf = Buffer.from(
                    is2026
                        ? `{"jsonrpc":"2.0","id":${JSON.stringify(requestId)},"result":{"resultType":"complete","tools":`
                        : `{"jsonrpc":"2.0","id":${JSON.stringify(requestId)},"result":{"tools":`,
                    "utf8",
                );
                return await sendRemoteMcpToolsListResponse({
                    request,
                    reply,
                    requestId,
                    protocolVersion: fallbackVersion,
                    params: message.params,
                    prefixBuf,
                    catalog,
                });
            }

            if (message.method === "tools/call") {
                const callParams = ToolsCallParamsSchema.safeParse(message.params);
                if (!callParams.success) {
                    return sendJsonRpcError(
                        reply,
                        fallbackVersion,
                        requestId,
                        -32602,
                        "Invalid params",
                    );
                }
                const actionId = resolveStandaloneRemoteMcpActionId(callParams.data.name);
                if (!actionId) {
                    return sendJsonRpcError(
                        reply,
                        fallbackVersion,
                        requestId,
                        -32602,
                        `Tool "${callParams.data.name}" not found`,
                    );
                }

                const lifetime = createRequestAbortSignal(request, reply);
                try {
                    const toolResult = await executeRemoteMcpToolCall({
                        app,
                        request,
                        actionId,
                        args: callParams.data.arguments ?? {},
                        dispatch,
                        signal: lifetime.signal,
                    });
                    return sendJsonRpcResult(
                        reply,
                        fallbackVersion,
                        requestId,
                        wrapMcp2026ResultV1(fallbackVersion, toolResult),
                    );
                } finally {
                    lifetime.dispose();
                }
            }

            return sendJsonRpcError(
                reply,
                fallbackVersion,
                requestId,
                -32601,
                `Method not found: ${message.method}`,
            );
        },
    );
}
