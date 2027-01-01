import type { Prisma } from "@prisma/client";
import { isLegacyEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { encodeBase64 } from "privacy-kit";

import { readResourceRecipientEnvelopeBindingRejectionV1 } from "@/app/encryption/resourceRecipientEnvelopeBinding";
import { markAccountChanged, markSessionAccountsChanged } from "@/app/changes/markAccountChanged";
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadinessReadScope, type AccountRecipientEnvelopeReadinessRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { RECIPIENT_READINESS_SELECT } from "./sessionDataKeyRecipientProjection";

/**
 * The only owner of Session data-key envelope persistence.
 *
 * One tuple holds the Session owner's envelope and every other recipient's, so
 * no reader has to ask whether a viewer is the owner before it knows which
 * column to read. Access is decided elsewhere and always first: this module
 * stores and projects opaque bytes and never grants, opens, or synthesizes a
 * Session data key.
 *
 * It is deliberately separate from the collection resource in
 * `sessionDataKeyEnvelopeService.ts`. That module owns one HTTP surface's
 * authorization, readiness and paging; this one owns the row and is shared by
 * Session creation, direct grants and that resource alike.
 */

/**
 * Select the current viewer's envelope inside the caller's existing Session
 * query.
 *
 * The composite primary key makes this at most one row per Session, and the
 * recipient-first index serves the reverse lookup, so a list stays one query.
 * Resolving envelopes through a per-row service call instead would reintroduce
 * the N+1 the single projector exists to prevent.
 */
export function createSessionDataKeyEnvelopeViewerSelect(
    params: Readonly<{ viewerAccountId: string }>,
) {
    return {
        // Persisted Session mode is the authority for whether key material may
        // be projected. Keeping it in the shared select prevents one caller
        // from forgetting the Plain-mode fence.
        encryptionMode: true,
        dataKeyEnvelopes: {
            where: { recipientAccountId: params.viewerAccountId },
            select: {
                encryptedDataKey: true,
                recipientAccount: { select: RECIPIENT_READINESS_SELECT },
            },
        },
    } as const satisfies Prisma.SessionSelect;
}

export type SessionDataKeyEnvelopeViewerRow = Readonly<{
    encryptionMode: string | null;
    dataKeyEnvelopes: readonly Readonly<{
        encryptedDataKey: Uint8Array;
        recipientAccount: Readonly<{
            id: string;
            publicKey: string | null;
            encryptionMode: string | null;
            contentPublicKey: Uint8Array | null;
            contentPublicKeySig: Uint8Array | null;
        }>;
    }>[];
}>;

/**
 * Project the wire `dataEncryptionKey` for one already-authorized viewer.
 *
 * This must run only after the canonical access predicate has admitted the
 * viewer: it cannot tell an unauthorized reader from an authorized one, and a
 * tuple never authorizes. Plain or malformed Session mode always projects
 * `null`; for E2EE, `null` means this viewer currently has no envelope, which
 * the client resolves into pending, setup, or the historical owner-only
 * compatibility reader — the server does not decide that.
 */
export function projectViewerSessionDataKey(row: SessionDataKeyEnvelopeViewerRow): string | null {
    if (row.encryptionMode !== "e2ee") return null;
    const envelope = row.dataKeyEnvelopes[0];
    return envelope ? encodeBase64(new Uint8Array(envelope.encryptedDataKey)) : null;
}

/**
 * Server-side privacy ceiling for a current, already-authorized viewer.
 *
 * Plain content needs no recipient envelope. E2EE content may be described in
 * a rich notification only when Lane 06's Account readiness owner is current
 * and this viewer's canonical tuple is structurally valid. This deliberately
 * does not claim that a device opened the envelope; native/UI still performs
 * that proof and applies its local preview policy.
 */
export function resolveViewerSessionNotificationContentAvailability(
    row: SessionDataKeyEnvelopeViewerRow & Readonly<{ encryptionMode: string | null }>,
    recipientReadiness: AccountRecipientEnvelopeReadinessReadScope = deriveAccountRecipientEnvelopeReadinessFromRow,
): boolean {
    if (row.encryptionMode === "plain") return true;
    const tag = readCurrentViewerEnvelopeTag(row, recipientReadiness);
    return tag === ENCRYPTED_DATA_KEY_LEGACY_TAG || tag === ENCRYPTED_DATA_KEY_SELF_TAG;
}

function readCurrentViewerEnvelopeTag(
    row: SessionDataKeyEnvelopeViewerRow,
    recipientReadiness: AccountRecipientEnvelopeReadinessReadScope,
): ReturnType<typeof readEncryptedDataKeyEnvelopeV1Tag> {
    if (row.encryptionMode !== "e2ee") return null;
    const envelope = row.dataKeyEnvelopes[0];
    if (!envelope || recipientReadiness(envelope.recipientAccount).status !== "available") return null;
    return readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey);
}

