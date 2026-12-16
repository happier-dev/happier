import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { isActionExecuteFailure, type ActionExecuteFailure, type ActionExecuteResult } from "@happier-dev/protocol/actions/actionExecutionResult";
import {
    executeSessionSectionActionV1, type SessionSectionActionIdV1, type SessionSectionFolderV1,
} from "@happier-dev/protocol/actions/sessionFolders";
import { API_TOKEN_PRESENT_USER_REFUSAL } from "@happier-dev/protocol/auth/accountApiTokenCredentialV1";
import {
    parseSessionOwnerMetadataEnvelopeV1, projectSessionOwnerCompatibilityViewV1,
} from "@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1";
import { readSessionOrganizationBatchResponseV1 } from "@happier-dev/protocol/sessions/organization/batch";
import { openSessionOrganizationDisplayEnvelopeV1 } from "@happier-dev/protocol/sessions/organization/content";
import { readSessionFolderProjectFactsV1, type SessionOrganizationFolder } from "@happier-dev/protocol/sessions/organization/folders";
import { SetWorkflowFolderAssignmentResponseV1Schema } from "@happier-dev/protocol/sessions/organization/mutations";
import { SessionOrganizationSnapshotRequestSchema } from "@happier-dev/protocol/sessions/organization/snapshot";

import { readSessionDetails } from "@/app/api/routes/session/registerSessionListingRoutes";
import { isPresentUserAuthTokenKind } from "@/app/api/utils/requirePresentUser";
import { readAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import {
    applySessionOrganizationBatch, deleteSessionOrganizationFolder, upsertSessionOrganizationFolder,
} from "@/app/session/organization/organizationMutations";
import { listProjectAccountRowsInTx } from '@/app/projects/projectAccountRowService';
import { inReadSnapshot } from '@/storage/inTx';
import { fetchSessionOrganizationSnapshot } from "@/app/session/organization/organizationQueries";

function fail(errorCode: string, error = errorCode): ActionExecuteFailure {
    return { ok: false, errorCode, error };
}

function openFolder(folder: SessionOrganizationFolder): SessionSectionFolderV1 {
    return { ...folder, displayState: folder.displayState?.status === "unavailable"
        ? { status: "locked", reason: folder.displayState.reason }
        : openSessionOrganizationDisplayEnvelopeV1({ envelope: folder.display }) };
}

function readPlainProjectMetadata(session: Readonly<{
    encryptionMode: string; metadata: string; metadataLayoutVersion?: number; ownerMetadata?: string | null;
}>): unknown {
    if (session.encryptionMode !== "plain") return null;
    try {
        const metadata: unknown = JSON.parse(session.metadata);
        if (!session.metadataLayoutVersion) return metadata;
        const owner = session.ownerMetadata ? parseSessionOwnerMetadataEnvelopeV1(session.ownerMetadata) : null;
        return owner?.t === "plain"
            ? projectSessionOwnerCompatibilityViewV1({ sharedMetadata: metadata, ownerMetadata: owner.v })
            : null;
    } catch {
        return null;
    }
}

/** Plain Home custody for the same Folder execution contract as the UI and daemon. */
export async function executeAdmittedSessionSectionAction(params: Readonly<{
    request: FastifyRequest;
    actionId: SessionSectionActionIdV1;
    input: unknown;
    signal: AbortSignal;
    archiveSession: (sessionId: string, authentication: SessionAccessAuthentication) => Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult> {
    const { request, actionId, input, signal, archiveSession } = params;
    const accountId = request.userId;
    const authentication = readSessionAccessAuthenticationFromRequest(request);
    if (actionId !== "session.folders.list" && !await isServerFeatureEnabledForHome("sessions", { request })) {
        return fail("not_found");
    }

    try {
        const result = await executeSessionSectionActionV1(actionId, input, {
            assertCurrent: () => signal.throwIfAborted(),
            allocateFolderId: () => `folder_${randomUUID().replaceAll("-", "")}`,
            archiveSession: sessionId => archiveSession(sessionId, authentication),
            readSnapshot: async requested => {
                const snapshot = await fetchSessionOrganizationSnapshot({
                    accountId, authentication, request: SessionOrganizationSnapshotRequestSchema.parse(requested),
                });
                return { folders: snapshot.folders.map(openFolder), folderAssignments: snapshot.folderAssignments };
            },
            readWorkspaceRefs: async () => {
                const result = await inReadSnapshot(tx => listProjectAccountRowsInTx(tx, { accountId, kinds: ['workspace-ref'] }));
                return result.status === 'listed' ? result.rows.flatMap(row => {
                    const value = row.content?.t === 'plain' ? row.content.v.value : null;
                    return value && 'rootPath' in value ? [value] : [];
                }) : [];
            },
            readSessionProjects: async sessionIds => {
                const [serverId, details] = await Promise.all([
                    getOrCreateServerIdentityId(),
                    readSessionDetails({
                        userId: accountId, authentication, sessionIds, accessProjectionVersion: 1,
                        includePrivateRuleProjection: false,
                        storedContentCompatibility: readAccountStoredContentCompatibilityForHttpRequest(request),
                    }),
                ]);
                return new Map([...details].flatMap(([sessionId, detail]) => {
                    if (detail.status !== "fulfilled" || detail.value.status !== 200) return [];
                    const session = detail.value.body.session;
                    return [[sessionId, readSessionFolderProjectFactsV1({
                        serverId, projectKey: session.projectKey, metadata: readPlainProjectMetadata(session),
                    })] as const];
                }));
            },
            upsertFolder: async folder => {
                const result = await upsertSessionOrganizationFolder({ accountId, request: folder });
                if ("folder" in result) return openFolder(result.folder);
                return fail(result.error === "invalid-display-envelope" ? "invalid-session-organization-folder" : result.error);
            },
            deleteFolder: folder => deleteSessionOrganizationFolder({ accountId, request: folder }),
            setAssignments: async (sessionIds, folderId) => ({
                results: await applySessionOrganizationBatch({ accountId, authentication, request: {
                    sessionIds: [...sessionIds], op: { kind: "folder", request: { folderId } },
                } }),
            }),
            setWorkflowAssignment: async (entityId, folderId) => {
                if (!isPresentUserAuthTokenKind(request.authTokenKind)) {
                    return fail("present_user_required", request.apiTokenPrincipal ? API_TOKEN_PRESENT_USER_REFUSAL : undefined);
                }
                const results = await applySessionOrganizationBatch({ accountId, authentication, request: {
                    sessionIds: [entityId], op: { kind: "folder", request: { entityKind: "workflow", folderId } },
                } });
                const entry = readSessionOrganizationBatchResponseV1([entityId], { results })?.results[0];
                if (!entry) return fail("outcome_unknown");
                if (!entry.ok) return fail(entry.error);
                const result = SetWorkflowFolderAssignmentResponseV1Schema.safeParse(entry.result);
                return result.success ? result.data : fail("outcome_unknown");
            },
        });
        return isActionExecuteFailure(result) ? result : { ok: true, result };
    } catch (error) {
        if (error === signal.reason && signal.aborted) return fail("cancelled");
        throw error;
    }
}
