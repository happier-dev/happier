import { decodeBase64 } from "privacy-kit";
import { classifySessionDataKeyEnvelopeItemV1, decodeSessionDataKeyEnvelopeCursorV1, encodeSessionDataKeyEnvelopeCursorV1, PatchSessionDataKeyEnvelopesV1Schema, type SessionDataKeyEnvelopeErrorCodeV1, type SessionDataKeyEnvelopeItemV1, type SessionDataKeyEnvelopePageQueryV1, type SessionDataKeyEnvelopePageV1, type PatchSessionDataKeyEnvelopeEntryV1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { parseEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from "@/app/encryption/accountContentKeyAdmission";
import { projectStoredSessionRecipientEnvelope, STORED_SESSION_RECIPIENT_ENVELOPE_SELECT,
    writeSessionDataKeyEnvelopePageInTx, type StoredSessionRecipientEnvelope } from "./sessionDataKeyEnvelopePersistence";
import { readSessionFanoutRecipientRejectionInTx } from "./sessionDataKeyEnvelopeAdmission";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import {
    projectRecipientContentKey,
    projectSessionCurrentRecipient,
    RECIPIENT_READINESS_SELECT,
    type RecipientReadinessRow,
} from "./sessionDataKeyRecipientProjection";
import {
    captureSessionAudienceAccountReaderInTx,
    resolveSessionAccessForOperation,
    resolveStructuralSessionAccessForAccountsInTx,
    resolveStructuralSessionAccessForSessionsInTx,
} from "@/app/session/access/sessionAccess";
import { readCollectiveSessionGrantIdsForAccountInTx } from "@/app/session/access/sessionAccessMembershipImpact";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { enqueueAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import { buildAccountChangeWakeUpdate } from "@/app/events/eventPayloadBuilders";
import { eventRouter } from "@/app/events/eventRouter";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";

/**
 * The canonical per-Session recipient data-key envelope collection.
 *
 * It is the only owner of the `GET`/`PATCH /v2/sessions/:sessionId/data-key/envelopes`
 * behavior. Access comes from the Lane 04 effective-access owner, recipient
 * readiness from the Account encryption owner, and envelope structure from the
 * Protocol codec: this service composes those decisions and owns nothing that
 * could become a second answer to any of them.
 *
 * The Home stores and projects opaque bytes. It never opens an envelope, never
 * claims a stored envelope is usable, and never treats tuple presence as access.
 */

/**
 * How many audience Accounts one database round trip resolves while the summary
 * walks the whole authorized audience.
 *
 * It matches the Account-filter chunking the access owner already uses, so a
 * scan stays below SQLite's conservative bind-parameter boundary. It bounds
 * memory and transport per round trip, not the authorized result set, and it is
 * deliberately independent of the wire page bound: the page limits what one
 * client receives, this limits what one query binds.
 */
const AUDIENCE_SCAN_CHUNK = 100;

export type SessionDataKeyEnvelopePageError = Extract<
    SessionDataKeyEnvelopeErrorCodeV1,
    "session_not_found" | "forbidden" | "invalid_cursor" | "session_data_key_unavailable"
    | "session_access_authentication_required" | "session_access_authentication_unavailable"
>;

export type SessionDataKeyEnvelopePageResult =
    | Readonly<{ ok: true; page: SessionDataKeyEnvelopePageV1 }>
    | Readonly<{ ok: false; error: SessionDataKeyEnvelopePageError }>;

export type SessionDataKeyEnvelopePatchError = Extract<
    SessionDataKeyEnvelopeErrorCodeV1,
    | "invalid_request"
    | "session_not_found"
    | "forbidden"
    | "session_access_authentication_required"
    | "session_access_authentication_unavailable"
    | "data_key_not_required"
    | "recipient_changed"
    | "recipient_key_unavailable"
    | "session_data_key_unavailable"
>;

export type SessionDataKeyEnvelopePatchResult =
    | Readonly<{ ok: true; appliedCount: number }>
    | Readonly<{ ok: false; error: SessionDataKeyEnvelopePatchError }>;

function toBytes(value: Uint8Array): Uint8Array {
    return new Uint8Array(value);
}

/**
 * Account key setup can make an existing Team or Group audience sealable.
 * Run after the Account mutation commits so it never holds its key-admission
 * locks while publishing to other Accounts. The daemon consumes the same
 * content-free wake used for membership changes.
 */
export async function publishSessionRecipientReadinessWake(accountId: string): Promise<void> {
    await inTx(async tx => {
        const sessionIds = await readCollectiveSessionGrantIdsForAccountInTx(tx, accountId);
        if (sessionIds.length === 0) return;
        const currentRecipient = (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId);
        if (!currentRecipient) return;
        const owedByOwner = new Map<string, Set<string>>();
        let totalOwed = 0;
        for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            const candidates = await tx.session.findMany({
                where: { id: { in: [...ids] }, accountId: { not: accountId }, encryptionMode: "e2ee",
                    dataKeyEnvelopes: { some: {} } },
                select: { id: true, accountId: true, dataKeyEnvelopes: {
                    where: { recipientAccountId: accountId }, select: STORED_SESSION_RECIPIENT_ENVELOPE_SELECT,
                } },
            });
            const owed = candidates.filter(row => projectStoredSessionRecipientEnvelope(
                row.dataKeyEnvelopes[0] ?? null, currentRecipient?.recipient.bindingFingerprint,
            ) !== "prepared");
            if (owed.length === 0) continue;
            const access = await resolveStructuralSessionAccessForSessionsInTx(tx, {
                sessionIds: owed.map(row => row.id), accountIds: [accountId],
            });
            for (const row of owed) {
                const recipient = access.get(row.id)?.get(accountId);
                if (recipient?.capabilities.readTranscript
                    && recipient.sources.some(source => source.kind === "team" || source.kind === "group")) {
                    let set = owedByOwner.get(row.accountId);
                    if (!set) {
                        set = new Set<string>();
                        owedByOwner.set(row.accountId, set);
                    }
                    if (!set.has(row.id)) {
                        set.add(row.id);
                        totalOwed += 1;
                    }
                }
            }
        }
        if (totalOwed === 0) return;
        if (totalOwed === 1) {
            const [[ownerId, sids]] = [...owedByOwner.entries()];
            const [onlySessionId] = [...sids];
            await markAccountChanged(tx, { accountId: ownerId, kind: "share", entityId: onlySessionId! });
            return;
        }
        const ownerIds = [...owedByOwner.keys()].sort();
        enqueueAccountChangePublication(tx, ownerIds, async (transaction) => {
            const changedAt = new Date();
            const ownerIdsByCount = new Map<number, string[]>();
            for (const ownerId of ownerIds) {
                const count = owedByOwner.get(ownerId)!.size;
                const bucket = ownerIdsByCount.get(count);
                if (bucket) bucket.push(ownerId);
                else ownerIdsByCount.set(count, [ownerId]);
            }
            for (const [increment, ids] of ownerIdsByCount) {
                for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 10 })) {
                    await transaction.account.updateMany({
                        where: { id: { in: [...chunk] } },
                        data: { seq: { increment } },
                    });
                }
            }
            const finalSeqByOwner = new Map<string, number>();
            for (const chunk of portableQueryChunks({ values: ownerIds, bindingsPerValue: 1, fixedBindings: 10 })) {
                const rows = await transaction.account.findMany({
                    where: { id: { in: [...chunk] } },
                    select: { id: true, seq: true },
                });
                for (const row of rows) finalSeqByOwner.set(row.id, row.seq);
            }
            const allPairs: Array<{ ownerId: string; sessionId: string }> = [];
            for (const ownerId of ownerIds) {
                for (const sid of [...owedByOwner.get(ownerId)!].sort()) {
                    allPairs.push({ ownerId, sessionId: sid });
                }
            }
            for (const chunk of portableQueryChunks({ values: allPairs, bindingsPerValue: 2, fixedBindings: 5 })) {
                await transaction.accountChange.deleteMany({
                    where: {
                        kind: "share",
                        OR: chunk.map(({ ownerId, sessionId }) => ({ accountId: ownerId, entityId: sessionId })),
                    },
                });
            }
            const createRows: Array<{
                accountId: string;
                kind: "share";
                entityId: string;
                sessionId: string;
                cursor: number;
                changedAt: Date;
            }> = [];
            const wakes: Array<{
                accountId: string;
                fromCursor: number;
                toCursor: number;
                entityIds: string[];
                rows: Array<{ cursor: number; kind: "share"; entityId: string; changedAt: Date; hint: null }>;
            }> = [];
            for (const ownerId of ownerIds) {
                const sids = [...owedByOwner.get(ownerId)!].sort();
                const finalSeq = finalSeqByOwner.get(ownerId);
                if (finalSeq === undefined) continue;
                const firstCursor = finalSeq - sids.length + 1;
                const wakeRows: Array<{ cursor: number; kind: "share"; entityId: string; changedAt: Date; hint: null }> = [];
                for (let idx = 0; idx < sids.length; idx++) {
                    const cursor = firstCursor + idx;
                    const sid = sids[idx]!;
                    createRows.push({ accountId: ownerId, kind: "share", entityId: sid, sessionId: sid, cursor, changedAt });
                    wakeRows.push({ cursor, kind: "share", entityId: sid, changedAt, hint: null });
                }
                wakes.push({ accountId: ownerId, fromCursor: firstCursor, toCursor: finalSeq, entityIds: sids, rows: wakeRows });
            }
            for (const chunk of portableQueryChunks({ values: createRows, bindingsPerValue: 6, fixedBindings: 10 })) {
                await transaction.accountChange.createMany({ data: [...chunk] });
            }
            afterTx(transaction, () => {
                for (const wake of wakes) {
                    eventRouter.emitUpdate({
                        userId: wake.accountId,
                        accountChangeFromCursor: wake.fromCursor,
                        accountChangeRows: wake.rows,
                        payload: buildAccountChangeWakeUpdate(wake.toCursor, randomKeyNaked(12), {
                            changeKinds: ["share"],
                            entityIds: wake.entityIds,
                            sessionSystemRecords: wake.entityIds.map((sessionId) => ({ sessionId })),
                        }),
                        recipientFilter: { type: "account-stored-content-v3" },
                    });
                }
            });
        });
    });
}