/**
 * Whether an authorized viewer may attempt a client-side content read.
 * Unlike a rich notification, an explicit read can use the retained owner-only
 * Account reader when the Session envelope is genuinely absent. This is only
 * eligibility: the key-holding reader must still authenticate/open the content.
 * A present invalid envelope never falls back, and neither does a recipient.
 */
export function resolveViewerSessionContentReadAvailability(
    row: SessionDataKeyEnvelopeViewerRow & Readonly<{
        accountId: string;
        account: AccountRecipientEnvelopeReadinessRow & Readonly<{ id: string }>;
    }>,
    viewerAccountId: string,
): boolean {
    if (row.encryptionMode === "plain") return true;
    if (row.encryptionMode === "e2ee" && row.accountId === viewerAccountId) {
        const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(row.account);
        // Turning encryption off keeps the owner's keys on their devices and their Sessions as they are.
        const keepsKeys = readiness.status === "unavailable" && readiness.reason === "plain_account"
            && row.account.contentPublicKey !== null;
        const envelope = row.dataKeyEnvelopes[0];
        if (!envelope) return readiness.status === "available" || keepsKeys;
        if (keepsKeys) return readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) !== null;
    }
    return readCurrentViewerEnvelopeTag(row, deriveAccountRecipientEnvelopeReadinessFromRow) !== null;
}

/**
 * Whether these bytes are a structurally valid data-key envelope.
 *
 * Callers that must reject before opening a write transaction use this so an
 * invalid envelope cannot leave a half-applied grant behind. It proves shape
 * only: the server cannot tell whether the recipient can actually open it.
 */
export function isStructurallyValidSessionDataKeyEnvelope(bytes: Uint8Array): boolean {
    return readEncryptedDataKeyEnvelopeV1Tag(bytes) !== null;
}

/** Identify protected owner custody for the Pending message write policy. */
export async function hasProtectedSessionOwnerEnvelopeInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    ownerAccountId: string;
}>): Promise<boolean> {
    const envelope = await readSessionDataKeyEnvelopeInTx(tx, {
        sessionId: input.sessionId,
        recipientAccountId: input.ownerAccountId,
    });
    const tag = envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope);
    return tag === ENCRYPTED_DATA_KEY_SELF_TAG || tag === ENCRYPTED_DATA_KEY_OTHER_TAG;
}

export const STORED_SESSION_RECIPIENT_ENVELOPE_SELECT = {
    encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
} as const satisfies Prisma.SessionDataKeyEnvelopeSelect;

export type StoredSessionRecipientEnvelope = Readonly<{
    encryptedDataKey: Uint8Array;
    recipientContentPublicKeyFingerprint: string | null;
}>;

/** Claims current recipient work only when the stored tuple matches the admitted signed binding. */
export function projectStoredSessionRecipientEnvelope(
    envelope: StoredSessionRecipientEnvelope | null,
    currentRecipientFingerprint?: string,
): "missing" | "invalid" | "prepared" {
    if (!envelope) return "missing";
    if (currentRecipientFingerprint !== undefined) {
        return readResourceRecipientEnvelopeBindingRejectionV1(envelope, {
            tag: ENCRYPTED_DATA_KEY_OTHER_TAG, fingerprint: currentRecipientFingerprint,
        }) ? "invalid" : "prepared";
    }
    return readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === null ? "invalid" : "prepared";
}

