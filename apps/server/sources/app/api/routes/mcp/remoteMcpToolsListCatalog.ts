import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";

export interface RemoteMcpWireTool {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    readonly annotations: Readonly<{
        title?: string;
        readOnlyHint: boolean;
        destructiveHint: boolean;
    }>;
}

export interface RemoteMcpToolsListCatalog {
    readonly tools: readonly RemoteMcpWireTool[];
    getCompactTools(): readonly RemoteMcpWireTool[];
    getSearchHaystacks(): readonly string[];
}

/**
 * Default page size when a caller opts into MCP-spec cursor pagination
 * (`params.cursor`) without supplying an explicit `params.limit`.
 * Matches Happier canonical list pagination (`GET /v2/sessions`, 50 items/page)
 * while allowing callers to request any positive safe integer `limit`.
 */
export const DEFAULT_REMOTE_MCP_TOOLS_LIST_PAGE_SIZE = 50;

/**
 * Optional `_meta` namespace allowing standard MCP SDK bridges (whose
 * `ListToolsRequestSchema` strips unknown top-level keys) to forward compact /
 * query / limit options alongside `params.cursor`.
 */
export const REMOTE_MCP_TOOLS_LIST_META_KEY = "happier/toolsList" as const;

const COMPACT_OBJECT_JSON_SCHEMA: Readonly<Record<string, unknown>> = Object.freeze({
    type: "object",
    properties: Object.freeze({}),
});

const SCHEMA_MAP_KEYWORDS = new Set([
    "properties",
    "patternProperties",
    "dependentSchemas",
    "$defs",
    "definitions",
]);

const SCHEMA_ARRAY_KEYWORDS = new Set([
    "anyOf",
    "oneOf",
    "allOf",
    "prefixItems",
]);

const SCHEMA_CHILD_KEYWORDS = new Set([
    "not",
    "if",
    "then",
    "else",
    "items",
    "contains",
    "additionalItems",
    "additionalProperties",
    "unevaluatedProperties",
    "unevaluatedItems",
    "propertyNames",
]);

const CursorPayloadSchema = z.strictObject({
    v: z.literal(1),
    o: z.number().check(z.int(), z.minimum(0)),
    l: z.number().check(z.int(), z.minimum(1)),
    c: z.optional(z.boolean()),
    q: z.optional(z.string()),
});

type CursorPayload = z.infer<typeof CursorPayloadSchema>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Losslessly removes semantically redundant JSON Schema Draft-7 defaults from
 * a projected tool `inputSchema`:
 * - `$schema` (implicit in MCP `Tool.inputSchema`)
 * - empty `required: []` (no-op in JSON Schema)
 * - `additionalProperties: true` (default in Draft-7 when omitted;
 *   `additionalProperties: false` and schema objects are preserved intact)
 *
 * Walks strictly through JSON Schema keyword positions so literal property
 * names, `enum`, `const`, and `default` values are never altered.
 */
export function compactRemoteMcpInputSchema(
    schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
    const compacted = compactJsonSchemaNode(schema);
    return isPlainRecord(compacted) ? compacted : schema;
}

function compactJsonSchemaNode(node: unknown): unknown {
    if (!isPlainRecord(node)) {
        return node;
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
        if (key === "$schema") {
            continue;
        }
        if (key === "required" && Array.isArray(value) && value.length === 0) {
            continue;
        }
        if (key === "additionalProperties" && value === true) {
            continue;
        }
        if (SCHEMA_MAP_KEYWORDS.has(key) && isPlainRecord(value)) {
            const compactedMap: Record<string, unknown> = {};
            for (const [propName, propSchema] of Object.entries(value)) {
                compactedMap[propName] = compactJsonSchemaNode(propSchema);
            }
            out[key] = compactedMap;
            continue;
        }
        if (SCHEMA_ARRAY_KEYWORDS.has(key) && Array.isArray(value)) {
            out[key] = value.map(compactJsonSchemaNode);
            continue;
        }
        if (SCHEMA_CHILD_KEYWORDS.has(key)) {
            if (key === "items" && Array.isArray(value)) {
                out[key] = value.map(compactJsonSchemaNode);
            } else {
                out[key] = compactJsonSchemaNode(value);
            }
            continue;
        }
        out[key] = value;
    }
    return out;
}

export function createRemoteMcpToolsListCatalog(
    tools: readonly RemoteMcpWireTool[],
): RemoteMcpToolsListCatalog {
    const wireTools = Object.freeze([...tools]);
    let compactTools: readonly RemoteMcpWireTool[] | undefined;
    let searchHaystacks: readonly string[] | undefined;
    return {
        tools: wireTools,
        getCompactTools: () => compactTools ??= Object.freeze(
            wireTools.map((tool) => Object.freeze({ ...tool, inputSchema: COMPACT_OBJECT_JSON_SCHEMA })),
        ),
        getSearchHaystacks: () => searchHaystacks ??= Object.freeze(
            wireTools.map((tool) => `${tool.name} ${tool.description} ${tool.annotations.title ?? ""}`.toLowerCase()),
        ),
    };
}

function encodeToolsListCursor(payload: CursorPayload): string {
    return privacyKit.encodeBase64(Buffer.from(JSON.stringify(payload), "utf8"), "base64url");
}

