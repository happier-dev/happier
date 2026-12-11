import {
    brotliCompressSync,
    constants as zlibConstants,
    crc32,
    createBrotliCompress,
    deflateRawSync,
    gzipSync,
} from "node:zlib";

import type { FastifyReply, FastifyRequest } from "fastify";
import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";

import type { McpProtocolVersion } from "@happier-dev/protocol/mcp/protocol2026V1";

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

export interface RemoteMcpGzipTail {
    readonly deflateRaw: Buffer;
    readonly crc32: number;
    readonly crcOperator: Uint32Array;
    readonly byteLength: number;
}

export interface RemoteMcpToolsListCatalog {
    readonly wireTools: readonly RemoteMcpWireTool[];
    readonly wireToolJsonStrings: readonly string[];
    readonly wireToolsUtf8Buffer: Buffer;
    readonly compactWireTools: readonly RemoteMcpWireTool[];
    readonly compactWireToolJsonStrings: readonly string[];
    readonly compactWireToolsUtf8Buffer: Buffer;
    getGzipTail(): RemoteMcpGzipTail;
    getCompactGzipTail(): RemoteMcpGzipTail;
    getBrotliPrefix(resultPrefixUtf8: Buffer): Promise<Buffer>;
    getCompactBrotliPrefix(resultPrefixUtf8: Buffer): Promise<Buffer>;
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

const TOOLS_LIST_RESPONSE_SUFFIX_UTF8 = Buffer.from("}}", "utf8");
const JSONRPC_OBJECT_PREFIX_UTF8 = Buffer.from("{\"jsonrpc\":\"2.0\",", "utf8");
const ID_TAIL_SEPARATOR_UTF8 = Buffer.from("},\"id\":", "utf8");
const RESULT_KEY_MARKER_UTF8 = Buffer.from(",\"result\":{", "utf8");
const RFC1952_GZIP_HEADER = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff]);
const MAX_DEFLATE_STORED_BLOCK_BYTES = 65_535;
const MAX_BROTLI_UNCOMPRESSED_METABLOCK_BYTES = 65_536;
const BROTLI_FINAL_EMPTY_METABLOCK = Buffer.from([0x03]);
const CRC32_POLY = 0xedb88320;
const BROTLI_QUALITY = 4;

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

export type RemoteMcpToolsListEncoding = "br" | "gzip" | "identity";

/**
 * RFC 9110 `Accept-Encoding` negotiation preferring `br` over `gzip` on ties
 * (matching `enableApiCompression.ts`) and strictly honoring `q=0` refusals.
 */
export function negotiateRemoteMcpToolsListEncoding(request: FastifyRequest): RemoteMcpToolsListEncoding {
    const rawHeader = request.headers["accept-encoding"];
    const header = Array.isArray(rawHeader) ? rawHeader.join(",") : rawHeader;
    if (typeof header !== "string" || header.length === 0) {
        return "identity";
    }

    let brQ: number | undefined;
    let gzipQ: number | undefined;
    let wildcardQ: number | undefined;

    for (const part of header.split(",")) {
        const segments = part.trim().split(";");
        const coding = segments[0]?.trim().toLowerCase();
        if (!coding) {
            continue;
        }
        let q = 1;
        let validQ = true;
        for (let i = 1; i < segments.length; i += 1) {
            const param = segments[i]!.trim().toLowerCase();
            if (param.startsWith("q=")) {
                const parsed = Number(param.slice(2).trim());
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
                    q = parsed;
                } else {
                    validQ = false;
                }
            }
        }
        if (!validQ) {
            continue;
        }
        if (coding === "br") {
            brQ = brQ === undefined ? q : Math.max(brQ, q);
        } else if (coding === "gzip") {
            gzipQ = gzipQ === undefined ? q : Math.max(gzipQ, q);
        } else if (coding === "*") {
            wildcardQ = wildcardQ === undefined ? q : Math.max(wildcardQ, q);
        }
    }

    const effectiveBrQ = brQ ?? wildcardQ ?? 0;
    const effectiveGzipQ = gzipQ ?? wildcardQ ?? 0;

    if (effectiveBrQ > 0 && effectiveBrQ >= effectiveGzipQ) {
        return "br";
    }
    if (effectiveGzipQ > 0) {
        return "gzip";
    }
    return "identity";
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

