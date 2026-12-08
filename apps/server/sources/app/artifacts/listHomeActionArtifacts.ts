import type { FastifyRequest } from "fastify";
import type { ActionExecuteResult } from "@happier-dev/protocol/actions";
import { ArtifactActionInputSchemasV1, ArtifactHeaderMetadataV1Schema, projectArtifactHeaderV1 } from "@happier-dev/protocol/artifacts/artifactActionsV1";
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, artifactActionListSelectionV1, listArtifactHeadersV1 } from "@happier-dev/protocol/artifacts/artifactListSelectionV1";
import { decodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";

import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { listArtifactHeaderPageForCaller, readArtifactBatchForCaller, type ArtifactInventoryItemForCaller } from "./artifactAccessService";
import { encodeArtifactListCursor, parseArtifactListCursor } from "./artifactListCursor";

function projectHeader(row: ArtifactInventoryItemForCaller & { storedSizeBytes?: number }) {
    const stored = "header" in row && row.encryptionMode === "plain" ? decodePlainArtifactStoredContent(row.header) : null;
    const header = ArtifactHeaderMetadataV1Schema.safeParse(stored);
    return projectArtifactHeaderV1({ ...row, artifactId: row.id, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
        header: header.success ? header.data : {},
        ...(header.success ? {} : { availability: { kind: "locked", reason: "encryption_material_unavailable" } }),
    });
}

export async function listHomeActionArtifacts(request: FastifyRequest, rawInput: unknown, signal?: AbortSignal): Promise<ActionExecuteResult> {
    const input = ArtifactActionInputSchemasV1["artifact.list"].parse(rawInput);
    const actorAccountId = request.userId;
    if (input.artifactIds !== undefined) {
        const rows = await readArtifactBatchForCaller({ actorAccountId, artifactIds: input.artifactIds, projection: "headers" });
        return { ok: true, result: { items: rows.flatMap(row => row.read.ok ? [projectHeader(row.read.artifact)] : []) } };
    }
    if (input.cursor && !parseArtifactListCursor(input.cursor)) {
        return { ok: false, errorCode: "invalid_parameters", error: "invalid_parameters" };
    }
    const page = await listArtifactHeadersV1({
        options: artifactActionListSelectionV1({ ...input, signal }),
        encodeCursor: item => encodeArtifactListCursor(item.updatedAt, item.artifactId),
        readPage: async (options = {}) => {
            const { cursor, limit = ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, indexedKinds, kinds, coarseKind,
                includeStoredSize, signal, ...selection } = options;
            signal?.throwIfAborted();
            const page = await listArtifactHeaderPageForCaller({ ...selection, actorAccountId, limit,
                cursor: parseArtifactListCursor(cursor), kinds: indexedKinds ?? kinds, kind: coarseKind,
                authentication: readTeamOperationAuthenticationFromRequest(request), includeStoredSize,
            });
            signal?.throwIfAborted();
            const last = page.items.length === limit ? page.items.at(-1) : undefined;
            return { items: page.items.map(projectHeader), kindCoverage: page.coverage, hasUnclassified: page.hasUnclassified,
                ...(last ? { nextCursor: encodeArtifactListCursor(last.updatedAt.getTime(), last.id) } : {}),
            };
        },
    });
    return { ok: true, result: { items: page.items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) } };
}
