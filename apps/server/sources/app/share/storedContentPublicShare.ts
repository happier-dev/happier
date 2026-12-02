import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { db } from "@/storage/db";
import { resolveSessionAccessForOperation } from "@/app/session/access/sessionAccess";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { eventRouter, buildPublicShareCreatedUpdate, buildPublicShareUpdatedUpdate, buildPublicShareDeletedUpdate, } from "@/app/events/eventRouter";
import { createHash, timingSafeEqual, randomUUID } from "crypto";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { resolveStoredContentPublicShareSubjectOrigin } from "./storedContentPublicShareOrigin";
import { createLocalServicePublicRateLimitChecker } from "@/app/local/services/public/rateLimits";
import { readLocalServicesFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { artifactVisibleWhere } from "@/app/artifacts/artifactClassification";
import { openArtifactStoredContentPair } from "@/app/artifacts/artifactStoredContent";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { beforeAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import { acquireArtifactPublicationLocksInTx } from "@/app/artifacts/artifactAccessService";
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { tryParseEncryptedDataKeyV0 } from "@/app/api/routes/share/encryptedDataKeyValidation";
import { isSessionTranscriptShareable, SESSION_TRANSCRIPT_PUBLICATION_SELECT, } from "@/app/session/sessionTranscriptPublicationPolicy";
import { isSessionMetadataPrivacyUpgradeRequiredError, projectSessionMetadataForRecipient, readSessionMetadataOwnerAccountMode, } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { decodeArtifactKindV1, isDesignArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import * as privacyKit from "privacy-kit";
import { enforceSessionPublicLinkExternalSharingPolicyInTx, type SessionExternalSharingPolicyError } from "@/app/session/access/sessionAccessExternalSharingPolicy";
import { isPublicSessionShareActive } from "@/app/share/publicSessionSharePublication";
import { removeUnsafeSessionFollowEdgesForAccessChangeInTx } from "@/app/session/follow/sessionFollowEdgeService";
import { removeUnsafeSessionManagerEdgesForAccessChangeInTx } from "@/app/session/follow/sessionManagerService";
import { readHomeConfigEnvInTx } from "@/app/home/settings/homeSettings";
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
        const existing = await tx.publicSessionShare.findUnique({
            where: { sessionId }
        });
        if (!existing) {
            return { type: "not-found" as const };
        }
        await tx.publicSessionShare.delete({
            where: { sessionId }
        });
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
                encryptionMode: true,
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
                code: "session_transcript_not_shareable" as const,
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
export type StoredContentPublicShareSubject = Readonly<{
    kind: "session" | "artifact";
    id: string;
}>;
export function projectStoredContentPublicShare(row: ShareRow) {
    return { id: row.id, subject: row.sessionId ? { kind: "session" as const, id: row.sessionId } : { kind: "artifact" as const, id: row.artifactId! },
        expiresAt: row.expiresAt?.getTime() ?? null, maxUses: row.maxUses, useCount: row.useCount,
        isConsentRequired: row.isConsentRequired, networkOff: row.networkOff, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
        keyDerivation: row.keyDerivation };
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
}>) {
    const { existing } = input;
    const id = existing?.id ?? randomUUID();
    const hash = input.material ? createHash("sha256").update(input.material, "utf8").digest() : null;
    const rotates = publicShareMaterialRotates(existing, hash, input.keyDerivation);
    if (!existing && !hash)
        return { type: "error" as const, error: "lookupId required" as const };
    if ((!existing || rotates) && input.keyDerivation !== "fragment_v1")
        return { type: "error" as const, error: "lookupId required" as const };
    const configEnv = input.configEnv ?? await readHomeConfigEnvInTx(tx);
    if (input.keyDerivation === "fragment_v1") {
        const missingPrerequisites: ("viewer_origin" | "public_rate_limiter")[] = [];
        if (!resolveStoredContentPublicShareSubjectOrigin({ id, artifactId: input.subject.kind === 'artifact' ? input.subject.id : null }, configEnv))
            missingPrerequisites.push("viewer_origin");
        if (!storedContentPublicRateLimiter(configEnv))
            missingPrerequisites.push("public_rate_limiter");
        if (missingPrerequisites.length > 0)
            return { type: "error" as const, error: "public_share_isolation_unavailable" as const, missingPrerequisites };
    }
    if (input.mode === "e2ee" && ((!existing || rotates) && !input.encryptedDataKey)) {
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
    const changed = !existing || rotates || !equalBytes(encryptedDataKey, existing.encryptedDataKey)
        || !equalDates(expiresAt, existing.expiresAt) || maxUses !== existing.maxUses || isConsentRequired !== existing.isConsentRequired || networkOff !== (existing.networkOff ?? false);
    if (!changed && existing)
        return { type: "ok" as const, publicShare: existing, changed: false };
    const data = { encryptedDataKey, expiresAt, maxUses, isConsentRequired, networkOff, keyDerivation: input.keyDerivation,
        ...(rotates ? { tokenHash: hash!, useCount: 0 } : {}) };
    const publicShare = existing ? await tx.publicSessionShare.update({ where: { id }, data })
        : await tx.publicSessionShare.create({ data: { ...data, id, createdByUserId: input.userId, tokenHash: hash!,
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
export async function writeArtifactPublicShare(input: Omit<SessionPublicShareWrite, "sessionId"> & {
    artifactId: string;
}) {
    return inTx(async (tx) => {
        await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.userId]);
        const artifact = await tx.artifact.findFirst({ where: { id: input.artifactId, accountId: input.userId, ...artifactVisibleWhere }, include: { account: { select: { encryptionMode: true } } } });
        if (!artifact)
            return { type: "forbidden" as const };
        const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(artifact.account);
        if (mode.status !== "ready") {
            return { type: "error" as const, error: "account_content_encryption_mismatch" as const };
        }
        const opened = openArtifactStoredContentPair({ ...artifact, artifactId: artifact.id, mode: mode.mode });
        if (!opened) {
            return { type: "error" as const, error: "account_content_encryption_mismatch" as const };
        }
        const indexedKind = decodeArtifactKindV1(artifact.kind).kindHint;
        let shareKind: unknown = indexedKind;
        if (mode.mode === "plain") {
            const header = decodePlainArtifactStoredContent(privacyKit.encodeBase64(opened.header));
            shareKind = header && typeof header === "object" && !Array.isArray(header) && "kind" in header
                ? header.kind : undefined;
        }
        // A Design preview is frozen by the stored marker at write admission.
        // Plaintext headers alone cannot establish that the writer will freeze this row.
        if (((isDesignArtifactKindV1(indexedKind) || isDesignArtifactKindV1(shareKind)) && shareKind !== indexedKind)
            || !getArtifactKindPolicyV1(shareKind).publicLinkAllowed) {
            return { type: "error" as const, error: "artifact_kind_not_shareable" as const };
        }
        const existing = await tx.publicSessionShare.findUnique({ where: { artifactId: artifact.id } });
        const result = await persistStoredContentPublicShare(tx, { ...input, subject: { kind: "artifact", id: artifact.id }, mode: mode.mode,
            existing, material: input.lookupId, keyDerivation: "fragment_v1" });
        if (result.type === "ok" && result.changed)
            await markAccountChanged(tx, { accountId: input.userId, kind: "artifact", entityId: artifact.id });
        return result;
    }, { isolationLevel: "ReadCommitted" });
}