function buildGzipTailForToolsBuffer(toolsUtf8Buffer: Buffer): RemoteMcpGzipTail {
    const tailUtf8 = Buffer.concat(
        [toolsUtf8Buffer, TOOLS_LIST_RESPONSE_SUFFIX_UTF8],
        toolsUtf8Buffer.byteLength + TOOLS_LIST_RESPONSE_SUFFIX_UTF8.byteLength,
    );
    return Object.freeze({
        deflateRaw: deflateRawSync(tailUtf8, { level: 6 }),
        crc32: crc32(tailUtf8),
        crcOperator: buildCrc32CombineOperator(tailUtf8.byteLength),
        byteLength: tailUtf8.byteLength,
    });
}

/**
 * Flush-compresses a fixed Brotli q4 prefix stream ending on an exact RFC 7932
 * byte boundary (`BROTLI_OPERATION_FLUSH`), preserving every static-dictionary
 * and sliding-window distance offset at position 0.
 */
function flushBrotliPrefix(prefixUtf8: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        const compressor = createBrotliCompress({
            params: {
                [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
                [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
            },
        });
        compressor.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
        });
        compressor.on("error", reject);
        compressor.write(prefixUtf8);
        compressor.flush(zlibConstants.BROTLI_OPERATION_FLUSH, () => {
            const flushed = Buffer.concat(chunks);
            compressor.destroy();
            resolve(flushed);
        });
    });
}

/**
 * Appends a small per-request suffix (e.g. `10}` or `"req-1"}`) as RFC 7932
 * uncompressed meta-block(s) followed by the 1-byte final empty meta-block
 * (`ISLAST=1, ISLASTEMPTY=1`, `0x03`).
 */
function encodeFinalUncompressedBrotliSuffix(suffixUtf8: Buffer): Buffer {
    const blockCount = Math.ceil(suffixUtf8.byteLength / MAX_BROTLI_UNCOMPRESSED_METABLOCK_BYTES);
    const out = Buffer.allocUnsafe(suffixUtf8.byteLength + blockCount * 3 + 1);
    let srcOffset = 0;
    let dstOffset = 0;
    while (srcOffset < suffixUtf8.byteLength) {
        const chunkLen = Math.min(MAX_BROTLI_UNCOMPRESSED_METABLOCK_BYTES, suffixUtf8.byteLength - srcOffset);
        const mlenMinus1 = chunkLen - 1;
        // RFC 7932 Section 9.2 (LSB-first):
        // bit 0: ISLAST = 0, bits 1..2: MNIBBLES = 00 (4 nibbles = 16 bits),
        // bits 3..18: MLEN - 1, bit 19: ISUNCOMPRESSED = 1, bits 20..23: 0-pad.
        const headerBits = ((mlenMinus1 & 0xffff) << 3) | (1 << 19);
        out[dstOffset] = headerBits & 0xff;
        out[dstOffset + 1] = (headerBits >>> 8) & 0xff;
        out[dstOffset + 2] = (headerBits >>> 16) & 0xff;
        dstOffset += 3;
        suffixUtf8.copy(out, dstOffset, srcOffset, srcOffset + chunkLen);
        srcOffset += chunkLen;
        dstOffset += chunkLen;
    }
    BROTLI_FINAL_EMPTY_METABLOCK.copy(out, dstOffset);
    return out;
}

function extractResultPrefixUtf8(prefixBuf: Buffer): Buffer {
    const markerIndex = prefixBuf.lastIndexOf(RESULT_KEY_MARKER_UTF8);
    if (markerIndex < 0) {
        return Buffer.from("\"result\":{\"tools\":", "utf8");
    }
    // Skip leading comma so resultPrefixUtf8 starts with `"result":{...,"tools":`.
    return prefixBuf.subarray(markerIndex + 1);
}

function createBrotliPrefixCache(toolsUtf8Buffer: Buffer): (resultPrefixUtf8: Buffer) => Promise<Buffer> {
    const resolvedByKey = new Map<string, Buffer>();
    const inflightByKey = new Map<string, Promise<Buffer>>();

    return (resultPrefixUtf8: Buffer): Promise<Buffer> => {
        const key = resultPrefixUtf8.toString("utf8");
        const resolved = resolvedByKey.get(key);
        if (resolved !== undefined) {
            return Promise.resolve(resolved);
        }
        const existing = inflightByKey.get(key);
        if (existing !== undefined) {
            return existing;
        }
        const fullPrefixUtf8 = Buffer.concat(
            [JSONRPC_OBJECT_PREFIX_UTF8, resultPrefixUtf8, toolsUtf8Buffer, ID_TAIL_SEPARATOR_UTF8],
            JSONRPC_OBJECT_PREFIX_UTF8.byteLength
                + resultPrefixUtf8.byteLength
                + toolsUtf8Buffer.byteLength
                + ID_TAIL_SEPARATOR_UTF8.byteLength,
        );
        const promise = flushBrotliPrefix(fullPrefixUtf8).then(
            (flushed) => {
                resolvedByKey.set(key, flushed);
                inflightByKey.delete(key);
                return flushed;
            },
            (error) => {
                inflightByKey.delete(key);
                throw error;
            },
        );
        inflightByKey.set(key, promise);
        return promise;
    };
}

