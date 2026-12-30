import type { Prisma } from '@prisma/client';
import { defaultArtifactPublicShareCommentModeV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { db } from "@/storage/db";
import { resolveSessionAccessForOperation } from "@/app/session/access/sessionAccess";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { eventRouter, buildPublicShareCreatedUpdate, buildPublicShareUpdatedUpdate, buildPublicShareDeletedUpdate, } from "@/app/events/eventRouter";
import { createHash, timingSafeEqual, randomUUID } from "crypto";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { readMissingStoredContentPublicLinkPrerequisites } from "./storedContentPublicShareOrigin";
import { createLocalServicePublicRateLimitChecker } from "@/app/local/services/public/rateLimits";
import { readLocalServicesFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { artifactVisibleWhere } from "@/app/artifacts/artifactClassification";
import { updateArtifactTx } from "@/app/artifacts/artifactWriteService";
import { openArtifactStoredContentBytes, openArtifactStoredContentPair } from "@/app/artifacts/artifactStoredContent";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { beforeAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import { acquireArtifactPublicationLocksInTx } from "@/app/artifacts/artifactAccessService";
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { tryParseEncryptedDataKeyV0 } from "@/app/api/routes/share/encryptedDataKeyValidation";
import { SESSION_TRANSCRIPT_NOT_SHAREABLE_V1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { isSessionTranscriptShareable, SESSION_TRANSCRIPT_PUBLICATION_SELECT, } from "@/app/session/sessionTranscriptPublicationPolicy";
import { isSessionMetadataPrivacyUpgradeRequiredError, projectSessionMetadataForRecipient, readSessionMetadataOwnerAccountMode, } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1,
    type PublicShareCommentSettingsV1, type PublicShareReviewKeyMaterialV1, type WorkflowPublicShareCopyMutationV1,
} from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, decodeArtifactKindV1, isDesignArtifactKindV1, isWorkflowPublicationHeaderV1, isWorkflowPublicShareKindAllowedV1,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, WORKFLOW_PUBLICATION_INDEXED_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import * as privacyKit from "privacy-kit";
import { enforceSessionPublicLinkExternalSharingPolicyInTx, type SessionExternalSharingPolicyError } from "@/app/session/access/sessionAccessExternalSharingPolicy";
import { isPublicSessionShareActive } from "@/app/share/publicSessionSharePublication";
import { removeUnsafeSessionFollowEdgesForAccessChangeInTx } from "@/app/session/follow/sessionFollowEdgeService";
import { removeUnsafeSessionManagerEdgesForAccessChangeInTx } from "@/app/session/follow/sessionManagerService";
import { readHomeConfigEnvInTx } from "@/app/home/settings/homeSettings";
import { bindEncryptedArtifactReviewInTx, prepareEncryptedArtifactReviewInTx, readOwnedArtifactReviewShareForUpdateInTx, readArtifactPublicReviewSettings } from './publicArtifactReview';
import { readHomeConfigEnvOrigin } from "@/app/home/settings/homeConfigOverlay";
function equalBytes(left: Uint8Array | null, right: Uint8Array | null): boolean {
    if (left === null || right === null)
        return left === right;
    return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}
function equalDates(left: Date | null, right: Date | null): boolean {
    if (left === null || right === null)
        return left === right;
    return left.getTime() === right.getTime();
}
function publicShareMaterialRotates(existing: ShareRow | null, hash: Uint8Array | null, keyDerivation: string): boolean {
    return hash !== null && (!existing || !equalBytes(hash, existing.tokenHash) || existing.keyDerivation !== keyDerivation);
}
class SessionPublicSharePolicyChangedError extends Error {
    constructor(readonly policyError: SessionExternalSharingPolicyError) {
        super(policyError);
        this.name = "SessionPublicSharePolicyChangedError";
    }
}
export async function deleteSessionPublicShare(input: Pick<SessionPublicShareWrite, "userId" | "sessionId" | "authentication">) {
    const { userId, sessionId, authentication } = input;
    // Only owner can delete public share
    const admission = await resolveSessionAccessForOperation(db, {
        accountId: userId,
        sessionId,
        authentication,
        capability: "managePublicLink",
    });
    if (admission.status !== "allowed" || !admission.access.capabilities.managePublicLink) {
        return { type: 'forbidden' as const };
    }
    const result = await inTx(async (tx) => {
        await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [userId]);
        const deleted = await tx.publicSessionShare.deleteMany({
            where: { sessionId }
        });
        if (deleted.count === 0) {
            return { type: "not-found" as const };
        }
        const shareCursor = await markAccountChanged(tx, { accountId: userId, kind: 'share', entityId: sessionId });
        const sessionCursor = await markAccountChanged(tx, { accountId: userId, kind: 'session', entityId: sessionId });
        afterTx(tx, () => {
            const cursor = Math.max(shareCursor.resolveCursor(), sessionCursor.resolveCursor());
            const updatePayload = buildPublicShareDeletedUpdate(sessionId, cursor, randomKeyNaked(12));
            eventRouter.emitUpdate({
                userId: userId,
                payload: updatePayload,
                recipientFilter: { type: 'all-interested-in-session', sessionId }
            });
        });
        return { type: "ok" as const };
    }, { isolationLevel: "ReadCommitted" });
    return result;
}
export type SessionPublicShareWrite = Readonly<{
    userId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
    lookupId?: string;
    keyDerivation?: "fragment_v1";
    encryptedDataKey?: string;
    expiresAt?: number;
    maxUses?: number;
    isConsentRequired?: boolean;
    networkOff?: boolean;
    /** The operation's effective Home snapshot, also used by its response projection. */
    configEnv?: NodeJS.ProcessEnv;
}>;
export async function writeSessionPublicShare(input: SessionPublicShareWrite) {
    const { userId, sessionId, authentication, encryptedDataKey, expiresAt, maxUses, isConsentRequired, networkOff } = input;
    const token = input.lookupId;
    // Only owner can create public shares
    const admission = await resolveSessionAccessForOperation(db, {
        accountId: userId,
        sessionId,
        authentication,
        capability: "managePublicLink",
    });
    if (admission.status !== "allowed" || !admission.access.capabilities.managePublicLink) {
        return { type: 'forbidden' as const };
    }
    const result = await inTx(async (tx) => {
        await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [userId]);
        const session = await tx.session.findUnique({
            where: { id: sessionId },
            select: withSessionContentSelect({
                id: true,
                encryptionMode: true,
                runtimeMachineTarget: true,
                metadata: true,
                metadataVersion: true,
                metadataLayoutVersion: true,
                ownerMetadata: true,
                agentState: true,
                agentStateVersion: true,
                primaryTeamId: true,
                ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
            }),
        }).then(decodeSessionStoredContent);
        if (!session) {
            return { type: 'error' as const, error: 'session not found' as const };
        }
        if (!isSessionTranscriptShareable(session)) {
            return {
                type: 'publication-error' as const,
                error: "Session transcript is not shareable" as const,
                code: SESSION_TRANSCRIPT_NOT_SHAREABLE_V1,
            };
        }
        try {
            const ownerAccountMode = session.metadataLayoutVersion
                === SESSION_METADATA_LAYOUT_VERSION_V1
                ? await readSessionMetadataOwnerAccountMode(tx, session.accountId)
                : undefined;
            projectSessionMetadataForRecipient({
                session,
                recipient: {
                    type: "shared",
                    accountId: null,
                    ownerAccountMode,
                },
            });
        }
        catch (error) {
            if (isSessionMetadataPrivacyUpgradeRequiredError(error)) {
                return { type: "privacy-error" as const };
            }
            throw error;
        }
        if (session.encryptionMode !== "plain" && session.encryptionMode !== "e2ee") return { type: "error" as const, error: "session_content_encryption_mismatch" as const };
        const sessionEncryptionMode = session.encryptionMode;
        const existing = await tx.publicSessionShare.findUnique({
            where: { sessionId }
        });
        const nextExpiresAt = expiresAt === undefined ? null : new Date(expiresAt);
        const suppliedTokenHash = typeof token === 'string' && token.length > 0
            ? createHash('sha256').update(token, 'utf8').digest()
            : null;
        const nextKeyDerivation = input.lookupId ? "fragment_v1" : existing?.keyDerivation ?? "fragment_v1";
        const shouldRotateToken = publicShareMaterialRotates(existing, suppliedTokenHash, nextKeyDerivation);
        const policyInput = {
            actorAccountId: userId,
            primaryTeamId: session.primaryTeamId,
            previous: existing,
            next: {
                expiresAt: nextExpiresAt,
                maxUses: maxUses ?? null,
                rotatesToken: shouldRotateToken,
            },
            authentication,
        };
        const externalPolicyError = await enforceSessionPublicLinkExternalSharingPolicyInTx(tx, policyInput);
        if (externalPolicyError) {
            return { type: "external-sharing-error" as const, error: externalPolicyError };
        }
        const written = await persistStoredContentPublicShare(tx, {
            subject: { kind: "session", id: sessionId }, userId, existing,
            mode: sessionEncryptionMode, material: token,
            keyDerivation: nextKeyDerivation,
            encryptedDataKey, expiresAt, maxUses, isConsentRequired, networkOff,
            configEnv: input.configEnv,
        });
        if (written.type !== "ok")
            return written;
        const { publicShare, changed } = written;
        const isUpdate = !!existing;
        if (!changed) {
            return { type: 'ok' as const, publicShare };
        }
        // Team policy writers do not share the Session resource fence. Reuse
        // the policy owner after terminal Account locking, rolling back this
        // mutation if a policy commit invalidated its original admission.
        beforeAccountChangePublication(tx, [userId], async client => {
            const error = await enforceSessionPublicLinkExternalSharingPolicyInTx(client, policyInput);
            if (error) throw new SessionPublicSharePolicyChangedError(error);
        });
        if (isPublicSessionShareActive(publicShare)) {
            await removeUnsafeSessionFollowEdgesForAccessChangeInTx(tx, { sessionId });
            await removeUnsafeSessionManagerEdgesForAccessChangeInTx(tx, { sessionId });
        }
        const shareCursor = await markAccountChanged(tx, { accountId: userId, kind: 'share', entityId: sessionId });
        const sessionCursor = await markAccountChanged(tx, { accountId: userId, kind: 'session', entityId: sessionId });
        afterTx(tx, () => {
            const cursor = Math.max(shareCursor.resolveCursor(), sessionCursor.resolveCursor());
            const updatePayload = isUpdate
                ? buildPublicShareUpdatedUpdate({ ...publicShare, sessionId }, cursor, randomKeyNaked(12))
                : buildPublicShareCreatedUpdate({ ...publicShare, sessionId, token: token! }, cursor, randomKeyNaked(12));
            eventRouter.emitUpdate({
                userId: userId,
                payload: updatePayload,
                recipientFilter: { type: 'all-interested-in-session', sessionId }
            });
        });
        return { type: 'ok' as const, publicShare };
    }, { isolationLevel: "ReadCommitted" }).catch((error: unknown) => {
        if (error instanceof SessionPublicSharePolicyChangedError) {
            return { type: "external-sharing-error" as const, error: error.policyError };
        }
        throw error;
    });
    return result;
}
type ShareRow = NonNullable<Awaited<ReturnType<typeof db.publicSessionShare.findUnique>>>;
export const STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT = {
    id: true,
    sessionId: true,
    artifactId: true,
    expiresAt: true,
    maxUses: true,
    useCount: true,
    isConsentRequired: true,
    networkOff: true,
    createdAt: true,
    updatedAt: true,
    keyDerivation: true,
    commentMode: true,
    commentVisibility: true,
} as const satisfies Prisma.PublicSessionShareSelect;
export const MANAGED_STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT = {
    ...STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT,
    tokenHash: true,
} as const satisfies Prisma.PublicSessionShareSelect;
export type StoredContentPublicShareProjectionRow = Prisma.PublicSessionShareGetPayload<{
    select: typeof STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT;
}>;
export type StoredContentPublicShareSubject = Readonly<{
    kind: "session" | "artifact";
    id: string;
}>;
export function projectStoredContentPublicShare(row: StoredContentPublicShareProjectionRow) {
    return { id: row.id, subject: row.sessionId ? { kind: "session" as const, id: row.sessionId } : { kind: "artifact" as const, id: row.artifactId! },
        expiresAt: row.expiresAt?.getTime() ?? null, maxUses: row.maxUses, useCount: row.useCount,
        isConsentRequired: row.isConsentRequired, networkOff: row.networkOff, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
        keyDerivation: row.keyDerivation, ...(row.artifactId !== null ? readArtifactPublicReviewSettings(row) : {}) };
}
/** The owner can compare addresses without receiving the lookup material. */
export function projectManagedStoredContentPublicShare(row: Prisma.PublicSessionShareGetPayload<{
    select: typeof MANAGED_STORED_CONTENT_PUBLIC_SHARE_PROJECTION_SELECT;
}>) {
    return { ...projectStoredContentPublicShare(row), ...(row.artifactId !== null ? {
        addressRevision: createHash('sha256').update('happier-public-link-address-v1\0').update(row.tokenHash).digest('base64url'),
    } : {}) };
}
async function persistStoredContentPublicShare(tx: Tx, input: Readonly<{
    subject: StoredContentPublicShareSubject;
    userId: string;
    existing: ShareRow | null;
    mode: "plain" | "e2ee";
    material?: string;
    keyDerivation: string;
    encryptedDataKey?: string;
    expiresAt?: number;
    maxUses?: number;
    isConsentRequired?: boolean;
    networkOff?: boolean;
    configEnv?: NodeJS.ProcessEnv;
    reviewSettings?: Required<PublicShareCommentSettingsV1>;
    cloudDesignSourceHasContentKey?: boolean;
    workflowSourceArtifactId?: string;
}>) {
    const { existing } = input;
    const id = existing?.id ?? randomUUID();
    const hash = input.material ? createHash("sha256").update(input.material, "utf8").digest() : null;
    const rotates = publicShareMaterialRotates(existing, hash, input.keyDerivation);
    if (!existing && !hash)
        return { type: "error" as const, error: "lookupId required" as const };
    if ((!existing || rotates) && input.keyDerivation !== "fragment_v1")
        return { type: "error" as const, error: "lookupId required" as const };
    const artifactId = input.subject.kind === 'artifact' ? input.subject.id : null;
    const configEnv = input.configEnv ?? await readHomeConfigEnvInTx(tx);
    if (input.keyDerivation === "fragment_v1") {
        const missingPrerequisites = readMissingStoredContentPublicLinkPrerequisites(configEnv, artifactId ?? id);
        if (missingPrerequisites.length > 0)
            return { type: "error" as const, error: "public_share_isolation_unavailable" as const, missingPrerequisites };
    }
    if (input.mode === "e2ee" && (!existing || rotates) && !input.encryptedDataKey) {
        return { type: "error" as const, error: "encryptedDataKey required" as const };
    }
    let encryptedDataKey = input.mode === "plain" ? null : existing?.encryptedDataKey ?? null;
    if (input.mode === "e2ee" && input.encryptedDataKey !== undefined) {
        const parsed = tryParseEncryptedDataKeyV0(input.encryptedDataKey);
        if (parsed.type === "error")
            return parsed;
        encryptedDataKey = parsed.encryptedDataKey;
    }
    if (input.mode === "e2ee" && encryptedDataKey === null)
        return { type: "error" as const, error: "encryptedDataKey required" as const };
    if (input.mode === "e2ee" && existing && input.keyDerivation !== "fragment_v1" && !equalBytes(encryptedDataKey, existing.encryptedDataKey))
        return { type: "error" as const, error: "lookupId required" as const };
    const expiresAt = input.expiresAt === undefined ? null : new Date(input.expiresAt);
    const maxUses = input.maxUses ?? null;
    const isConsentRequired = input.isConsentRequired ?? false;
    const networkOff = input.networkOff ?? false;
    const reviewChanged = input.reviewSettings !== undefined && existing !== null
        && (input.reviewSettings.commentMode !== existing.commentMode || input.reviewSettings.commentVisibility !== existing.commentVisibility);
    const changed = !existing || rotates || reviewChanged
        || (input.workflowSourceArtifactId !== undefined && existing.workflowSourceArtifactId !== input.workflowSourceArtifactId) || !equalBytes(encryptedDataKey, existing.encryptedDataKey)
        || !equalDates(expiresAt, existing.expiresAt) || maxUses !== existing.maxUses || isConsentRequired !== existing.isConsentRequired || networkOff !== (existing.networkOff ?? false);
    if (!changed && existing)
        return { type: "ok" as const, publicShare: existing, changed: false };
    const data = { encryptedDataKey, expiresAt, maxUses, isConsentRequired, networkOff, keyDerivation: input.keyDerivation,
        ...input.reviewSettings,
        ...(input.workflowSourceArtifactId === undefined ? {} : { workflowSourceArtifactId: input.workflowSourceArtifactId }),
        ...(rotates ? { tokenHash: hash!, useCount: 0 } : {}) };
    if (existing && rotates && input.subject.kind === 'artifact') {
        await tx.publicShareGuestGrant.deleteMany({ where: { publicShareId: id } });
    }
    const publicShare = existing ? await tx.publicSessionShare.update({ where: { id }, data })
        : await tx.publicSessionShare.create({ data: { ...data, id, createdByUserId: input.userId, tokenHash: hash!,
                cloudDesignSourceHasContentKey: input.cloudDesignSourceHasContentKey,
                ...(input.subject.kind === "session" ? { sessionId: input.subject.id } : { artifactId: input.subject.id }) } });
    return { type: "ok" as const, publicShare, changed: true };
}
const publicRateLimiters = new WeakMap<NodeJS.ProcessEnv, {
    configuration: string;
    checker: ReturnType<typeof createLocalServicePublicRateLimitChecker>;
}>();
function storedContentPublicRateLimiter(env: NodeJS.ProcessEnv) {
    const dependency = readLocalServicesFeatureEnv(env).publicRateLimitDependency;
    const configuration = JSON.stringify(dependency);
    // Request snapshots are fresh objects; the deployment base owns the limiter lifetime.
    const owner = readHomeConfigEnvOrigin(env)?.base ?? env;
    const previous = publicRateLimiters.get(owner);
    if (previous?.configuration === configuration)
        return previous.checker;
    const checker = createLocalServicePublicRateLimitChecker(dependency);
    publicRateLimiters.set(owner, { configuration, checker });
    return checker;
}
export function checkStoredContentPublicShareRateLimit(shareId: string, clientKey: string, env: NodeJS.ProcessEnv = process.env): "allowed" | "limited" | "unavailable" {
    const checker = storedContentPublicRateLimiter(env);
    if (!checker)
        return "unavailable";
    return checker({ exposure: { exposureId: shareId, rateLimitProfileId: "stored-content" }, clientKey, nowMs: Date.now() }) ? "allowed" : "limited";
}
type ArtifactPublicShareWrite = Omit<SessionPublicShareWrite, "sessionId"> & {
    artifactId: string; reviewKeys?: PublicShareReviewKeyMaterialV1; useReviewDefaults?: true;
    workflowCopyMutation?: WorkflowPublicShareCopyMutationV1;
    workflowSourceArtifactId?: string;
} & PublicShareCommentSettingsV1;

class WorkflowCopyWriteRefused extends Error {}

export async function writeArtifactPublicShare(input: ArtifactPublicShareWrite) {
    try {
        return await writeArtifactPublicShareTransaction(input);
    } catch (error) {
        if (error instanceof WorkflowCopyWriteRefused) return { type: 'workflow-copy-error' as const, error: error.message };
        throw error;
    }
}

function writeArtifactPublicShareTransaction(input: ArtifactPublicShareWrite) {
    return inTx(async (tx) => {
        const { workflowSourceArtifactId } = input;
        if (workflowSourceArtifactId === input.artifactId)
            return { type: 'forbidden' as const };
        await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.userId], {
            relatedArtifactId: workflowSourceArtifactId, admittingKindWrite: input.workflowCopyMutation !== undefined,
        });
        const artifact = await tx.artifact.findFirst({
            where: { id: input.artifactId, accountId: input.userId, ...artifactVisibleWhere },
            select: {
                id: true,
                accountId: true,
                kind: true,
                dataEncryptionKey: true,
                header: true,
                body: true,
                account: { select: { encryptionMode: true } },
            },
        });
        if (!artifact?.account)
            return { type: "forbidden" as const };
        const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(artifact.account);
        if (mode.status !== "ready") {
            return { type: "error" as const, error: "account_content_encryption_mismatch" as const };
        }
        const opened = openArtifactStoredContentPair({ ...artifact, accountId: input.userId, artifactId: artifact.id, mode: mode.mode });
        if (!opened) {
            return { type: "error" as const, error: "account_content_encryption_mismatch" as const };
        }
        const indexedKind = decodeArtifactKindV1(artifact.kind).kindHint;
        const mutation = input.workflowCopyMutation;
        const workflowPublication = indexedKind === WORKFLOW_PUBLICATION_INDEXED_KIND_V1;
        const header = mode.mode === "plain" ? decodePlainArtifactStoredContent(opened.header) : undefined;
        const shareKind = mode.mode === "e2ee" || indexedKind === WORKFLOW_PUBLICATION_INDEXED_KIND_V1 ? indexedKind
            : header && typeof header === "object" && !Array.isArray(header) && "kind" in header ? header.kind : undefined;
        // A Design preview is frozen by the stored marker at write admission.
        // Plaintext headers alone cannot establish that the writer will freeze this row.
        if (((isDesignArtifactKindV1(indexedKind) || isDesignArtifactKindV1(shareKind)) && shareKind !== indexedKind)
            || !isWorkflowPublicShareKindAllowedV1(indexedKind, header)
            || !getArtifactKindPolicyV1(shareKind).publicLinkAllowed) {
            return { type: "error" as const, error: "artifact_kind_not_shareable" as const };
        }
        if ((workflowPublication && workflowSourceArtifactId === undefined)
            || (workflowSourceArtifactId !== undefined && !workflowPublication && indexedKind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1)
            || (mutation && !workflowPublication)) return { type: 'forbidden' as const };
        const existing = await tx.publicSessionShare.findUnique({ where: { artifactId: artifact.id } });
        if (existing?.cloudDesignSourceHasContentKey != null
            || (workflowSourceArtifactId !== undefined && existing?.workflowSourceArtifactId != null
                && existing.workflowSourceArtifactId !== workflowSourceArtifactId))
            return { type: 'forbidden' as const };
        if (workflowSourceArtifactId !== undefined) {
            const source = await tx.artifact.findFirst({
                where: { id: workflowSourceArtifactId, accountId: input.userId, ...artifactVisibleWhere },
                select: { id: true, accountId: true, dataEncryptionKey: true, kind: true, header: true },
            });
            if (!source) return { type: 'forbidden' as const };
            const sourceKind = decodeArtifactKindV1(source.kind).kindHint;
            // The existing source column also links a frozen Design preview to its stored Work.
            if (!workflowPublication) {
                if (sourceKind !== DESIGN_WORK_ARTIFACT_KIND_V1) return { type: 'forbidden' as const };
            } else if (sourceKind == null && mode.mode === 'plain') {
                // The keyholding host recognizes unclassified E2EE Workflows. Home can open unclassified plain headers.
                const openedSource = openArtifactStoredContentBytes({ ...source, accountId: input.userId, artifactId: source.id, mode: mode.mode, field: 'header', content: source.header });
                const sourceHeader = openedSource ? decodePlainArtifactStoredContent(openedSource) : undefined;
                if (!sourceHeader || typeof sourceHeader !== 'object' || Array.isArray(sourceHeader)
                    || !('kind' in sourceHeader) || sourceHeader.kind !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1
                    || isWorkflowPublicationHeaderV1(sourceHeader)) return { type: 'forbidden' as const };
            } else if (sourceKind != null && sourceKind !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1) {
                return { type: 'forbidden' as const };
            }
        }
        const share = await writeAdmittedArtifactPublicShareInTx(tx, input, {
            mode: mode.mode, shareKind: workflowPublication ? WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 : shareKind, existing,
            workflowSourceArtifactId,
        });
        if (!mutation || share.type !== 'ok') return share;
        const updated = await updateArtifactTx(tx, {
            actorUserId: input.userId, artifactId: artifact.id, authentication: input.authentication,
            kind: artifact.kind ?? undefined,
            header: { bytes: privacyKit.decodeBase64(mutation.header), expectedVersion: mutation.expectedHeaderVersion },
            body: { bytes: privacyKit.decodeBase64(mutation.body), expectedVersion: mutation.expectedBodyVersion },
            provenance: mutation.provenance == null ? undefined : privacyKit.decodeBase64(mutation.provenance),
            provenanceDataEncryptionKey: mutation.provenanceDataEncryptionKey == null ? undefined : privacyKit.decodeBase64(mutation.provenanceDataEncryptionKey),
            expectedOwnerContentPublicKeyFingerprint: mutation.expectedOwnerContentPublicKeyFingerprint,
        });
        // If the copy is stale or refused, roll back the bearer and review changes too.
        if (!updated.ok) throw new WorkflowCopyWriteRefused(updated.error === 'version-mismatch' ? 'version_mismatch' : updated.error);
        if (!updated.header || !updated.body) throw new Error('Workflow copy update did not acknowledge both versions');
        return { ...share, workflowCopyRevision: { headerVersion: updated.header.version, bodyVersion: updated.body.version } };
    }, { isolationLevel: "ReadCommitted" });
}