type CollectionAuthorization =
    | Readonly<{ ok: true; encryptionMode: "e2ee" | "plain"; ownerAccountId: string }>
    | Readonly<{ ok: false; error: Extract<SessionDataKeyEnvelopeErrorCodeV1, "session_data_key_unavailable"> }>
    | Readonly<{ ok: false; error: Extract<SessionDataKeyEnvelopeErrorCodeV1, "session_not_found" | "forbidden" | "session_access_authentication_required" | "session_access_authentication_unavailable"> }>;

/**
 * Visibility and management are separate answers on purpose: a Session the
 * caller cannot read must be indistinguishable from one that does not exist,
 * while a readable Session the caller cannot manage gets an honest `forbidden`.
 */
async function authorizeCollection(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; sessionId: string; authentication: SessionAccessAuthentication }>,
): Promise<CollectionAuthorization> {
    const decision = await resolveSessionAccessForOperation(tx, {
        accountId: input.actorAccountId,
        sessionId: input.sessionId,
        authentication: input.authentication,
        capability: "manageAccess",
    });
    if (decision.status === "authentication_required") {
        return { ok: false, error: "session_access_authentication_required" };
    }
    if (decision.status === "authentication_unavailable") {
        return { ok: false, error: "session_access_authentication_unavailable" };
    }
    if (decision.status !== "allowed") {
        const readable = await resolveSessionAccessForOperation(tx, {
            accountId: input.actorAccountId,
            sessionId: input.sessionId,
            authentication: input.authentication,
            capability: "readTranscript",
        });
        if (readable.status === "allowed") return { ok: false, error: "forbidden" };
        return { ok: false, error: "session_not_found" };
    }

    const session = await tx.session.findUnique({
        where: { id: input.sessionId },
        select: { encryptionMode: true, accountId: true },
    });
    if (!session) return { ok: false, error: "session_not_found" };
    if (session.encryptionMode !== "e2ee" && session.encryptionMode !== "plain") {
        return { ok: false, error: "session_data_key_unavailable" };
    }
    return { ok: true, encryptionMode: session.encryptionMode, ownerAccountId: session.accountId };
}