export function createRemoteMcpToolsListCatalog(
    tools: readonly RemoteMcpWireTool[],
): RemoteMcpToolsListCatalog {
    const wireTools = Object.freeze([...tools]);
    const wireToolJsonStrings = Object.freeze(wireTools.map((tool) => JSON.stringify(tool)));
    const wireToolsUtf8Buffer = Buffer.from(`[${wireToolJsonStrings.join(",")}]`, "utf8");
    let cachedGzipTail: RemoteMcpGzipTail | null = null;
    let cachedCompactTools: readonly RemoteMcpWireTool[] | null = null;
    let cachedCompactToolJsonStrings: readonly string[] | null = null;
    let cachedCompactUtf8Buffer: Buffer | null = null;
    let cachedCompactGzipTail: RemoteMcpGzipTail | null = null;
    let cachedCompactBrotliPrefixLoader: ((resultPrefixUtf8: Buffer) => Promise<Buffer>) | null = null;
    let cachedSearchHaystacks: readonly string[] | null = null;
    const loadFullBrotliPrefix = createBrotliPrefixCache(wireToolsUtf8Buffer);

    const getCompactTools = (): readonly RemoteMcpWireTool[] => {
        if (cachedCompactTools !== null) {
            return cachedCompactTools;
        }
        cachedCompactTools = Object.freeze(
            wireTools.map((tool) =>
                Object.freeze({
                    name: tool.name,
                    description: tool.description,
                    inputSchema: COMPACT_OBJECT_JSON_SCHEMA,
                    annotations: tool.annotations,
                }),
            ),
        );
        return cachedCompactTools;
    };

    const getCompactToolJsonStrings = (): readonly string[] => {
        if (cachedCompactToolJsonStrings !== null) {
            return cachedCompactToolJsonStrings;
        }
        cachedCompactToolJsonStrings = Object.freeze(getCompactTools().map((tool) => JSON.stringify(tool)));
        return cachedCompactToolJsonStrings;
    };

    const getCompactUtf8Buffer = (): Buffer => {
        if (cachedCompactUtf8Buffer !== null) {
            return cachedCompactUtf8Buffer;
        }
        cachedCompactUtf8Buffer = Buffer.from(`[${getCompactToolJsonStrings().join(",")}]`, "utf8");
        return cachedCompactUtf8Buffer;
    };

    return Object.freeze({
        wireTools,
        wireToolJsonStrings,
        wireToolsUtf8Buffer,
        get compactWireTools() {
            return getCompactTools();
        },
        get compactWireToolJsonStrings() {
            return getCompactToolJsonStrings();
        },
        get compactWireToolsUtf8Buffer() {
            return getCompactUtf8Buffer();
        },
        getGzipTail(): RemoteMcpGzipTail {
            cachedGzipTail ??= buildGzipTailForToolsBuffer(wireToolsUtf8Buffer);
            return cachedGzipTail;
        },
        getCompactGzipTail(): RemoteMcpGzipTail {
            cachedCompactGzipTail ??= buildGzipTailForToolsBuffer(getCompactUtf8Buffer());
            return cachedCompactGzipTail;
        },
        getBrotliPrefix(resultPrefixUtf8: Buffer): Promise<Buffer> {
            return loadFullBrotliPrefix(resultPrefixUtf8);
        },
        getCompactBrotliPrefix(resultPrefixUtf8: Buffer): Promise<Buffer> {
            cachedCompactBrotliPrefixLoader ??= createBrotliPrefixCache(getCompactUtf8Buffer());
            return cachedCompactBrotliPrefixLoader(resultPrefixUtf8);
        },
        getSearchHaystacks(): readonly string[] {
            cachedSearchHaystacks ??= Object.freeze(
                wireTools.map((tool) => `${tool.name} ${tool.description} ${tool.annotations.title ?? ""}`.toLowerCase()),
            );
            return cachedSearchHaystacks;
        },
    });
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
        isDefaultFullList: boolean;
        cursor?: string;
        decodedCursor?: CursorPayload;
        limit?: number;
        query: string;
        compact: boolean;
    }>;

