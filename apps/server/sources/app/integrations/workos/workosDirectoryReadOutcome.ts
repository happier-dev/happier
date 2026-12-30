import { z } from "zod/mini";

import { parseDirectoryRetryAfterMs, readUpstreamResponseHeader } from "@/app/teams/directory/directorySourceProjection";

export const WorkosDirectoryPageProblemSchema = z.union([
    z.strictObject({ ok: z.literal(true), sourceDeleted: z.literal(true) }),
    z.strictObject({
        ok: z.literal(false),
        code: z.literal("directory_sync_rate_limited"),
        retryAfterMs: z.optional(z.int().check(z.minimum(0))),
    }),
    z.strictObject({
        ok: z.literal(false),
        code: z.enum([
            "directory_cursor_expired",
            "directory_source_identity_mismatch",
            "directory_source_permission_lost",
            "directory_snapshot_incomplete",
            "directory_sync_unavailable",
        ]),
    }),
]);

type WorkosDirectoryPageProblem = z.output<typeof WorkosDirectoryPageProblemSchema>;

export class WorkosDirectoryPageError extends Error {
    constructor(readonly outcome: WorkosDirectoryPageProblem) {
        super(outcome.ok ? "directory_source_deleted" : outcome.code);
    }
}

function readHttpStatus(error: unknown): number | null {
    if (typeof error !== "object" || error === null) return null;
    if ("status" in error && typeof error.status === "number") return error.status;
    if ("statusCode" in error && typeof error.statusCode === "number") return error.statusCode;
    if ("response" in error && typeof error.response === "object" && error.response !== null) {
        const response = error.response;
        if ("status" in response && typeof response.status === "number") return response.status;
    }
    return null;
}

function readWorkosRetryAfterSeconds(error: unknown): unknown {
    return typeof error === "object" && error !== null && "retryAfter" in error
        ? error.retryAfter
        : undefined;
}

export function mapWorkosDirectoryRequestError(
    error: unknown,
    scope: "directory" | "group" | "events",
): WorkosDirectoryPageProblem {
    if (error instanceof WorkosDirectoryPageError) return error.outcome;
    const status = readHttpStatus(error);
    switch (status) {
        case 401:
        case 403:
            return { ok: false, code: "directory_source_permission_lost" };
        case 404:
            return scope === "directory"
                ? { ok: true, sourceDeleted: true }
                : { ok: false, code: "directory_source_identity_mismatch" };
        case 400:
        case 422:
            // These statuses on Events mean the stored bookmark or retention boundary is unusable.
            return { ok: false, code: scope === "events" ? "directory_cursor_expired" : "directory_snapshot_incomplete" };
        case 429: {
            // WorkOS' SDK parses `Retry-After` into
            // `RateLimitExceededException.retryAfter` (seconds) and builds no
            // `response` object at all, so the shared header reader finds
            // nothing on it. Read the SDK's own field first and keep the header
            // reader as the fallback for a raw transport error.
            const retryAfterMs = parseDirectoryRetryAfterMs(readWorkosRetryAfterSeconds(error))
                ?? parseDirectoryRetryAfterMs(readUpstreamResponseHeader(error, "retry-after"));
            return {
                ok: false,
                code: "directory_sync_rate_limited",
                ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
            };
        }
        default:
            return status === null || status === 408 || status >= 500
                ? { ok: false, code: "directory_sync_unavailable" }
                : { ok: false, code: "directory_snapshot_incomplete" };
    }
}