async function readAudienceChunk(
    tx: Tx,
    sessionId: string,
    afterAccountId: string | null,
    readPage: (afterAccountId: string | null) => Promise<readonly RecipientReadinessRow[]>,
): Promise<readonly { account: RecipientReadinessRow; stored: StoredSessionRecipientEnvelope | null }[]> {
    const accounts = await readPage(afterAccountId);
    if (accounts.length === 0) return [];
    const accountIds = accounts.map(account => account.id);
    const envelopes = await tx.sessionDataKeyEnvelope.findMany({
        where: { sessionId, recipientAccountId: { in: accountIds } },
        select: { recipientAccountId: true, ...STORED_SESSION_RECIPIENT_ENVELOPE_SELECT },
    });
    const storedByAccountId = new Map(
        envelopes.map(row => [row.recipientAccountId, row] as const),
    );
    return accounts.map(account => ({
        account,
        stored: storedByAccountId.get(account.id) ?? null,
    }));
}

/**
 * Reads one bounded exception page plus a cursorless Session-scoped aggregate.
 *
 * The aggregate describes every Account in the current authorized audience,
 * including the Session's storage owner, because the canonical tuple stores the
 * owner's envelope too. It is computed by walking that audience in bounded
 * chunks through the same readiness and codec owners the items use, so the
 * summary can never disagree with the rows a manager expands. Cursorless
 * discovery and the cursorless final recheck pay that one set-aggregate cost;
 * continuation pages start from their database keyset and return `summary:
 * null`, so they neither rescan nor discard the already delivered prefix.
 */