function parseRemoteMcpToolsListParams(rawParams: unknown): ParsedToolsListOptions {
    if (rawParams === undefined) {
        return { ok: true, isDefaultFullList: true, query: "", compact: false };
    }
    if (!isPlainRecord(rawParams)) {
        return { ok: false, message: "Invalid params" };
    }

    const metaContainer = isPlainRecord(rawParams._meta)
        ? rawParams._meta[REMOTE_MCP_TOOLS_LIST_META_KEY]
        : undefined;
    if (metaContainer !== undefined && !isPlainRecord(metaContainer)) {
        return { ok: false, message: "Invalid params" };
    }
    const metaOptions = metaContainer as Record<string, unknown> | undefined;

    const rawCursor = rawParams.cursor;
    if (rawCursor !== undefined && typeof rawCursor !== "string") {
        return { ok: false, message: "Invalid cursor" };
    }

    const rawLimit = rawParams.limit !== undefined ? rawParams.limit : metaOptions?.limit;
    if (
        rawLimit !== undefined
        && (typeof rawLimit !== "number" || !Number.isSafeInteger(rawLimit) || rawLimit < 1)
    ) {
        return { ok: false, message: "Invalid limit" };
    }

    const rawQuery = rawParams.query !== undefined ? rawParams.query : metaOptions?.query;
    if (rawQuery !== undefined && typeof rawQuery !== "string") {
        return { ok: false, message: "Invalid query" };
    }

    const rawCompact = rawParams.compact !== undefined ? rawParams.compact : metaOptions?.compact;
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
    const isDefaultFullList =
        rawCursor === undefined
        && rawLimit === undefined
        && effectiveQuery.length === 0
        && !effectiveCompact;

    return {
        ok: true,
        isDefaultFullList,
        ...(rawCursor === undefined ? {} : { cursor: rawCursor }),
        ...(decodedCursor === undefined ? {} : { decodedCursor }),
        ...(rawLimit === undefined ? {} : { limit: rawLimit }),
        query: effectiveQuery,
        compact: effectiveCompact,
    };
}

function filterToolJsonStringsByQuery(
    toolJsonStrings: readonly string[],
    searchHaystacks: readonly string[],
    query: string,
): readonly string[] {
    const tokens = query.toLowerCase().split(/\s+/u).filter(Boolean);
    if (tokens.length === 0) {
        return toolJsonStrings;
    }
    const matched: string[] = [];
    for (let i = 0; i < toolJsonStrings.length; i += 1) {
        const haystack = searchHaystacks[i]!;
        let allMatch = true;
        for (let t = 0; t < tokens.length; t += 1) {
            if (!haystack.includes(tokens[t]!)) {
                allMatch = false;
                break;
            }
        }
        if (allMatch) {
            matched.push(toolJsonStrings[i]!);
        }
    }
    return matched;
}

function sendEncodedToolsListReply(
    reply: FastifyReply,
    protocolVersion: McpProtocolVersion,
    encoding: RemoteMcpToolsListEncoding,
    payload: Buffer,
): FastifyReply {
    const configured = reply
        .code(200)
        .header("cache-control", "no-store")
        .header("vary", "accept-encoding")
        .header("mcp-protocol-version", protocolVersion)
        .header("content-type", "application/json; charset=utf-8");
    if (encoding === "br") {
        return configured.header("content-encoding", "br").send(payload);
    }
    if (encoding === "gzip") {
        return configured.header("content-encoding", "gzip").send(payload);
    }
    return configured.send(payload);
}

