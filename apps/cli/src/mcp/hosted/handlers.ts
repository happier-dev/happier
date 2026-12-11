import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { SdkToolSchema } from '@/mcp/sdk/protocolBoundary';
import {
    ListToolsRequestSchema,
    type CallToolResult,
    type ServerNotification,
    type ServerRequest,
    type ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/mini';

import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import type { PluginJsonSchemaValidator } from '@happier-dev/protocol';
import { projectMcpToolInputJsonSchema } from '@/mcp/server/projectMcpToolInputJsonSchema';

import { assertHostedMcpServerRegistration } from './validation';
import type {
    HostedMcpToolDefinition,
    HostedMcpToolResult,
    PluginHostedMcpServerSpec,
} from './runtimeTypes';

type HostedInputSchemaResolution = Readonly<{
    schema: SdkToolSchema;
    native: boolean;
    getCompilation?: () => JsonSchemaCompilation;
    invalidJsonSchema?: boolean;
}>;
type HostedOutputSchemaResolution = Readonly<{
    schema?: SdkToolSchema;
    native: boolean;
    getCompilation?: () => JsonSchemaCompilation;
    invalidJsonSchema?: boolean;
}>;
type JsonSchemaCompilation = Readonly<{
    validateJsonSchema?: PluginJsonSchemaValidator;
    invalidJsonSchema?: boolean;
}>;
type JsonObjectSchemaCandidate = Readonly<
    | { kind: 'json'; schema: Record<string, unknown> }
    | { kind: 'not-json' }
    | { kind: 'invalid' }
>;

const HOSTED_INPUT_SCHEMA_META_KEY = 'happier.dev/hostedInputSchema';
const HOSTED_OUTPUT_SCHEMA_META_KEY = 'happier.dev/hostedOutputSchema';

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isZodSchemaLike(value: unknown): boolean {
    if (!isRecord(value)) {
        return false;
    }
    return '_def' in value
        || '_zod' in value
        || typeof value.parse === 'function'
        || typeof value.safeParse === 'function';
}

function isZodRawShapeLike(value: unknown): boolean {
    if (!isRecord(value)) {
        return false;
    }
    const fields = Object.values(value);
    return fields.length > 0 && fields.every(isZodSchemaLike);
}

function isSdkToolSchema(value: unknown): value is SdkToolSchema {
    return isZodSchemaLike(value) || isZodRawShapeLike(value);
}

function clonePlainJsonValue<T>(value: T): T {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        const out = new Array<unknown>(value.length);
        for (let i = 0; i < value.length; i += 1) out[i] = clonePlainJsonValue(value[i]);
        return out as T;
    }
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key in src) {
        if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = clonePlainJsonValue(src[key]);
    }
    return out as T;
}

function createSdkCompatibleObjectSchema(jsonSchema?: Record<string, unknown>, input = false): SdkToolSchema {
    const adapter = z.looseObject({});
    if (jsonSchema) {
        // Protocol/AJV remains the schema-semantics owner. This hook only
        // preserves the already-validated schema in MCP tool discovery.
        let cachedProjected: Record<string, unknown> | undefined;
        adapter._zod.processJSONSchema = (_ctx, json) => {
            if (input) {
                cachedProjected ??= projectMcpToolInputJsonSchema(jsonSchema);
                Object.assign(json, clonePlainJsonValue(cachedProjected));
            } else {
                Object.assign(json, jsonSchema);
            }
        };
    }
    const candidate: unknown = adapter;
    if (!isSdkToolSchema(candidate)) {
        throw new Error('Hosted MCP schema adapter is incompatible with the MCP SDK');
    }
    return candidate;
}

function readTrimmedString(value: string | null | undefined): string | undefined {
    const trimmed = value?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : undefined;
}

export function assertHostedMcpHandlerSpec(params: Readonly<{
    pluginId: string;
    spec: PluginHostedMcpServerSpec;
    toolNameSource?: 'mcpServer';
}>): void {
    assertHostedMcpServerRegistration(params.spec, { pluginId: params.pluginId, toolNameSource: params.toolNameSource });
}

function compileJsonSchema(schema: Record<string, unknown>): JsonSchemaCompilation {
    try {
        return { validateJsonSchema: compilePluginJsonSchema(schema) };
    } catch {
        return { invalidJsonSchema: true };
    }
}

function createLazyJsonSchemaCompilation(schema: Record<string, unknown>): () => JsonSchemaCompilation {
    let cached: JsonSchemaCompilation | undefined;
    return () => {
        if (cached === undefined) {
            cached = compileJsonSchema(schema);
        }
        return cached;
    };
}

