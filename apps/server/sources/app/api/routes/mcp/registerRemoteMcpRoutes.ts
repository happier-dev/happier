import { randomUUID } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";

import type { FastifyReply, FastifyRequest } from "fastify";
import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";

import { buildApprovalRequestArtifactHeaderV1 } from "@happier-dev/protocol/approvals/approvalArtifactHeaderV1";
import { ApprovalRequestV1Schema } from "@happier-dev/protocol/approvals/approvalRequestV1";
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
import { createArtifact } from "@/app/artifacts/artifactWriteService";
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

interface RemoteMcpWireTool {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    readonly annotations: Readonly<{
        title?: string;
        readOnlyHint: boolean;
        destructiveHint: boolean;
    }>;
}

const TOOLS_LIST_RESPONSE_SUFFIX_UTF8 = Buffer.from("}}", "utf8");
const RFC1952_GZIP_HEADER = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff]);
const MAX_DEFLATE_STORED_BLOCK_BYTES = 65_535;
const CRC32_POLY = 0xedb88320;
const FALLBACK_OBJECT_JSON_SCHEMA = Object.freeze({
    type: "object",
    properties: {},
    additionalProperties: true,
});

interface RemoteMcpGzipTail {
    readonly deflateRaw: Buffer;
    readonly crc32: number;
    readonly crcOperator: Uint32Array;
    readonly byteLength: number;
}

interface RemoteMcpCatalog {
    readonly wireToolsUtf8Buffer: Buffer;
    getGzipTail(): RemoteMcpGzipTail;
}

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
let cachedCatalog: RemoteMcpCatalog | null = null;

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
        result =
            projected.type === "object"
                ? projected
                : Object.freeze({
                    ...projected,
                    type: "object",
                    properties:
                        projected.properties && typeof projected.properties === "object"
                            ? projected.properties
                            : {},
                });
    } catch {
        result = FALLBACK_OBJECT_JSON_SCHEMA;
    }
    cachedInputJsonSchemaByTarget.set(targetInputSchema as object, result);
    return result;
}

function gf2MatrixTimes(mat: Uint32Array, vec: number): number {
    let sum = 0;
    let i = 0;
    let v = vec >>> 0;
    while (v !== 0) {
        if ((v & 1) !== 0) {
            sum = (sum ^ mat[i]!) >>> 0;
        }
        v >>>= 1;
        i += 1;
    }
    return sum >>> 0;
}

function gf2MatrixSquare(square: Uint32Array, mat: Uint32Array): void {
    for (let n = 0; n < 32; n += 1) {
        square[n] = gf2MatrixTimes(mat, mat[n]!);
    }
}

/** Precompute the 32x32 GF(2) CRC-32 shift matrix for a fixed tail byte length (zlib crc32_combine). */
function buildCrc32CombineOperator(len2: number): Uint32Array {
    const result = new Uint32Array(32);
    for (let n = 0; n < 32; n += 1) {
        result[n] = (1 << n) >>> 0;
    }
    if (len2 <= 0) {
        return result;
    }
    const odd = new Uint32Array(32);
    const even = new Uint32Array(32);
    odd[0] = CRC32_POLY;
    let row = 1;
    for (let n = 1; n < 32; n += 1) {
        odd[n] = row >>> 0;
        row <<= 1;
    }
    gf2MatrixSquare(even, odd);
    gf2MatrixSquare(odd, even);
    let remaining = len2;
    const applyMatrix = (op: Uint32Array): void => {
        for (let n = 0; n < 32; n += 1) {
            result[n] = gf2MatrixTimes(op, result[n]!);
        }
    };
    do {
        gf2MatrixSquare(even, odd);
        if ((remaining & 1) !== 0) {
            applyMatrix(even);
        }
        remaining = Math.floor(remaining / 2);
        if (remaining === 0) break;
        gf2MatrixSquare(odd, even);
        if ((remaining & 1) !== 0) {
            applyMatrix(odd);
        }
        remaining = Math.floor(remaining / 2);
    } while (remaining !== 0);
    return result;
}

/** Wrap a small prefix in non-final RFC 1951 stored DEFLATE blocks (byte-aligned start and end). */
function encodeStoredDeflateBlocks(payload: Buffer): Buffer {
    const blockCount = Math.max(1, Math.ceil(payload.byteLength / MAX_DEFLATE_STORED_BLOCK_BYTES));
    const out = Buffer.allocUnsafe(payload.byteLength + blockCount * 5);
    let srcOffset = 0;
    let dstOffset = 0;
    do {
        const chunkLen = Math.min(MAX_DEFLATE_STORED_BLOCK_BYTES, payload.byteLength - srcOffset);
        out[dstOffset] = 0x00; // BFINAL=0, BTYPE=00 (stored block)
        out.writeUInt16LE(chunkLen, dstOffset + 1);
        out.writeUInt16LE((~chunkLen) & 0xffff, dstOffset + 3);
        dstOffset += 5;
        if (chunkLen > 0) {
            payload.copy(out, dstOffset, srcOffset, srcOffset + chunkLen);
            srcOffset += chunkLen;
            dstOffset += chunkLen;
        }
    } while (srcOffset < payload.byteLength);
    return out;
}