function projectAudienceItem(account: RecipientReadinessRow, stored: StoredSessionRecipientEnvelope | null,
    isOwner: boolean, current: CurrentAccountResourceRecipient | undefined): SessionDataKeyEnvelopeItemV1 {
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
    const predecessor = projectRecipientContentKey(account, readiness);
    const contentKey = !isOwner && !current && predecessor.status === "available"
        ? { status: "unavailable" as const, reason: "encryption_setup_required" as const } : predecessor;
    return { recipientAccountId: account.id, envelopeState: projectStoredSessionRecipientEnvelope(stored, current?.recipient.bindingFingerprint),
        contentKey, ...(current ? { currentRecipient: projectSessionCurrentRecipient(current) } : {}) };
}

export async function readSessionDataKeyEnvelopePage(input: Readonly<{
    actorAccountId: string;
    sessionId: string;
    query: SessionDataKeyEnvelopePageQueryV1;
    authentication: SessionAccessAuthentication;
}>): Promise<SessionDataKeyEnvelopePageResult> {
    const cursorAccountId = input.query.cursor === undefined
        ? null
        : decodeSessionDataKeyEnvelopeCursorV1(input.query.cursor);
    if (input.query.cursor !== undefined && cursorAccountId === null) {
        return { ok: false, error: "invalid_cursor" };
    }

    return await captureReadSnapshot<SessionDataKeyEnvelopePageResult>(async tx => {
        const authorization = await authorizeCollection(tx, input);
        if (!authorization.ok) return { ok: false, error: authorization.error };
        // A plain Session settles before any recipient key material is read.
        if (authorization.encryptionMode === "plain") {
            return { ok: true, page: { status: "not_required" } };
        }

        const summary = cursorAccountId === null
            ? { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }
            : null;
        const items: SessionDataKeyEnvelopeItemV1[] = [];
        let nextCursor: string | null = null;
        let afterAccountId: string | null = cursorAccountId;
        const readPage = await captureSessionAudienceAccountReaderInTx({
            tx, sessionId: input.sessionId, select: RECIPIENT_READINESS_SELECT, limit: AUDIENCE_SCAN_CHUNK,
        });

        for (;;) {
            const chunk = await readAudienceChunk(tx, input.sessionId, afterAccountId, readPage);
            if (chunk.length === 0) break;

            const currentRecipients = await readCurrentAccountResourceRecipientsInTx(tx,
                chunk.flatMap(({ account }) => account.id === authorization.ownerAccountId ? [] : [account.id]));
            for (const { account, stored } of chunk) {
                const item = projectAudienceItem(account, stored, account.id === authorization.ownerAccountId, currentRecipients?.get(account.id));
                const bucket = classifySessionDataKeyEnvelopeItemV1(item);
                if (summary !== null) summary[bucket] += 1;

                if (nextCursor !== null) continue;
                if (input.query.state !== "all" && bucket === "prepared") continue;
                if (input.query.state === "owed" && bucket === "recipientKeyUnavailable") continue;

                if (items.length < input.query.limit) {
                    items.push({ ...item, contentKey: { ...item.contentKey } });
                } else {
                    // One further qualifying recipient exists, so the cursor is
                    // the last item actually delivered. Cursorless discovery
                    // continues only to finish its one Session-scoped aggregate;
                    // a continuation stops without reading the remaining suffix.
                    nextCursor = encodeSessionDataKeyEnvelopeCursorV1(
                        items[items.length - 1]!.recipientAccountId,
                    );
                }
            }

            if (nextCursor !== null && summary === null) break;

            afterAccountId = chunk[chunk.length - 1]!.account.id;
            if (chunk.length < AUDIENCE_SCAN_CHUNK) break;
        }

        return { ok: true, page: { status: "required", summary, items, nextCursor } };
    });
}