function readJsonObjectSchemaCandidate(schema: unknown): JsonObjectSchemaCandidate {
    if (!isRecord(schema)) {
        return { kind: 'not-json' };
    }
    try {
        const descriptor = Object.getOwnPropertyDescriptor(schema, 'type');
        if (!descriptor) {
            return { kind: 'not-json' };
        }
        if (!('value' in descriptor)) {
            return { kind: 'invalid' };
        }
        return descriptor.value === 'object'
            ? { kind: 'json', schema }
            : { kind: 'not-json' };
    } catch {
        return { kind: 'invalid' };
    }
}

function resolveInputSchema(schema: unknown): HostedInputSchemaResolution {
    if (schema === undefined) {
        return { schema: createSdkCompatibleObjectSchema(), native: false };
    }
    const jsonSchema = readJsonObjectSchemaCandidate(schema);
    if (jsonSchema.kind === 'invalid') {
        return { schema: createSdkCompatibleObjectSchema(), native: false, invalidJsonSchema: true };
    }
    if (jsonSchema.kind === 'json') {
        return {
            schema: createSdkCompatibleObjectSchema(jsonSchema.schema, true),
            native: false,
            getCompilation: createLazyJsonSchemaCompilation(jsonSchema.schema),
        };
    }
    if (isSdkToolSchema(schema)) {
        return { schema, native: true };
    }
    return { schema: createSdkCompatibleObjectSchema(), native: false, invalidJsonSchema: true };
}

function resolveOutputSchema(schema: unknown): HostedOutputSchemaResolution {
    if (schema === undefined) {
        return { native: false };
    }
    const jsonSchema = readJsonObjectSchemaCandidate(schema);
    if (jsonSchema.kind === 'invalid') {
        return { native: false, invalidJsonSchema: true };
    }
    if (jsonSchema.kind === 'json') {
        return {
            schema: createSdkCompatibleObjectSchema(jsonSchema.schema),
            native: false,
            getCompilation: createLazyJsonSchemaCompilation(jsonSchema.schema),
        };
    }
    if (isSdkToolSchema(schema)) {
        return { schema, native: true };
    }
    return { native: false, invalidJsonSchema: true };
}

function mergeHostedToolMeta(tool: HostedMcpToolDefinition, params: Readonly<{
    inputSchemaIsNative: boolean;
    outputSchemaIsNative: boolean;
}>): Record<string, unknown> | undefined {
    const meta: Record<string, unknown> = {
        ...(tool._meta ?? {}),
    };
    if (tool.inputSchema !== undefined && !params.inputSchemaIsNative) {
        meta[HOSTED_INPUT_SCHEMA_META_KEY] = tool.inputSchema;
    }
    if (tool.outputSchema !== undefined && !params.outputSchemaIsNative) {
        meta[HOSTED_OUTPUT_SCHEMA_META_KEY] = tool.outputSchema;
    }
    return Object.keys(meta).length > 0 ? meta : undefined;
}

function sanitizeHostedToolFailure(): HostedMcpToolResult {
    return {
        content: [{ type: 'text', text: 'Hosted MCP tool failed' }],
        isError: true,
    };
}

function resolveToolAnnotations(tool: HostedMcpToolDefinition): ToolAnnotations | undefined {
    return tool.annotations ? { ...tool.annotations } : undefined;
}

function readHostedResultMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    return meta ? { ...meta } : undefined;
}

function toSdkToolResult(result: HostedMcpToolResult): CallToolResult {
    return {
        content: result.content.map((entry) => {
            return {
                type: 'text' as const,
                text: entry.text,
                ...(isRecord(entry.annotations) ? { annotations: { ...entry.annotations } } : {}),
                ...(entry._meta ? { _meta: { ...entry._meta } } : {}),
            };
        }),
        ...(isRecord(result.structuredContent) ? { structuredContent: { ...result.structuredContent } } : {}),
        ...(result.isError !== undefined ? { isError: result.isError } : {}),
        ...(result._meta ? { _meta: readHostedResultMeta(result._meta) } : {}),
    };
}

function invalidHostedToolInput(): HostedMcpToolResult {
    return {
        content: [{ type: 'text', text: 'Invalid MCP tool input' }],
        isError: true,
    };
}

function invalidHostedToolOutput(): HostedMcpToolResult {
    return {
        content: [{ type: 'text', text: 'Invalid MCP tool output' }],
        isError: true,
    };
}

type PreparedHostedMcpToolEntry = Readonly<{
    tool: HostedMcpToolDefinition;
    input: HostedInputSchemaResolution;
    output: HostedOutputSchemaResolution;
    meta: Readonly<{
        title?: string;
        description?: string;
        inputSchema: SdkToolSchema;
        outputSchema?: SdkToolSchema;
        annotations?: ToolAnnotations;
        _meta?: Record<string, unknown>;
    }>;
}>;