/** RFC 9110 Accept-Encoding negotiation for explicit non-zero-quality gzip support. */
function clientAcceptsGzip(request: FastifyRequest): boolean {
    const rawHeader = request.headers["accept-encoding"];
    const header = Array.isArray(rawHeader) ? rawHeader.join(",") : rawHeader;
    if (typeof header !== "string" || header.length === 0) {
        return false;
    }
    for (const part of header.split(",")) {
        const segments = part.trim().split(";");
        const coding = segments[0]?.trim().toLowerCase();
        if (coding !== "gzip") continue;
        let q = 1;
        for (let i = 1; i < segments.length; i += 1) {
            const param = segments[i]!.trim().toLowerCase();
            if (param.startsWith("q=")) {
                const parsed = Number(param.slice(2).trim());
                if (Number.isFinite(parsed)) q = parsed;
            }
        }
        return q > 0;
    }
    return false;
}

function buildSingleMemberGzipResponse(prefixBuf: Buffer, tail: RemoteMcpGzipTail): Buffer {
    const storedPrefix = encodeStoredDeflateBlocks(prefixBuf);
    const combinedCrc = (gf2MatrixTimes(tail.crcOperator, crc32(prefixBuf)) ^ tail.crc32) >>> 0;
    const totalSize = (prefixBuf.byteLength + tail.byteLength) >>> 0;
    const trailer = Buffer.allocUnsafe(8);
    trailer.writeUInt32LE(combinedCrc, 0);
    trailer.writeUInt32LE(totalSize, 4);
    return Buffer.concat(
        [RFC1952_GZIP_HEADER, storedPrefix, tail.deflateRaw, trailer],
        RFC1952_GZIP_HEADER.byteLength + storedPrefix.byteLength + tail.deflateRaw.byteLength + trailer.byteLength,
    );
}

function getStandaloneRemoteMcpCatalog(): RemoteMcpCatalog {
    if (cachedCatalog !== null) {
        return cachedCatalog;
    }
    const rawBindings = getRawMcpBindingIndex();
    const wireTools: RemoteMcpWireTool[] = [];
    for (const [toolName, actionId] of rawBindings) {
        const spec = getActionSpec(actionId);
        if (!isStandaloneRemoteMcpSpecEligible(spec)) {
            cachedEligibleActionByToolName.set(toolName, null);
            continue;
        }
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
    const wireToolsUtf8Buffer = Buffer.from(JSON.stringify(wireTools), "utf8");
    let cachedGzipTail: RemoteMcpGzipTail | null = null;
    cachedCatalog = Object.freeze({
        wireToolsUtf8Buffer,
        getGzipTail(): RemoteMcpGzipTail {
            if (cachedGzipTail !== null) {
                return cachedGzipTail;
            }
            const tailUtf8 = Buffer.concat(
                [wireToolsUtf8Buffer, TOOLS_LIST_RESPONSE_SUFFIX_UTF8],
                wireToolsUtf8Buffer.byteLength + TOOLS_LIST_RESPONSE_SUFFIX_UTF8.byteLength,
            );
            cachedGzipTail = Object.freeze({
                deflateRaw: deflateRawSync(tailUtf8, { level: 6 }),
                crc32: crc32(tailUtf8),
                crcOperator: buildCrc32CombineOperator(tailUtf8.byteLength),
                byteLength: tailUtf8.byteLength,
            });
            return cachedGzipTail;
        },
    });
    return cachedCatalog;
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
    const authorization = request.headers.authorization;
    const injected = await app.inject({
        method: bound.method as "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
        url: bound.path,
        headers: {
            ...(typeof authorization === "string" ? { authorization } : {}),
            ...(bound.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(bound.body !== undefined ? { payload: bound.body } : {}),
    });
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
            const approvalRequest = ApprovalRequestV1Schema.parse({
                v: 1,
                status: "open",
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
                createdBy: { surface: "mcp" },
                requestedSurface: "mcp",
                actionId,
                actionArgs: parsedInput.data,
                summary: spec.title || actionId,
                requesterContext: {
                    accountId: principal.accountId,
                    authority: principal.authority,
                    ...("tokenId" in principal ? { tokenId: principal.tokenId } : {}),
                },
            });
            const header = buildApprovalRequestArtifactHeaderV1(approvalRequest);
            const artifactId = randomUUID();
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
        const result = await homeAccountRead.execute(parsedInput.data, request, { ...admission.context, signal });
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
                const catalog = getStandaloneRemoteMcpCatalog();
                const is2026 = fallbackVersion === MCP_PROTOCOL_VERSION_2026_07_28;
                const prefixBuf = Buffer.from(
                    is2026
                        ? `{"jsonrpc":"2.0","id":${JSON.stringify(requestId)},"result":{"resultType":"complete","tools":`
                        : `{"jsonrpc":"2.0","id":${JSON.stringify(requestId)},"result":{"tools":`,
                    "utf8",
                );
                if (clientAcceptsGzip(request)) {
                    const gzipBody = buildSingleMemberGzipResponse(prefixBuf, catalog.getGzipTail());
                    return reply
                        .code(200)
                        .header("cache-control", "no-store")
                        .header("vary", "accept-encoding")
                        .header("content-encoding", "gzip")
                        .header("mcp-protocol-version", fallbackVersion)
                        .header("content-type", "application/json; charset=utf-8")
                        .send(gzipBody);
                }
                const body = Buffer.concat(
                    [prefixBuf, catalog.wireToolsUtf8Buffer, TOOLS_LIST_RESPONSE_SUFFIX_UTF8],
                    prefixBuf.byteLength
                        + catalog.wireToolsUtf8Buffer.byteLength
                        + TOOLS_LIST_RESPONSE_SUFFIX_UTF8.byteLength,
                );
                return reply
                    .code(200)
                    .header("cache-control", "no-store")
                    .header("vary", "accept-encoding")
                    .header("mcp-protocol-version", fallbackVersion)
                    .header("content-type", "application/json; charset=utf-8")
                    .send(body);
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