/** Completes publication of a new, already admitted, encrypted Cloud Design Artifact. */
export async function writeNewCloudDesignPublicShareInTx(tx: Tx, input: ArtifactPublicShareWrite & {
    cloudDesignSourceHasContentKey: boolean;
}) {
    return await writeAdmittedArtifactPublicShareInTx(tx, input, {
        mode: 'e2ee', shareKind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, existing: null,
        cloudDesignSourceHasContentKey: input.cloudDesignSourceHasContentKey,
    });
}

async function writeAdmittedArtifactPublicShareInTx(tx: Tx, input: ArtifactPublicShareWrite, admitted: Readonly<{
    mode: 'plain' | 'e2ee'; shareKind: unknown; existing: ShareRow | null; cloudDesignSourceHasContentKey?: boolean;
    workflowSourceArtifactId?: string;
}>) {
    const { mode, shareKind, existing, cloudDesignSourceHasContentKey, workflowSourceArtifactId } = admitted;
    const rotates = !!input.lookupId && publicShareMaterialRotates(existing, createHash('sha256').update(input.lookupId).digest(), 'fragment_v1');
    const existingSettings = existing ? readArtifactPublicReviewSettings(existing) : null;
    const commentMode = input.commentMode ?? existingSettings?.commentMode
        ?? (mode === 'plain' || input.reviewKeys || input.useReviewDefaults ? defaultArtifactPublicShareCommentModeV1(shareKind) : 'off');
    // Keep supplied review keys while comments are Off so the owner can enable them later.
    const needsReview = mode === 'e2ee' && (commentMode !== 'off' || input.reviewKeys !== undefined)
        && (rotates || !existing?.reviewDiscussionId || !existing.sealedDiscussionKey);
    const review = needsReview && input.reviewKeys
        ? await prepareEncryptedArtifactReviewInTx(tx, { accountId: input.userId, authentication: input.authentication, keys: input.reviewKeys })
        : null;
    if (needsReview && !review) return { type: 'error' as const,
        error: input.reviewKeys ? 'public_share_invalid_review_key' as const : 'public_share_review_key_required' as const };
    const result = await persistStoredContentPublicShare(tx, { ...input, subject: { kind: "artifact", id: input.artifactId }, mode,
        existing, material: input.lookupId, keyDerivation: "fragment_v1", cloudDesignSourceHasContentKey, workflowSourceArtifactId,
        reviewSettings: {
            commentMode,
            commentVisibility: input.commentVisibility
                ?? existingSettings?.commentVisibility ?? DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1,
        } });
    if (result.type !== 'ok' || !result.changed) return result;
    let publicShare = result.publicShare;
    if (review) {
        const reviewDiscussionId = await bindEncryptedArtifactReviewInTx(tx, publicShare.id, input.artifactId, review);
        publicShare = { ...publicShare, reviewDiscussionId, sealedDiscussionKey: review.sealedDiscussionKey };
    } else if (rotates && mode === 'e2ee' && existing?.reviewDiscussionId) {
        // A fresh bearer never inherits a key wrapped to the old fragment.
        publicShare = await tx.publicSessionShare.update({ where: { id: publicShare.id }, data: {
            reviewDiscussionId: null, sealedDiscussionKey: null,
        } });
    }
    // A Cloud create already published the Artifact invalidation in this transaction.
    if (cloudDesignSourceHasContentKey === undefined) {
        await markAccountChanged(tx, { accountId: input.userId, kind: "artifact", entityId: input.artifactId });
        await markLinkedPublicShareSourceChanged(tx, input.userId, existing, publicShare);
    }
    return { ...result, publicShare, discussionDataEncryptionKey: review?.dataEncryptionKey ?? null };
}

