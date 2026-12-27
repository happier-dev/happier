import { decodeBase64 } from "privacy-kit";
import {
    classifySessionDataKeyEnvelopeItemV1, decodeSessionDataKeyEnvelopeCursorV1, encodeSessionDataKeyEnvelopeCursorV1,
    decodeSessionEmbedEnvelopeDueCursorV1, encodeSessionEmbedEnvelopeDueCursorV1, decodeSessionTeamHistoryDueCursorV1,
    PatchSessionDataKeyEnvelopesV1Schema, type PatchSessionDataKeyEnvelopeEntryV1, type PatchSessionDataKeyEnvelopeRequestV1,
    type SessionDataKeyEnvelopeDuePageV1, type SessionDataKeyEnvelopeDueQueryV1,
    type SessionDataKeyEnvelopeErrorCodeV1, type SessionDataKeyEnvelopeItemV1,
    type SessionDataKeyEnvelopePageQueryV1, type SessionDataKeyEnvelopePageV1,
} from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { parseEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { evaluateApiTokenGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';

import { readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from "@/app/encryption/accountContentKeyAdmission";
import { projectStoredSessionRecipientEnvelope, STORED_SESSION_RECIPIENT_ENVELOPE_SELECT,
    writeSessionEmbedRecipientEnvelopeInTx,
    writeSessionDataKeyEnvelopeInTx, writeSessionDataKeyEnvelopePageInTx, type StoredSessionRecipientEnvelope } from "./sessionDataKeyEnvelopePersistence";
import { readDueTeamMembershipPageInTx } from "./membershipSessionDataKeyEnvelopeService";
import { readSessionFanoutRecipientRejectionInTx } from "./sessionDataKeyEnvelopeAdmission";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import {
    projectRecipientContentKey,
    projectSessionCurrentRecipient,
    RECIPIENT_READINESS_SELECT,
    type RecipientReadinessRow,
} from "./sessionDataKeyRecipientProjection";
import {
    buildSessionAccessProjectionSelect,
    captureSessionAudienceAccountReaderInTx,
    readSessionAccessProjectionContextInTx,
    resolveSessionAccessDecisionsForSessionsInTx,
    resolveSessionAccessForRowsInTx,
    resolveSessionAccessForOperation,
    resolveStructuralSessionAccessForAccountsInTx,
    resolveStructuralSessionAccessForSessionsInTx,
    type EffectiveSessionAccess,
    type SessionAccessProjectionRow,
} from "@/app/session/access/sessionAccess";
import { readCollectiveSessionGrantIdsForAccountInTx } from "@/app/session/access/sessionAccessMembershipImpact";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import { decodeSessionStoredContent, withSessionContentSelect } from "@/storage/sessionMachineStoredContent";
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

function hasCurrentDirectGrant(access: EffectiveSessionAccess | null | undefined): boolean {
    // The caller holds the exact direct grant, unique by (Session, Account).
    // The access owner can omit it from the explanations when a Team grant is stronger.
    return access?.capabilities.readTranscript === true && access.relationshipKinds.includes("direct");
}

/**
 * Account key setup can make collective audiences sealable.
 * Run after the Account mutation commits so it never holds its key-admission
 * locks while publishing to other Accounts. The daemon consumes the same
 * content-free wake used for membership changes.
 */
export async function publishSessionRecipientReadinessWake(accountId: string): Promise<void> {
    await inTx(async tx => {
        const currentRecipient = (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId);
        if (!currentRecipient) return;
        const sessionIds = await readCollectiveSessionGrantIdsForAccountInTx(tx, accountId);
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
    | Readonly<{ ok: true; encryptionMode: "e2ee" | "plain"; ownerAccountId: string; metadataLayoutVersion: number | null }>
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
        select: { encryptionMode: true, accountId: true, metadataLayoutVersion: true },
    });
    if (!session) return { ok: false, error: "session_not_found" };
    if (session.encryptionMode !== "e2ee" && session.encryptionMode !== "plain") {
        return { ok: false, error: "session_data_key_unavailable" };
    }
    return { ok: true, encryptionMode: session.encryptionMode, ownerAccountId: session.accountId,
        metadataLayoutVersion: session.metadataLayoutVersion };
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

function findDirectSessionRepairGrantInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; sessionId: string; directGrantId: string;
}>) {
    return tx.sessionGrant.findFirst({
        where: { id: input.directGrantId, sessionId: input.sessionId, principalKind: "account",
            createdByAccountId: input.actorAccountId },
        select: { accountId: true },
    });
}

type SessionDataKeyEnvelopeDueInput = Readonly<{
    actorAccountId: string;
    query: SessionDataKeyEnvelopeDueQueryV1;
    includeTeamHistory?: boolean;
    authentication: SessionAccessAuthentication;
    resolveCurrentSessionMachines?: (sessionIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}>;

type EmbedEnvelopeCandidate = Readonly<{
    sessionId: string;
    embedTokenId: string;
    recipientPublicKey: string;
    binding: string;
    grant: ApiTokenGrantV1;
    limitedToken: boolean;
}>;

function admitsEmbedEnvelopeDelivery(grant: ApiTokenGrantV1, sessionId: string, targetMachineId?: string): boolean {
    return evaluateApiTokenGrantV1({ grant, actionId: SESSION_TRANSCRIPT_GET_ACTION_ID_V1,
        target: { kind: 'session', sessionId }, ...(targetMachineId ? { targetMachineId } : {}) }).ok;
}

async function readDirectEnvelopeDuePageInTx(
    tx: Tx,
    input: SessionDataKeyEnvelopeDueInput,
): Promise<SessionDataKeyEnvelopeDuePageV1> {
    const afterGrantId = input.query.cursor && decodeSessionDataKeyEnvelopeCursorV1(input.query.cursor);
    const candidates = await tx.sessionGrant.findMany({
        where: {
            createdByAccountId: input.actorAccountId,
            principalKind: "account",
            ...(afterGrantId ? { id: { gt: afterGrantId } } : {}),
            session: { encryptionMode: "e2ee", dataKeyEnvelopes: { some: { recipientAccountId: input.actorAccountId } } },
        },
        orderBy: { id: "asc" },
        take: input.query.limit + 1,
        select: { id: true, sessionId: true, accountId: true, session: { select: { dataKeyEnvelopes: {
            where: { recipientAccountId: input.actorAccountId }, select: { encryptedDataKey: true },
        } } } },
    });
    const page = candidates.slice(0, input.query.limit);
    const nextCursor = candidates.length > page.length
        ? encodeSessionDataKeyEnvelopeCursorV1(page[page.length - 1]!.id) : null;
    const callerAccess = await resolveSessionAccessDecisionsForSessionsInTx(tx, {
        accountId: input.actorAccountId,
        sessionIds: page.map(grant => grant.sessionId),
        capability: "manageAccess",
        authentication: input.authentication,
    });
    const eligible = page.flatMap(grant => {
        const encryptedDataKey = grant.session.dataKeyEnvelopes[0]?.encryptedDataKey;
        if (!grant.accountId || grant.accountId === input.actorAccountId || !encryptedDataKey
            || callerAccess.get(grant.sessionId)?.status !== "allowed"
            || !parseEncryptedDataKeyEnvelopeV1(toBytes(encryptedDataKey))) return [];
        return [{ id: grant.id, sessionId: grant.sessionId, recipientAccountId: grant.accountId }];
    });
    const pairsBySession = new Map<string, Set<string>>();
    for (const { sessionId, recipientAccountId } of eligible) {
        const recipients = pairsBySession.get(sessionId);
        if (recipients) recipients.add(recipientAccountId);
        else pairsBySession.set(sessionId, new Set([recipientAccountId]));
    }
    const access = await resolveStructuralSessionAccessForSessionsInTx(tx, {
        sessionIds: [...pairsBySession.keys()], accountIds: eligible.map(grant => grant.recipientAccountId),
        accountIdsBySession: pairsBySession,
    });
    const currentGrants = eligible.filter(grant => hasCurrentDirectGrant(access.get(grant.sessionId)?.get(grant.recipientAccountId)));
    const currentRecipients = await readCurrentAccountResourceRecipientsInTx(tx, currentGrants.map(grant => grant.recipientAccountId));
    const grantsToCheck = currentGrants.flatMap(grant => {
        const current = currentRecipients.get(grant.recipientAccountId);
        return current ? [{ ...grant, current }] : [];
    });
    const envelopesBySession = new Map<string, Map<string, StoredSessionRecipientEnvelope>>();
    for (const chunk of portableQueryChunks({ values: grantsToCheck, bindingsPerValue: 2, fixedBindings: 0 })) {
        const rows = await tx.sessionDataKeyEnvelope.findMany({
            where: { OR: chunk.map(({ sessionId, recipientAccountId }) => ({ sessionId, recipientAccountId })) },
            select: { sessionId: true, recipientAccountId: true, ...STORED_SESSION_RECIPIENT_ENVELOPE_SELECT },
        });
        for (const row of rows) {
            const envelopes = envelopesBySession.get(row.sessionId);
            if (envelopes) envelopes.set(row.recipientAccountId, row);
            else envelopesBySession.set(row.sessionId, new Map([[row.recipientAccountId, row]]));
        }
    }
    const items: SessionDataKeyEnvelopeDuePageV1["items"] = [];
    for (const grant of grantsToCheck) {
        const stored = envelopesBySession.get(grant.sessionId)?.get(grant.recipientAccountId) ?? null;
        if (projectStoredSessionRecipientEnvelope(stored, grant.current.recipient.bindingFingerprint) === "prepared") continue;
        items.push({ sessionId: grant.sessionId, recipient: {
            kind: "account", directGrantId: grant.id, accountId: grant.recipientAccountId,
            currentRecipient: projectSessionCurrentRecipient(grant.current),
        } });
    }
    return { items, embeds: [], nextCursor };
}

async function readEmbedEnvelopeDueCandidatesInTx(tx: Tx, input: SessionDataKeyEnvelopeDueInput & Readonly<{
    serverIdentityId: string;
    limit: number;
    cursor: ReturnType<typeof decodeSessionEmbedEnvelopeDueCursorV1>;
}>) {
    const parents = await auth.readApiTokenEmbedParentRecipientsInTx(tx, {
        accountId: input.actorAccountId, serverIdentityId: input.serverIdentityId,
        ...(input.cursor ? { fromTokenId: input.cursor.embedTokenId } : {}),
    });
    if (parents.size === 0) return { candidates: [], nextCursor: null, stated: [] };
    // Each pass lets the owner's client add a computer that appeared since the token or Embed was made.
    const stated = input.cursor ? [] : [...parents].filter(([, recipient]) => recipient.startsSessions);
    const projectionContext = await readSessionAccessProjectionContextInTx(tx, [input.actorAccountId]);
    const select = withSessionContentSelect({
        ...buildSessionAccessProjectionSelect(input.actorAccountId, projectionContext),
        dataKeyEnvelopes: { where: { recipientAccountId: input.actorAccountId }, select: { encryptedDataKey: true } },
    });
    const accessRows = new Map<string, SessionAccessProjectionRow>();
    const candidates: EmbedEnvelopeCandidate[] = [];
    let nextCursor: string | null = null;
    let remaining = input.limit;
    for (const [embedTokenId, recipient] of parents) {
        // A computer in a limited token's rules doesn't hand over that computer's other Sessions.
        const targets = recipient.limitedToken ? { sessions: recipient.grant.targets?.sessions ?? [], machines: [] } : recipient.grant.targets;
        const narrowedToSessions = targets !== null && targets.machines.length === 0;
        if (narrowedToSessions && targets.sessions.length === 0) continue;
        const afterSessionId = input.cursor?.embedTokenId === embedTokenId ? input.cursor.afterSessionId : null;
        // A selected Machine is resolved through the live publisher owner below. Explicit
        // Session scopes can use the Session index directly, including while offline.
        const rows = await tx.session.findMany({
            where: { accountId: input.actorAccountId, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
                ...(narrowedToSessions || afterSessionId ? { id: {
                    ...(narrowedToSessions ? { in: targets.sessions } : {}),
                    ...(afterSessionId ? { gt: afterSessionId } : {}),
                } } : {}),
                embedDataKeyEnvelopes: { none: { embedTokenId } },
                dataKeyEnvelopes: { some: { recipientAccountId: input.actorAccountId } },
            },
            orderBy: { id: 'asc' }, take: remaining + 1,
            select,
        }).then(decodeSessionStoredContent);
        const page = rows.slice(0, remaining);
        for (const row of page) {
            const bytes = row.dataKeyEnvelopes[0]?.encryptedDataKey;
            if (!bytes || !parseEncryptedDataKeyEnvelopeV1(toBytes(bytes))) continue;
            accessRows.set(row.id, row);
            candidates.push({ sessionId: row.id, embedTokenId, ...recipient });
        }
        remaining -= page.length;
        if (rows.length > page.length) {
            nextCursor = encodeSessionEmbedEnvelopeDueCursorV1({ embedTokenId, afterSessionId: page.at(-1)?.id ?? afterSessionId });
            break;
        }
    }
    const access = await resolveSessionAccessForRowsInTx(tx, {
        accountId: input.actorAccountId, capability: 'manageAccess', authentication: input.authentication,
    }, [...accessRows.values()]);
    return { candidates: candidates.filter(candidate => access.get(candidate.sessionId)?.status === 'allowed'), nextCursor, stated };
}

/** Recover work from current grants even when the previous change cursor has expired. */
export async function readSessionDataKeyEnvelopeDuePage(input: SessionDataKeyEnvelopeDueInput): Promise<SessionDataKeyEnvelopeDuePageV1> {
    const afterMembershipId = input.query.cursor ? decodeSessionTeamHistoryDueCursorV1(input.query.cursor) : null;
    const readTeamPage = (tx: Tx) => readDueTeamMembershipPageInTx(tx, { ...input, afterMembershipId, limit: input.query.limit });
    if (afterMembershipId !== null) {
        return input.includeTeamHistory ? captureReadSnapshot(readTeamPage) : { items: [], embeds: [], nextCursor: null };
    }
    const serverIdentityId = await getOrCreateServerIdentityId();
    const cursor = input.query.cursor ? decodeSessionEmbedEnvelopeDueCursorV1(input.query.cursor) : null;
    const snapshot = await captureReadSnapshot(async tx => {
        const direct: SessionDataKeyEnvelopeDuePageV1 = cursor
            ? { items: [], embeds: [], nextCursor: null }
            : await readDirectEnvelopeDuePageInTx(tx, input);
        if (direct.nextCursor) return { direct, embeds: null };
        const embeds = await readEmbedEnvelopeDueCandidatesInTx(tx, {
            ...input, serverIdentityId, limit: input.query.limit - direct.items.length, cursor,
        });
        const team = input.includeTeamHistory && embeds.nextCursor === null ? await readTeamPage(tx) : null;
        return { direct, embeds, team };
    });
    if (!snapshot.embeds) return snapshot.direct;
    const { candidates, nextCursor, stated } = snapshot.embeds;
    const machineScoped = [...new Set(candidates.flatMap(candidate => !candidate.limitedToken && candidate.grant.targets?.machines.length
        ? [candidate.sessionId] : []))];
    const machines = machineScoped.length ? await input.resolveCurrentSessionMachines?.(machineScoped) : undefined;
    const items: SessionDataKeyEnvelopeDuePageV1['items'] = [...snapshot.direct.items];
    const embeds = new Map<string, SessionDataKeyEnvelopeDuePageV1['embeds'][number]>(stated.map(
        ([embedTokenId, { recipientPublicKey, binding, grant }]) => [embedTokenId, { embedTokenId, recipientPublicKey, binding, targets: grant.targets }]));
    for (const { sessionId, embedTokenId, recipientPublicKey, binding, grant } of candidates) {
        if (admitsEmbedEnvelopeDelivery(grant, sessionId, machines?.get(sessionId))) {
            items.push({ sessionId, recipient: { kind: 'embed', embedTokenId, recipientPublicKey } });
            embeds.set(embedTokenId, { embedTokenId, recipientPublicKey, binding, targets: grant.targets });
        }
    }
    return { items, embeds: [...embeds.values()], nextCursor: snapshot.team?.nextCursor ?? nextCursor,
        ...(snapshot.team?.teamMembers ? { teamMembers: snapshot.team.teamMembers } : {}) };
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
    authentication: SessionAccessAuthentication;
    resolveCurrentSessionMachines?: (sessionIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
    /** The owner's own computer hands a limited token the key of the Session it just started there for it. */
    fromOwnMachine?: string;
}> & PatchSessionDataKeyEnvelopeRequestV1): Promise<SessionDataKeyEnvelopePatchResult> {
    const embed = 'encryptedDataKey' in input ? input : null;
    if (embed && !input.fromOwnMachine && !input.authentication.verifiedPresentAccountCredential) return { ok: false, error: 'forbidden' };
    const validated = 'entries' in input ? validateEntries(input.entries) : [];
    if (validated === null) return { ok: false, error: "invalid_request" };
    const embedDelivery = embed ? {
        serverIdentityId: await getOrCreateServerIdentityId(),
        targetMachineId: input.fromOwnMachine
            ?? (await input.resolveCurrentSessionMachines?.([input.sessionId]))?.get(input.sessionId),
    } : null;

    return await inTx(async tx => {
        await acquireSessionAccountCursorLocksInTx(tx, [input.sessionId],
            [input.actorAccountId, ...validated.map(entry => entry.recipientAccountId)]);
        const authorization = await authorizeCollection(tx, input);
        if (!authorization.ok) return { ok: false, error: authorization.error };
        if (authorization.encryptionMode === "plain") {
            return { ok: false, error: "data_key_not_required" };
        }

        if (input.delivery?.kind === "account") {
            const grant = await findDirectSessionRepairGrantInTx(tx, { ...input, directGrantId: input.delivery.directGrantId });
            if (validated.length !== 1 || grant?.accountId !== validated[0]?.recipientAccountId) {
                return { ok: false, error: "recipient_changed" };
            }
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

        if (embed && embedDelivery) {
            const { embedTokenId, recipientPublicKey } = embed.delivery;
            if (authorization.ownerAccountId !== input.actorAccountId || authorization.metadataLayoutVersion !== 1) {
                return { ok: false, error: 'recipient_changed' };
            }
            const parent = await auth.readApiTokenEmbedParentRecipientInTx(tx, {
                serverIdentityId: embedDelivery.serverIdentityId, accountId: input.actorAccountId, tokenId: embedTokenId,
            });
            if (input.fromOwnMachine && parent?.startsSessions !== true) return { ok: false, error: 'forbidden' };
            if (!parent || (parent.recipientPublicKey === null ? !input.fromOwnMachine : parent.recipientPublicKey !== recipientPublicKey)
                || !admitsEmbedEnvelopeDelivery(parent.grant, input.sessionId, embedDelivery.targetMachineId)) {
                return { ok: false, error: 'recipient_changed' };
            }
            const changed = await writeSessionEmbedRecipientEnvelopeInTx(tx, {
                sessionId: input.sessionId, embedTokenId, encryptedDataKey: decodeBase64(embed.encryptedDataKey),
            });
            return { ok: true, appliedCount: changed ? 1 : 0 };
        }

        const recipientIds = validated.map(entry => entry.recipientAccountId);
        const access = await resolveStructuralSessionAccessForAccountsInTx(tx, {
            sessionId: input.sessionId, accountIds: recipientIds,
        });
        for (const recipientAccountId of recipientIds) {
            const recipient = access.get(recipientAccountId);
            if (input.delivery?.kind !== "account"
                ? recipient?.capabilities.readTranscript !== true
                : !hasCurrentDirectGrant(recipient)) {
                return { ok: false, error: "recipient_changed" };
            }
        }

        if (validated.some(entry => entry.recipientAccountId === authorization.ownerAccountId)) {
            // Only the owner replaces their own copy, alone, and only while the stored one is still the copy they opened.
            const [own] = validated;
            const expected = "entries" in input ? input.expectedOwnerDataEncryptionKey : undefined;
            if (validated.length !== 1 || !own || input.actorAccountId !== authorization.ownerAccountId || expected === undefined
                || !Buffer.from(callerEnvelope.encryptedDataKey).equals(decodeBase64(expected))) {
                return { ok: false, error: "recipient_changed" };
            }
            const self = readEncryptedDataKeyEnvelopeV1Tag(own.encryptedDataKey) === ENCRYPTED_DATA_KEY_SELF_TAG;
            if (self) {
                if (readEncryptedDataKeyEnvelopeV1Tag(callerEnvelope.encryptedDataKey) !== ENCRYPTED_DATA_KEY_SELF_TAG) {
                    return { ok: false, error: "invalid_request" };
                }
                const current = (await readCurrentAccountResourceRecipientsInTx(tx, [own.recipientAccountId])).get(own.recipientAccountId);
                if (!current) return { ok: false, error: "recipient_key_unavailable" };
                if (own.recipientContentPublicKeyFingerprint !== current.recipient.bindingFingerprint) {
                    return { ok: false, error: "recipient_changed" };
                }
            } else {
                const error = await readSessionFanoutRecipientRejectionInTx(tx, validated);
                if (error) return { ok: false, error };
            }
            const written = await writeSessionDataKeyEnvelopeInTx(tx, { ...own, sessionId: input.sessionId,
                suite: self ? "self" : "other", markRecipientChanged: true });
            return written.ok ? { ok: true, appliedCount: 1 } : { ok: false, error: "invalid_request" };
        }

        const error = await readSessionFanoutRecipientRejectionInTx(tx, validated);
        if (error) return { ok: false, error };
        return await writeSessionDataKeyEnvelopePageInTx(tx, {
            sessionId: input.sessionId,
            ownerAccountId: authorization.ownerAccountId,
            entries: validated,
        });
    }, { isolationLevel: "ReadCommitted" /* Account key/mode transitions and grant changes share the admitted Account/Session locks. */ });
}