type SessionDataKeyEnvelopeTuple = Readonly<{
    sessionId: string;
    recipientAccountId: string;
    encryptedDataKey: Uint8Array;
    recipientContentPublicKeyFingerprint?: string;
}>;

type SessionDataKeyEnvelopeWrite = SessionDataKeyEnvelopeTuple & Readonly<{
    /** Newborn Sessions and grant transitions already announce the changed tuple. */
    markRecipientChanged: boolean;
}>;

export type SessionDataKeyEnvelopeWriteResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; error: "invalid_envelope" }>;

type RecipientRepairPage =
    | Readonly<{
        sessionId: string;
        ownerAccountId: string;
        entries: readonly Omit<SessionDataKeyEnvelopeTuple, "sessionId">[];
    }>
    | Readonly<{
        recipientAccountId: string;
        sessions: readonly Readonly<{ id: string; accountId: string }>[];
        entries: readonly Omit<SessionDataKeyEnvelopeTuple, "recipientAccountId">[];
    }>;

type RecipientRepairResult =
    | Readonly<{ ok: true; appliedCount: number }>
    | Readonly<{ ok: false; error: "invalid_request" | "recipient_changed" }>;

export function isSessionDataKeyEnvelopePageEntryValid(entry: Pick<
    SessionDataKeyEnvelopeTuple, "encryptedDataKey" | "recipientContentPublicKeyFingerprint"
>): boolean {
    return Boolean(entry.recipientContentPublicKeyFingerprint)
            && readEncryptedDataKeyEnvelopeV1Tag(entry.encryptedDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG;
}

/** The caller already fenced the Sessions and Accounts and authorized the bounded page. */
export async function writeSessionDataKeyEnvelopePageInTx(
    tx: Tx,
    page: RecipientRepairPage,
): Promise<RecipientRepairResult> {
    if (page.entries.some(entry => !isSessionDataKeyEnvelopePageEntryValid(entry))) {
        return { ok: false, error: "invalid_request" };
    }
    if ("sessionId" in page
        ? page.entries.some(entry => entry.recipientAccountId === page.ownerAccountId)
        : page.sessions.some(session => session.accountId === page.recipientAccountId)) {
        return { ok: false, error: "recipient_changed" };
    }
    const tuples = "sessionId" in page
        ? page.entries.map(entry => ({ ...entry, sessionId: page.sessionId }))
        : page.entries.map(entry => ({ ...entry, recipientAccountId: page.recipientAccountId }));
    if (tuples.length === 0) return { ok: true, appliedCount: 0 };
    if (tuples.length === 1) {
        await persistSessionDataKeyEnvelopeInTx(tx, { ...tuples[0]!, markRecipientChanged: true });
        return { ok: true, appliedCount: 1 };
    }

    const preflight: readonly Prisma.SessionDataKeyEnvelopeWhereInput[] = "sessionId" in page
        ? [{ sessionId: page.sessionId, recipientAccountId: { in: [
            page.ownerAccountId, ...page.entries.map(entry => entry.recipientAccountId),
        ] } }]
        : portableQueryChunks({
            values: page.sessions,
            // One target Session ID and its exact two-column owner tuple.
            bindingsPerValue: 3,
            fixedBindings: 2,
        }).map(sessions => ({
            OR: [
                { recipientAccountId: page.recipientAccountId, sessionId: { in: sessions.map(session => session.id) } },
                ...sessions.map(session => ({ sessionId: session.id, recipientAccountId: session.accountId })),
            ],
        }));
    const existingKeys = new Set<string>();
    for (const where of preflight) {
        const existing = await tx.sessionDataKeyEnvelope.findMany({
            where,
            select: { sessionId: true, recipientAccountId: true },
        });
        for (const row of existing) {
            existingKeys.add(`${row.sessionId}\u0000${row.recipientAccountId}`);
        }
    }

    const existingTuples = tuples.filter(tuple => existingKeys.has(`${tuple.sessionId}\u0000${tuple.recipientAccountId}`));
    if (existingTuples.length > 0) {
        if ("sessionId" in page) {
            for (const ids of portableQueryChunks({
                values: existingTuples.map(tuple => tuple.recipientAccountId),
                bindingsPerValue: 1,
                fixedBindings: 2,
            })) {
                await tx.sessionDataKeyEnvelope.deleteMany({
                    where: { sessionId: page.sessionId, recipientAccountId: { in: [...ids] } },
                });
            }
        } else {
            for (const ids of portableQueryChunks({
                values: existingTuples.map(tuple => tuple.sessionId),
                bindingsPerValue: 1,
                fixedBindings: 2,
            })) {
                await tx.sessionDataKeyEnvelope.deleteMany({
                    where: { recipientAccountId: page.recipientAccountId, sessionId: { in: [...ids] } },
                });
            }
        }
    }
    for (const chunk of portableQueryChunks({ values: tuples, bindingsPerValue: 4, fixedBindings: 0 })) {
        await tx.sessionDataKeyEnvelope.createMany({
            data: chunk.map(tuple => ({
                sessionId: tuple.sessionId,
                recipientAccountId: tuple.recipientAccountId,
                encryptedDataKey: Buffer.from(tuple.encryptedDataKey),
                ...({ recipientContentPublicKeyFingerprint: tuple.recipientContentPublicKeyFingerprint }),
            })),
        });
    }
    const recipientsBySession = new Map<string, string[]>();
    for (const tuple of tuples) {
        const recipients = recipientsBySession.get(tuple.sessionId);
        if (recipients) recipients.push(tuple.recipientAccountId);
        else recipientsBySession.set(tuple.sessionId, [tuple.recipientAccountId]);
    }
    await markSessionAccountsChanged(tx, recipientsBySession);
    return { ok: true, appliedCount: tuples.length };
}

/**
 * Write one recipient's envelope inside the caller's transaction.
 *
 * Structural admission applies to new writes only. Migrated legacy bytes are
 * preserved exactly, including malformed ones, so the recipient can reach a
 * truthful repair state; but nothing conforming producers could not have
 * emitted is newly stored.
 *
 * Repeating or replacing a structurally valid envelope is allowed: randomized
 * ciphertext for the same data key is semantically equivalent, and last write
 * wins is what makes repair work without a compare-and-set protocol.
 *
 * This is an internal primitive, not a public unchecked upsert. Callers
 * establish actor authority, recipient eligibility and Session mode in the same
 * transaction before calling it.
 */
export async function writeSessionDataKeyEnvelopeInTx(
    tx: Tx,
    params: SessionDataKeyEnvelopeWrite & Readonly<{ suite?: 'self' | 'other' }>,
): Promise<SessionDataKeyEnvelopeWriteResult> {
    const expectedTag = params.suite === 'self' ? ENCRYPTED_DATA_KEY_SELF_TAG
        : params.suite === 'other' ? ENCRYPTED_DATA_KEY_OTHER_TAG : ENCRYPTED_DATA_KEY_LEGACY_TAG;
    if (readEncryptedDataKeyEnvelopeV1Tag(params.encryptedDataKey) !== expectedTag
        || (params.recipientContentPublicKeyFingerprint !== undefined && params.suite === undefined)) {
        return { ok: false, error: "invalid_envelope" };
    }
    await persistSessionDataKeyEnvelopeInTx(tx, params);
    return { ok: true };
}

/**
 * Batch-write initial recipient envelopes for a newborn Session whose grant
 * transition already announces the affected Accounts. Validates every envelope
 * against the same tag contract before inserting in portable chunks.
 */
export async function writeNewbornSessionDataKeyEnvelopesInTx(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        entries: readonly (Readonly<{ recipientAccountId: string; encryptedDataKey: Uint8Array }> & (
            | Readonly<{ suite?: undefined; recipientContentPublicKeyFingerprint?: undefined }>
            | Readonly<{ suite: 'other'; recipientContentPublicKeyFingerprint: string }>
        ))[];
    }>,
): Promise<SessionDataKeyEnvelopeWriteResult> {
    for (const entry of params.entries) {
        const expectedTag = entry.suite === 'other' ? ENCRYPTED_DATA_KEY_OTHER_TAG : ENCRYPTED_DATA_KEY_LEGACY_TAG;
        if (readEncryptedDataKeyEnvelopeV1Tag(entry.encryptedDataKey) !== expectedTag
            || Boolean(entry.recipientContentPublicKeyFingerprint) !== (entry.suite === 'other')) {
            return { ok: false, error: "invalid_envelope" };
        }
    }
    for (const chunk of portableQueryChunks({ values: params.entries, bindingsPerValue: 4, fixedBindings: 0 })) {
        await tx.sessionDataKeyEnvelope.createMany({
            data: chunk.map((entry) => ({
                sessionId: params.sessionId,
                recipientAccountId: entry.recipientAccountId,
                encryptedDataKey: Buffer.from(entry.encryptedDataKey),
                recipientContentPublicKeyFingerprint: entry.recipientContentPublicKeyFingerprint ?? null,
            })),
        });
    }
    return { ok: true };
}