type ValidatedEntry = Readonly<{
    recipientAccountId: string; encryptedDataKey: Uint8Array; recipientContentPublicKeyFingerprint?: string;
}>;

function validateEntries(entries: readonly PatchSessionDataKeyEnvelopeEntryV1[]): readonly ValidatedEntry[] | null {
    const request = PatchSessionDataKeyEnvelopesV1Schema.safeParse({ entries });
    if (!request.success) return null;
    return request.data.entries.map(entry => ({ ...entry, encryptedDataKey: decodeBase64(entry.encryptedDataKey) }));
}

/**
 * Applies one bounded set of recipient envelopes atomically.
 *
 * Every check runs before the first write, so a single bad entry leaves the
 * collection exactly as it was rather than half prepared. Preparing again can
 * replace a stored tuple for the same Session data key. Protected writes must
 * match the Account's signed binding at commit.
 */
export async function applySessionDataKeyEnvelopes(input: Readonly<{
    actorAccountId: string;
    sessionId: string;
    entries: readonly PatchSessionDataKeyEnvelopeEntryV1[];
    authentication: SessionAccessAuthentication;
}>): Promise<SessionDataKeyEnvelopePatchResult> {
    const validated = validateEntries(input.entries);
    if (validated === null) return { ok: false, error: "invalid_request" };

    return await inTx(async tx => {
        await acquireSessionAccountCursorLocksInTx(tx, [input.sessionId],
            [input.actorAccountId, ...validated.map(entry => entry.recipientAccountId)]);
        const authorization = await authorizeCollection(tx, input);
        if (!authorization.ok) return { ok: false, error: authorization.error };
        if (authorization.encryptionMode === "plain") {
            return { ok: false, error: "data_key_not_required" };
        }

        // Require a structurally supported caller envelope. Only the invoking
        // client can prove it opens to the Session's standalone key; an
        // Account-scoped fallback is never transferable Session key material.
        const callerEnvelope = await tx.sessionDataKeyEnvelope.findUnique({
            where: {
                sessionId_recipientAccountId: {
                    sessionId: input.sessionId,
                    recipientAccountId: input.actorAccountId,
                },
            },
            select: { encryptedDataKey: true },
        });
        if (
            !callerEnvelope
            || parseEncryptedDataKeyEnvelopeV1(toBytes(callerEnvelope.encryptedDataKey)) === null
        ) {
            return { ok: false, error: "session_data_key_unavailable" };
        }

        const recipientIds = validated.map(entry => entry.recipientAccountId);
        const access = await resolveStructuralSessionAccessForAccountsInTx(tx, {
            sessionId: input.sessionId, accountIds: recipientIds,
        });
        for (const recipientAccountId of recipientIds) {
            if (access.get(recipientAccountId)?.capabilities.readTranscript !== true) {
                return { ok: false, error: "recipient_changed" };
            }
        }

        {
            const error = await readSessionFanoutRecipientRejectionInTx(tx, validated);
            if (error) return { ok: false, error };
        }

        return await writeSessionDataKeyEnvelopePageInTx(tx, {
            sessionId: input.sessionId,
            ownerAccountId: authorization.ownerAccountId,
            entries: validated,
        });
    }, { isolationLevel: "ReadCommitted" /* Account key/mode transitions and grant changes share the admitted Account/Session locks. */ });
}
