import type { FastifyRequest } from "fastify";
import type { ActionExecuteResult } from "@happier-dev/protocol/actions";
import { ArtifactActionInputSchemasV1, ArtifactHeaderMetadataV1Schema, projectArtifactHeaderV1, projectArtifactListItemV1 } from "@happier-dev/protocol/artifacts/artifactActionsV1";
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, artifactActionListSelectionV1, listArtifactHeadersV1 } from "@happier-dev/protocol/artifacts/artifactListSelectionV1";
import { readPlainArtifactDetailsV1 } from "@happier-dev/protocol/artifacts/artifactRevisionDetailsV1";
import { decodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";

import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { listArtifactHeaderPageForCaller, readArtifactBatchForCaller, type ArtifactInventoryItemForCaller } from "./artifactAccessService";
import { projectArtifactHttpAuthority } from "./artifactHttpRead";
import { encodeArtifactListCursor, parseArtifactListCursor } from "./artifactListCursor";

function projectHeader(row: ArtifactInventoryItemForCaller & { storedSizeBytes?: number }) {
    const stored = "header" in row && row.encryptionMode === "plain" ? decodePlainArtifactStoredContent(row.header) : null;
    const header = ArtifactHeaderMetadataV1Schema.safeParse(stored);
    const { ownerAccountId: _accountId, owner: _owner, canManageGrants: _manage, canDelete: _delete, ...inventory } = row;
    return projectArtifactHeaderV1({ ...inventory, ...projectArtifactHttpAuthority(row), artifactId: row.id, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
        header: header.success ? header.data : {},
        ...(header.success ? {} : { availability: { kind: "locked", reason: "encryption_material_unavailable" } }),
    });
}

/** Without a key the Home reads the version details of plain documents only. */
function openDetails(row: ArtifactInventoryItemForCaller) {
    if (row.encryptionMode !== "plain" || !("provenance" in row)) return {};
    return readPlainArtifactDetailsV1({ artifactId: row.id, bodyVersion: row.bodyVersion, provenance: row.provenance });
}

export async function listHomeActionArtifacts(request: FastifyRequest, rawInput: unknown, accountMode: "plain" | "e2ee" | undefined, signal?: AbortSignal): Promise<ActionExecuteResult> {
    const input = ArtifactActionInputSchemasV1["artifact.list"].parse(rawInput);
    if (input.returned !== undefined) {
        return { ok: false, errorCode: "client_required",
            error: "Use a signed-in app or CLI to list the documents and files returned for the chosen leads." };
    }
    if (accountMode !== "plain" && input.projectKey !== undefined) {
        return { ok: false, errorCode: "client_required",
            error: "Use a signed-in app or CLI to list documents in the chosen Project." };
    }
    const actorAccountId = request.userId;
    const credential = readSessionAccessAuthenticationFromRequest(request);
    if (input.artifactIds !== undefined) {
        const rows = await readArtifactBatchForCaller({ actorAccountId, artifactIds: input.artifactIds, projection: "headers", authentication: credential });
        return { ok: true, result: { items: rows.flatMap(row => row.read.ok ? [projectArtifactListItemV1({ ...projectHeader(row.read.artifact), ...openDetails(row.read.artifact) })] : []) } };
    }
    if (input.cursor && !parseArtifactListCursor(input.cursor)) {
        return { ok: false, errorCode: "invalid_parameters", error: "invalid_parameters" };
    }
    const page = await listArtifactHeadersV1({
        options: artifactActionListSelectionV1({ ...input, signal }),
        encodeCursor: item => encodeArtifactListCursor(item.updatedAt, item.artifactId),
        readPage: async (options = {}) => {
            const { cursor, limit = ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, indexedKinds, kinds, coarseKind,
                includeStoredSize, includeProvenance, signal, ...selection } = options;
            signal?.throwIfAborted();
            const page = await listArtifactHeaderPageForCaller({ ...selection, actorAccountId, limit,
                cursor: parseArtifactListCursor(cursor), kinds: indexedKinds ?? kinds, kind: coarseKind,
                authentication: readTeamOperationAuthenticationFromRequest(request), credential, includeStoredSize,
            });
            signal?.throwIfAborted();
            const last = page.items.length === limit ? page.items.at(-1) : undefined;
            return { items: page.items.map(row => ({ ...projectHeader(row), ...(includeProvenance ? openDetails(row) : {}) })), kindCoverage: page.coverage, hasUnclassified: page.hasUnclassified,
                ...(last ? { nextCursor: encodeArtifactListCursor(last.updatedAt.getTime(), last.id) } : {}),
            };
        },
    });
    return { ok: true, result: { items: page.items.map(item => projectArtifactListItemV1(item)), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) } };
}