async function persistSessionDataKeyEnvelopeInTx(tx: Tx, params: SessionDataKeyEnvelopeWrite): Promise<void> {
    const encryptedDataKey = Buffer.from(params.encryptedDataKey);
    const recipientContentPublicKeyFingerprint = params.recipientContentPublicKeyFingerprint ?? null;
    await tx.sessionDataKeyEnvelope.upsert({
        where: {
            sessionId_recipientAccountId: {
                sessionId: params.sessionId,
                recipientAccountId: params.recipientAccountId,
            },
        },
        create: {
            sessionId: params.sessionId,
            recipientAccountId: params.recipientAccountId,
            encryptedDataKey,
            recipientContentPublicKeyFingerprint,
        },
        update: { encryptedDataKey, recipientContentPublicKeyFingerprint },
    });

    if (params.markRecipientChanged) {
        // Recipient-private, and only `session`: the envelope belongs to this
        // Account alone and must never reach a shared Session room. The existing
        // changes planner maps this to exact-Session hydration.
        await markAccountChanged(tx, {
            accountId: params.recipientAccountId,
            kind: "session",
            entityId: params.sessionId,
        });
    }
}

/**
 * Read one recipient's stored envelope bytes, or `null` when none exists.
 *
 * Absence and malformed presence stay distinguishable here so callers can keep
 * them distinct; collapsing them is what previously turned a repairable state
 * into a silent Account-key fallback.
 */