export type PreparedHostedMcpToolHandlers = Readonly<{
    pluginId: string;
    serverId: string;
    tools: readonly PreparedHostedMcpToolEntry[];
}>;

const cachedHostedListToolsByPrepared = new WeakMap<PreparedHostedMcpToolHandlers, unknown>();

/** Validate registration and precompile all AJV validators + SDK schemas once at server startup. */
export function prepareHostedMcpToolHandlers(params: Readonly<{
    pluginId: string;
    spec: PluginHostedMcpServerSpec;
    toolNameSource?: 'mcpServer';
}>): PreparedHostedMcpToolHandlers {
    assertHostedMcpHandlerSpec(params);
    const tools = (params.spec.hosted?.tools ?? []).map((tool): PreparedHostedMcpToolEntry => {
        const input = resolveInputSchema(tool.inputSchema);
        const output = resolveOutputSchema(tool.outputSchema);
        return Object.freeze({
            tool,
            input,
            output,
            meta: Object.freeze({
                title: readTrimmedString(tool.title),
                description: readTrimmedString(tool.description),
                inputSchema: input.schema,
                ...(output.schema ? { outputSchema: output.schema } : {}),
                annotations: resolveToolAnnotations(tool),
                _meta: mergeHostedToolMeta(tool, {
                    inputSchemaIsNative: input.native,
                    outputSchemaIsNative: output.native,
                }),
            }),
        });
    });
    return Object.freeze({
        pluginId: params.pluginId,
        serverId: params.spec.id,
        tools: Object.freeze(tools),
    });
}

export function registerPreparedHostedMcpHandlers(params: Readonly<{
    server: McpServer;
    prepared: PreparedHostedMcpToolHandlers;
    signal: AbortSignal;
}>): void {
    if (params.server.server?.setRequestHandler) {
        const wrappedSetRequestHandler = params.server.server.setRequestHandler.bind(params.server.server) as (
            schema: unknown,
            handler: (request: unknown, extra: unknown) => unknown,
        ) => void;
        params.server.server.setRequestHandler = ((schema: unknown, handler: (request: unknown, extra: unknown) => unknown) => {
            if (schema !== ListToolsRequestSchema) {
                wrappedSetRequestHandler(schema, handler);
                return;
            }
            wrappedSetRequestHandler(schema, (request, extra) => {
                if (cachedHostedListToolsByPrepared.has(params.prepared)) {
                    return cachedHostedListToolsByPrepared.get(params.prepared);
                }
                const result = handler(request, extra);
                if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
                    return Promise.resolve(result).then((resolved) => {
                        cachedHostedListToolsByPrepared.set(params.prepared, resolved);
                        return resolved;
                    });
                }
                cachedHostedListToolsByPrepared.set(params.prepared, result);
                return result;
            });
        }) as typeof params.server.server.setRequestHandler;
    }

    for (const entry of params.prepared.tools) {
        const { tool, input, output, meta } = entry;
        params.server.registerTool(
            tool.name,
            meta,
            async (
                args: unknown,
                extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
            ) => {
                const inputCompiled = input.getCompilation?.();
                if (
                    input.invalidJsonSchema
                    || inputCompiled?.invalidJsonSchema
                    || (inputCompiled?.validateJsonSchema && !isValidPluginJsonSchemaValue(inputCompiled.validateJsonSchema, args ?? {}))
                ) {
                    return toSdkToolResult(invalidHostedToolInput());
                }
                const outputCompiled = output.getCompilation?.();
                if (output.invalidJsonSchema || outputCompiled?.invalidJsonSchema) {
                    return toSdkToolResult(invalidHostedToolOutput());
                }
                try {
                    const signal = extra?.signal && extra.signal !== params.signal
                        ? AbortSignal.any([params.signal, extra.signal])
                        : params.signal;
                    const result = await tool.handler(args, {
                        pluginId: params.prepared.pluginId,
                        serverId: params.prepared.serverId,
                        toolName: tool.name,
                        signal,
                    });
                    if (
                        !result.isError
                        && outputCompiled?.validateJsonSchema
                        && !isValidPluginJsonSchemaValue(outputCompiled.validateJsonSchema, result.structuredContent ?? {})
                    ) {
                        return toSdkToolResult(invalidHostedToolOutput());
                    }
                    return toSdkToolResult(result);
                } catch {
                    return toSdkToolResult(sanitizeHostedToolFailure());
                }
            },
        );
    }
}

export function registerHostedMcpHandlers(params: Readonly<{
    server: McpServer;
    pluginId: string;
    spec: PluginHostedMcpServerSpec;
    toolNameSource?: 'mcpServer';
    signal: AbortSignal;
}>): void {
    const prepared = prepareHostedMcpToolHandlers(params);
    registerPreparedHostedMcpHandlers({ server: params.server, prepared, signal: params.signal });
}