function decodeToolsListCursor(rawCursor: string): CursorPayload | null {
    try {
        const bytes = privacyKit.decodeBase64(rawCursor, "base64url");
        const parsedJson: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
        const validated = CursorPayloadSchema.safeParse(parsedJson);
        return validated.success ? validated.data : null;
    } catch {
        return null;
    }
}

type ParsedToolsListOptions =
    | Readonly<{ ok: false; message: string }>
    | Readonly<{
        ok: true;
        cursor?: string;
        decodedCursor?: CursorPayload;
        limit?: number;
        query: string;
        compact: boolean;
    }>;

function parseRemoteMcpToolsListParams(rawParams: Record<string, unknown>): ParsedToolsListOptions {
    const metaContainer = isPlainRecord(rawParams._meta)
        ? rawParams._meta[REMOTE_MCP_TOOLS_LIST_META_KEY]
        : undefined;
    if (metaContainer !== undefined && !isPlainRecord(metaContainer)) {
        return { ok: false, message: "Invalid params" };
    }

    const rawCursor = rawParams.cursor;
    if (rawCursor !== undefined && typeof rawCursor !== "string") {
        return { ok: false, message: "Invalid cursor" };
    }

    const rawLimit = rawParams.limit !== undefined ? rawParams.limit : metaContainer?.limit;
    if (
        rawLimit !== undefined
        && (typeof rawLimit !== "number" || !Number.isSafeInteger(rawLimit) || rawLimit < 1)
    ) {
        return { ok: false, message: "Invalid limit" };
    }

    const rawQuery = rawParams.query !== undefined ? rawParams.query : metaContainer?.query;
    if (rawQuery !== undefined && typeof rawQuery !== "string") {
        return { ok: false, message: "Invalid query" };
    }

    const rawCompact = rawParams.compact !== undefined ? rawParams.compact : metaContainer?.compact;
    if (rawCompact !== undefined && typeof rawCompact !== "boolean") {
        return { ok: false, message: "Invalid compact flag" };
    }

    let decodedCursor: CursorPayload | undefined;
    if (typeof rawCursor === "string" && rawCursor.length > 0) {
        const decoded = decodeToolsListCursor(rawCursor);
        if (!decoded) {
            return { ok: false, message: "Invalid cursor" };
        }
        decodedCursor = decoded;
    }

    const effectiveQuery = (rawQuery ?? decodedCursor?.q ?? "").trim();
    const effectiveCompact = rawCompact ?? decodedCursor?.c ?? false;
    return {
        ok: true,
        ...(rawCursor === undefined ? {} : { cursor: rawCursor }),
        ...(decodedCursor === undefined ? {} : { decodedCursor }),
        ...(rawLimit === undefined ? {} : { limit: rawLimit }),
        query: effectiveQuery,
        compact: effectiveCompact,
    };
}

function filterToolsByQuery(
    tools: readonly RemoteMcpWireTool[],
    searchHaystacks: readonly string[],
    query: string,
): readonly RemoteMcpWireTool[] {
    const tokens = query.toLowerCase().split(/\s+/u).filter(Boolean);
    if (tokens.length === 0) {
        return tools;
    }
    const matched: RemoteMcpWireTool[] = [];
    for (let i = 0; i < tools.length; i += 1) {
        const haystack = searchHaystacks[i]!;
        let allMatch = true;
        for (let t = 0; t < tokens.length; t += 1) {
            if (!haystack.includes(tokens[t]!)) {
                allMatch = false;
                break;
            }
        }
        if (allMatch) {
            matched.push(tools[i]!);
        }
    }
    return matched;
}

export function listRemoteMcpTools(
    catalog: RemoteMcpToolsListCatalog,
    params: Record<string, unknown>,
):
    | Readonly<{ ok: true; result: { tools: readonly RemoteMcpWireTool[]; nextCursor?: string } }>
    | Readonly<{ ok: false; message: string }> {
    const parsed = parseRemoteMcpToolsListParams(params);
    if (!parsed.ok) return parsed;

    const baseTools = parsed.compact ? catalog.getCompactTools() : catalog.tools;
    const matched = parsed.query ? filterToolsByQuery(baseTools, catalog.getSearchHaystacks(), parsed.query) : baseTools;
    const offset = parsed.decodedCursor?.o ?? 0;
    if (offset > 0 && offset >= matched.length) {
        return { ok: false, message: "Invalid cursor" };
    }
    if (parsed.cursor === undefined && parsed.limit === undefined) {
        return { ok: true, result: { tools: matched } };
    }

    const pageSize = parsed.limit ?? parsed.decodedCursor?.l ?? DEFAULT_REMOTE_MCP_TOOLS_LIST_PAGE_SIZE;
    const tools = matched.slice(offset, offset + pageSize);
    const nextOffset = offset + tools.length;
    return {
        ok: true,
        result: {
            tools,
            ...(nextOffset < matched.length ? {
                nextCursor: encodeToolsListCursor({
                    v: 1,
                    o: nextOffset,
                    l: pageSize,
                    ...(parsed.compact ? { c: true } : {}),
                    ...(parsed.query ? { q: parsed.query } : {}),
                }),
            } : {}),
        },
    };
}