export async function readSessionDataKeyEnvelopeInTx(
    tx: Tx,
    params: Readonly<{ sessionId: string; recipientAccountId: string }>,
): Promise<Uint8Array | null> {
    const stored = await readStoredSessionDataKeyEnvelopeInTx(tx, params);
    return stored ? new Uint8Array(stored.encryptedDataKey) : null;
}

/** Exact Embed parent envelopes are stored separately from Account-recipient grants. */
export async function readSessionEmbedRecipientEnvelopeInTx(
    tx: Tx,
    params: Readonly<{ sessionId: string; embedTokenId: string }>,
): Promise<Uint8Array | null> {
    const row = await tx.sessionEmbedDataKeyEnvelope.findUnique({
        where: { sessionId_embedTokenId: params }, select: { encryptedDataKey: true },
    });
    return row?.encryptedDataKey ?? null;
}

export async function writeSessionEmbedRecipientEnvelopeInTx(
    tx: Tx,
    input: Readonly<{ sessionId: string; embedTokenId: string; encryptedDataKey: Uint8Array }>,
): Promise<boolean> {
    const { sessionId, embedTokenId, encryptedDataKey } = input;
    if (await readSessionEmbedRecipientEnvelopeInTx(tx, { sessionId, embedTokenId })) return false;
    await tx.sessionEmbedDataKeyEnvelope.create({
        data: { sessionId, embedTokenId, encryptedDataKey: new Uint8Array(encryptedDataKey) },
    });
    return true;
}

export async function readStoredSessionDataKeyEnvelopeInTx(
    tx: Tx,
    params: Readonly<{ sessionId: string; recipientAccountId: string }>,
): Promise<StoredSessionRecipientEnvelope | null> {
    return await tx.sessionDataKeyEnvelope.findUnique({
        where: {
            sessionId_recipientAccountId: {
                sessionId: params.sessionId,
                recipientAccountId: params.recipientAccountId,
            },
        },
        select: STORED_SESSION_RECIPIENT_ENVELOPE_SELECT,
    });
}