type LinkedShareSource = Pick<ShareRow, 'workflowSourceArtifactId' | 'expiresAt'>;

/** Invalidates the source's existing deletion consequence when its linked publication opens or ends. */
export async function markLinkedPublicShareSourceChanged(tx: Tx, accountId: string,
    previous: LinkedShareSource | null, current: LinkedShareSource | null): Promise<void> {
    const now = new Date();
    const before = isPublicSessionShareActive(previous, now) ? previous?.workflowSourceArtifactId : null;
    const after = isPublicSessionShareActive(current, now) ? current?.workflowSourceArtifactId : null;
    if (before === after) return;
    if (before) await markAccountChanged(tx, { accountId, kind: 'artifact', entityId: before });
    if (after) await markAccountChanged(tx, { accountId, kind: 'artifact', entityId: after });
}

type ArtifactPublicShareUpdate = PublicShareCommentSettingsV1 & Readonly<{
    userId: string; artifactId: string;
    authentication: SessionPublicShareWrite['authentication'];
    activation?: Readonly<{ lookupId: string; keys: PublicShareReviewKeyMaterialV1 }>;
}>;

/** Edits the admitted Artifact publication in place, preserving its bearer and visit ledger. */
export async function updateArtifactPublicShare(input: ArtifactPublicShareUpdate & { shareId: string }) {
    return inTx(async tx => {
        await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.userId]);
        const share = await readOwnedArtifactReviewShareForUpdateInTx(tx, { ...input, accountId: input.userId });
        if (!share) return { type: 'forbidden' as const };
        return updateAdmittedArtifactPublicShareInTx(tx, share, input);
    }, { isolationLevel: "ReadCommitted" });
}