export async function sendRemoteMcpToolsListResponse(input: Readonly<{
    request: FastifyRequest;
    reply: FastifyReply;
    requestId: string | number | null;
    protocolVersion: McpProtocolVersion;
    params: unknown;
    prefixBuf: Buffer;
    catalog: RemoteMcpToolsListCatalog;
}>): Promise<FastifyReply> {
    const { request, reply, requestId, protocolVersion, params, prefixBuf, catalog } = input;
    const parsed = parseRemoteMcpToolsListParams(params);
    if (!parsed.ok) {
        return reply
            .code(200)
            .header("cache-control", "no-store")
            .header("mcp-protocol-version", protocolVersion)
            .header("content-type", "application/json; charset=utf-8")
            .send({
                jsonrpc: "2.0",
                id: requestId,
                error: {
                    code: -32602,
                    message: parsed.message,
                },
            });
    }

    const encoding = negotiateRemoteMcpToolsListEncoding(request);

    // Fast path 1: full catalog (default) or full compact catalog (no cursor/limit/query).
    if (parsed.isDefaultFullList || (parsed.cursor === undefined && parsed.limit === undefined && parsed.query.length === 0 && parsed.compact)) {
        const isCompactAll = parsed.compact && !parsed.isDefaultFullList;
        if (encoding === "br") {
            const resultPrefixUtf8 = extractResultPrefixUtf8(prefixBuf);
            const brPrefix = isCompactAll
                ? await catalog.getCompactBrotliPrefix(resultPrefixUtf8)
                : await catalog.getBrotliPrefix(resultPrefixUtf8);
            const suffixUtf8 = Buffer.from(`${JSON.stringify(requestId)}}`, "utf8");
            const suffixBr = encodeFinalUncompressedBrotliSuffix(suffixUtf8);
            const brBody = Buffer.concat([brPrefix, suffixBr], brPrefix.byteLength + suffixBr.byteLength);
            return sendEncodedToolsListReply(reply, protocolVersion, "br", brBody);
        }
        if (encoding === "gzip") {
            const gzipTail = isCompactAll ? catalog.getCompactGzipTail() : catalog.getGzipTail();
            const gzipBody = buildSingleMemberGzipResponse(prefixBuf, gzipTail);
            return sendEncodedToolsListReply(reply, protocolVersion, "gzip", gzipBody);
        }
        const toolsBuf = isCompactAll ? catalog.compactWireToolsUtf8Buffer : catalog.wireToolsUtf8Buffer;
        const body = Buffer.concat(
            [prefixBuf, toolsBuf, TOOLS_LIST_RESPONSE_SUFFIX_UTF8],
            prefixBuf.byteLength + toolsBuf.byteLength + TOOLS_LIST_RESPONSE_SUFFIX_UTF8.byteLength,
        );
        return sendEncodedToolsListReply(reply, protocolVersion, "identity", body);
    }

    // Paginated and/or query-filtered path.
    const baseToolJsonStrings = parsed.compact ? catalog.compactWireToolJsonStrings : catalog.wireToolJsonStrings;
    const matched = parsed.query.length > 0
        ? filterToolJsonStringsByQuery(baseToolJsonStrings, catalog.getSearchHaystacks(), parsed.query)
        : baseToolJsonStrings;

    const offset = parsed.decodedCursor?.o ?? 0;
    if (offset > 0 && offset >= matched.length) {
        return reply
            .code(200)
            .header("cache-control", "no-store")
            .header("mcp-protocol-version", protocolVersion)
            .header("content-type", "application/json; charset=utf-8")
            .send({
                jsonrpc: "2.0",
                id: requestId,
                error: {
                    code: -32602,
                    message: "Invalid cursor",
                },
            });
    }

    const isPaginated = parsed.cursor !== undefined || parsed.limit !== undefined;
    const pageSize = isPaginated
        ? (parsed.limit ?? parsed.decodedCursor?.l ?? DEFAULT_REMOTE_MCP_TOOLS_LIST_PAGE_SIZE)
        : matched.length;
    const pageJsonSlices = isPaginated ? matched.slice(offset, offset + pageSize) : matched;
    const nextOffset = offset + pageJsonSlices.length;
    const nextCursor = isPaginated && nextOffset < matched.length
        ? encodeToolsListCursor({
            v: 1,
            o: nextOffset,
            l: pageSize,
            ...(parsed.compact ? { c: true } : {}),
            ...(parsed.query.length > 0 ? { q: parsed.query } : {}),
        })
        : undefined;

    const pageToolsUtf8 = Buffer.from(`[${pageJsonSlices.join(",")}]`, "utf8");
    const suffixUtf8 = nextCursor === undefined
        ? TOOLS_LIST_RESPONSE_SUFFIX_UTF8
        : Buffer.from(`,"nextCursor":${JSON.stringify(nextCursor)}}}`, "utf8");
    const rawBody = Buffer.concat(
        [prefixBuf, pageToolsUtf8, suffixUtf8],
        prefixBuf.byteLength + pageToolsUtf8.byteLength + suffixUtf8.byteLength,
    );

    if (encoding === "br") {
        const brBody = brotliCompressSync(rawBody, {
            params: {
                [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
                [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
            },
        });
        return sendEncodedToolsListReply(reply, protocolVersion, "br", brBody);
    }
    if (encoding === "gzip") {
        const gzipBody = gzipSync(rawBody, { level: 6 });
        return sendEncodedToolsListReply(reply, protocolVersion, "gzip", gzipBody);
    }
    return sendEncodedToolsListReply(reply, protocolVersion, "identity", rawBody);
}