export async function updateAdmittedArtifactPublicShareInTx(tx: Tx, share: ShareRow,
    input: ArtifactPublicShareUpdate & Readonly<{
        expiresAt?: number | null; maxUses?: number | null; isConsentRequired?: boolean; networkOff?: boolean;
        artifactChanged?: boolean;
    }>) {
    const previous = readArtifactPublicReviewSettings(share);
    const commentMode = input.commentMode ?? previous.commentMode;
    const commentVisibility = input.commentVisibility ?? previous.commentVisibility;
    let discussionDataEncryptionKey: Uint8Array | undefined;
    if (commentMode !== 'off' && share.encryptedDataKey && (!share.reviewDiscussionId || !share.sealedDiscussionKey)) {
        const activation = input.activation;
        if (!activation || publicShareMaterialRotates(share, createHash('sha256').update(activation.lookupId).digest(), 'fragment_v1')) {
            return { type: 'review-key-required' as const };
        }
        const review = await prepareEncryptedArtifactReviewInTx(tx, {
            accountId: input.userId, authentication: input.authentication, keys: activation.keys,
        });
        if (!review) return { type: 'invalid-review-key' as const };
        const reviewDiscussionId = await bindEncryptedArtifactReviewInTx(tx, share.id, input.artifactId, review);
        share = { ...share, reviewDiscussionId, sealedDiscussionKey: review.sealedDiscussionKey };
        discussionDataEncryptionKey = review.dataEncryptionKey;
    }
    const expiresAt = input.expiresAt === undefined ? share.expiresAt
        : input.expiresAt === null ? null : new Date(input.expiresAt);
    const maxUses = input.maxUses === undefined ? share.maxUses : input.maxUses;
    const isConsentRequired = input.isConsentRequired ?? share.isConsentRequired;
    const networkOff = input.networkOff ?? share.networkOff;
    const settingsChanged = commentMode !== previous.commentMode || commentVisibility !== previous.commentVisibility
        || !equalDates(expiresAt, share.expiresAt) || maxUses !== share.maxUses
        || isConsentRequired !== share.isConsentRequired || networkOff !== share.networkOff;
    if (settingsChanged) {
        const previousShare = share;
        share = await tx.publicSessionShare.update({ where: { id: share.id }, data: {
            commentMode, commentVisibility, expiresAt, maxUses, isConsentRequired, networkOff,
        } });
        await markLinkedPublicShareSourceChanged(tx, input.userId, previousShare, share);
    }
    if (!input.artifactChanged && (settingsChanged || discussionDataEncryptionKey)) {
        await markAccountChanged(tx, { accountId: input.userId, kind: "artifact", entityId: input.artifactId });
    }
    return { type: 'ok' as const, share, discussionDataEncryptionKey };
}
