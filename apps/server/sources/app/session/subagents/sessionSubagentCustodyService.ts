import { createHash } from 'node:crypto';

import { SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE, MAX_SESSION_SUBAGENT_CUSTODY_RECEIPTS, MAX_SESSION_SUBAGENT_CUSTODY_RETIRED_GENERATIONS, SESSION_SUBAGENT_CUSTODY_RECEIPT_RETENTION_MS, SessionSubagentCustodyListQueryV1Schema, SessionSubagentCustodyMutationRequestV1Schema, SessionSubagentCustodyRecordV1Schema, SessionSubagentCustodyRetirementRequestV1Schema, createSessionSubagentCustodyKeyV1, createSessionSubagentSourceCustodyStorageIdentityV1, createSessionSubagentCustodyPlainContentFingerprintV1, isSessionSubagentStatusTransitionAllowed, type SessionSubagentCustodyContentV1, type SessionSubagentCustodyMutationRequestV1, type SessionSubagentCustodyRecordV1, type SessionSubagentCustodyListQueryV1, type SessionSubagentCustodyRetirementRequestV1 } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { isStoredContentKindAllowedForSessionByStoragePolicy } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { readEncryptionFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { resolveEncryptionWriteRejectionCode, type EncryptionPolicyRejectionCode } from '@/app/session/encryptionRejectionCodes';
import { assertSessionCapabilityInTx } from "@/app/session/access/sessionAccess";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { isPrismaErrorCode } from '@/storage/prisma';
import {
    SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1,
    SessionSubagentCustodyContentRecordV1Schema,
    SessionSubagentCustodyNativeProjectionV1Schema,
    type SessionSubagentCustodyContentRecordV1,
} from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';

const RECEIPT_PRUNE_BATCH_SIZE = 256;

export type MutateSessionSubagentCustodyParams = Readonly<{
    actorUserId: string;
    sessionId: string;
    request: SessionSubagentCustodyMutationRequestV1;
    authentication: SessionAccessAuthentication;
}>;

export type MutateSessionSubagentCustodyResult =
    | { ok: true; replayed: boolean; record: SessionSubagentCustodyRecordV1 }
    | { ok: false; error: 'invalid-params' | 'session-not-found' | 'source-retired' | 'idempotency-conflict' | 'capacity-exceeded' | 'cas-conflict' | 'terminal-regression' | 'internal'; code?: EncryptionPolicyRejectionCode };

type CustodyPublicRow = Readonly<{
    subagentId: string;
    groupId: string | null;
    status: string;
    revision: number;
    updatedAt: Date;
}>;

const CUSTODY_PUBLIC_SELECT = {
    subagentId: true,
    groupId: true,
    status: true,
    revision: true,
    updatedAt: true,
} as const;

const RECEIPT_SELECT = {
    id: true,
    expiresAt: true,
    requestDigest: true,
    resultSubagentId: true,
    resultGroupId: true,
    resultStatus: true,
    resultRevision: true,
    resultUpdatedAt: true,
} as const;

export type ListSessionSubagentCustodyResult =
    | { ok: true; records: SessionSubagentCustodyRecordV1[] | SessionSubagentCustodyContentRecordV1[]; nextCursor?: string }
    | { ok: false; error: 'invalid-params' | 'session-not-found' | 'source-retired' | 'internal' };

export type RetireSessionSubagentCustodySourceResult =
    | { ok: true }
    | { ok: false; error: 'invalid-params' | 'session-not-found' | 'retirement-capacity-exceeded' | 'internal' };

type ReceiptRow = Readonly<{
    id: string;
    expiresAt: Date;
    requestDigest: string;
    resultSubagentId: string;
    resultGroupId: string | null;
    resultStatus: string;
    resultRevision: number;
    resultUpdatedAt: Date;
}>;

function toPublicRecord(row: CustodyPublicRow): SessionSubagentCustodyRecordV1 | null {
    const parsed = SessionSubagentCustodyRecordV1Schema.safeParse({
        subagentId: row.subagentId,
        groupId: row.groupId,
        status: row.status,
        revision: row.revision,
        updatedAt: row.updatedAt.getTime(),
    });
    return parsed.success ? parsed.data : null;
}

function receiptRecord(row: ReceiptRow): SessionSubagentCustodyRecordV1 | null {
    return toPublicRecord({
        subagentId: row.resultSubagentId,
        groupId: row.resultGroupId,
        status: row.resultStatus,
        revision: row.resultRevision,
        updatedAt: row.resultUpdatedAt,
    });
}

function requestDigest(request: SessionSubagentCustodyMutationRequestV1): string {
    const canonicalize = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(canonicalize);
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, child]) => [key, canonicalize(child)]));
        }
        return value;
    };
    // CAS state is transport coordination, not operation meaning. A host retry after
    // adapter recreation must still find the immutable receipt for the same intent.
    const semanticRequest = {
        operationId: request.operationId,
        scope: request.scope,
        custodyKey: request.custodyKey,
        subagentId: request.subagentId,
        groupId: request.groupId,
        status: request.status,
        contentFingerprint: request.contentFingerprint,
        content: { t: request.content.t },
    };
    return createHash('sha256').update(JSON.stringify(canonicalize(semanticRequest)), 'utf8').digest('hex');
}

function identityDigest(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

function storagePolicyRejection(params: Readonly<{
    encryptionMode: unknown;
    content: SessionSubagentCustodyContentV1;
}>): EncryptionPolicyRejectionCode | null {
    const sessionEncryptionMode = params.encryptionMode === 'plain' ? 'plain' : 'e2ee';
    const storagePolicy = readEncryptionFeatureEnv(process.env).storagePolicy;
    const writeKind = params.content.t === 'plain' ? 'plain' : 'encrypted';
    if (isStoredContentKindAllowedForSessionByStoragePolicy(storagePolicy, sessionEncryptionMode, writeKind)) return null;
    return resolveEncryptionWriteRejectionCode({ storagePolicy, sessionEncryptionMode, writeKind });
}

function hasValidContentFingerprint(request: SessionSubagentCustodyMutationRequestV1): boolean {
    if (request.content.t === 'encrypted') return request.contentFingerprint.startsWith('hmac-sha256:');
    const payload = request.content.v;
    if (request.content.format === SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1) {
        const parsed = SessionSubagentCustodyNativeProjectionV1Schema.safeParse(payload);
        return parsed.success && request.contentFingerprint === createSessionSubagentCustodyPlainContentFingerprintV1(parsed.data.observation);
    }
    return request.contentFingerprint === createSessionSubagentCustodyPlainContentFingerprintV1(payload);
}

function hasValidCustodyKey(params: Readonly<{
    sessionId: string;
    request: SessionSubagentCustodyMutationRequestV1 | SessionSubagentCustodyListQueryV1;
}>): boolean {
    const scope = 'scope' in params.request
        ? params.request.scope
        : {
            pluginId: params.request.pluginId,
            contributionId: params.request.contributionId,
            sourceCustody: params.request.sourceCustody,
        };
    return params.request.custodyKey === createSessionSubagentCustodyKeyV1({ ...scope, sessionId: params.sessionId });
}

/**
 * Sweeps globally expired subagent custody idempotency receipts whose own
 * `expiresAt` deadline has passed. Uses `@@index([expiresAt])` and deletes
 * in portable bounded chunks so finished sessions do not orphan receipts.
 */
export async function pruneExpiredSessionSubagentCustodyReceipts(params: Readonly<{
    batchSize: number;
    now: Date;
}>): Promise<Readonly<{ deleted: number; hasMore: boolean }>> {
    const limit = Math.max(1, Math.floor(params.batchSize));
    const expired = await db.sessionSubagentCustodyReceipt.findMany({
        where: { expiresAt: { lte: params.now } },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
        take: limit,
    });
    if (expired.length === 0) return { deleted: 0, hasMore: false };
    let deleted = 0;
    for (const chunk of portableQueryChunks({ values: expired.map((row) => row.id), bindingsPerValue: 1, fixedBindings: 4 })) {
        const result = await db.sessionSubagentCustodyReceipt.deleteMany({
            where: { id: { in: [...chunk] }, expiresAt: { lte: params.now } },
        });
        deleted += result.count;
    }
    return { deleted, hasMore: expired.length >= limit };
}

async function pruneExpiredReceipts(tx: Tx, params: Readonly<{
    accountId: string;
    sessionId: string;
    now: Date;
}>): Promise<void> {
    const expired = await tx.sessionSubagentCustodyReceipt.findMany({
        where: {
            accountId: params.accountId,
            sessionId: params.sessionId,
            expiresAt: { lte: params.now },
        },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
        take: RECEIPT_PRUNE_BATCH_SIZE,
    });
    if (expired.length === 0) return;
    await tx.sessionSubagentCustodyReceipt.deleteMany({
        where: { id: { in: expired.map((row) => row.id) } },
    });
}

async function mutateInTx(params: Readonly<{
    tx: Tx;
    actorUserId: string;
    sessionId: string;
    request: SessionSubagentCustodyMutationRequestV1;
    digest: string;
    now: Date;
    authentication: SessionAccessAuthentication;
}>): Promise<MutateSessionSubagentCustodyResult> {
    const { tx, actorUserId, sessionId, request, digest, now } = params;
    if (!(await assertSessionCapabilityInTx({ tx, accountId: actorUserId, sessionId, capability: 'readTranscript', authentication: params.authentication })).ok) return { ok: false, error: 'session-not-found' };
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { encryptionMode: true } });
    if (!session) return { ok: false, error: 'session-not-found' };
    if (!hasValidCustodyKey({ sessionId, request })) return { ok: false, error: 'invalid-params' };
    const sourceIdentity = createSessionSubagentSourceCustodyStorageIdentityV1(request.scope.sourceCustody);
    const retiredSource = await tx.sessionSubagentCustodyRetiredSource.findUnique({
        where: {
            accountId_pluginId_sourceCustodyKind_sourceCustodyId: {
                accountId: actorUserId,
                pluginId: request.scope.pluginId,
                sourceCustodyKind: sourceIdentity.kind,
                sourceCustodyId: sourceIdentity.id,
            },
        },
        select: { id: true },
    });
    if (retiredSource) return { ok: false, error: 'source-retired' };

    if (!hasValidContentFingerprint(request)) return { ok: false, error: 'invalid-params' };

    const rejectionCode = storagePolicyRejection({ encryptionMode: session.encryptionMode, content: request.content });
    if (rejectionCode) return { ok: false, error: 'invalid-params', code: rejectionCode };

    const receiptKey = {
        accountId: actorUserId,
        sessionId,
        custodyKey: request.custodyKey,
        operationId: request.operationId,
    };
    let existingReceipt = await tx.sessionSubagentCustodyReceipt.findUnique({
        where: { accountId_sessionId_custodyKey_operationId: receiptKey },
        select: RECEIPT_SELECT,
    }) as ReceiptRow | null;
    if (existingReceipt && existingReceipt.expiresAt > now) {
        if (existingReceipt.requestDigest !== digest) return { ok: false, error: 'idempotency-conflict' };
        const record = receiptRecord(existingReceipt);
        return record ? { ok: true, replayed: true, record } : { ok: false, error: 'internal' };
    }
    if (existingReceipt) {
        await tx.sessionSubagentCustodyReceipt.deleteMany({ where: { id: existingReceipt.id, expiresAt: { lte: now } } });
        existingReceipt = null;
    }
    await pruneExpiredReceipts(tx, { accountId: actorUserId, sessionId, now });

    // The session-wide receipt count upper-bounds every per-custodyKey subset against the same limit.
    const aggregateReceiptCount = await tx.sessionSubagentCustodyReceipt.count({
        where: { accountId: actorUserId, sessionId, expiresAt: { gt: now } },
    });
    if (aggregateReceiptCount >= MAX_SESSION_SUBAGENT_CUSTODY_RECEIPTS) return { ok: false, error: 'capacity-exceeded' };

    const recordKey = {
        accountId: actorUserId,
        sessionId,
        custodyKey: request.custodyKey,
        subagentKey: identityDigest(request.subagentId),
    };
    const existing = await tx.sessionSubagentCustody.findUnique({
        where: { accountId_sessionId_custodyKey_subagentKey: recordKey },
        select: { status: true, revision: true, terminalAt: true },
    });

    let stored: CustodyPublicRow;
    if (!existing) {
        if (request.expectedRevision !== null) return { ok: false, error: 'cas-conflict' };
        stored = await tx.sessionSubagentCustody.create({
            data: {
                ...recordKey,
                pluginId: request.scope.pluginId,
                contributionId: request.scope.contributionId,
                sourceCustodyKind: sourceIdentity.kind,
                sourceCustodyId: sourceIdentity.id,
                subagentId: request.subagentId,
                groupId: request.groupId,
                status: request.status,
                revision: 0,
                content: request.content,
                terminalAt: ['completed', 'failed', 'aborted'].includes(request.status) ? now : null,
            },
            select: CUSTODY_PUBLIC_SELECT,
        });
    } else {
        if (request.expectedRevision !== existing.revision) return { ok: false, error: 'cas-conflict' };
        if (!isSessionSubagentStatusTransitionAllowed(existing.status, request.status)) {
            return { ok: false, error: 'terminal-regression' };
        }
        const nextRevision = existing.revision + 1;
        const terminalAt = ['completed', 'failed', 'aborted'].includes(request.status)
            ? (existing.terminalAt ?? now)
            : null;
        const updated = await tx.sessionSubagentCustody.updateMany({
            where: { ...recordKey, revision: existing.revision },
            data: { groupId: request.groupId, status: request.status, revision: nextRevision, content: request.content, terminalAt, updatedAt: now },
        });
        if (updated.count !== 1) return { ok: false, error: 'cas-conflict' };
        stored = {
            subagentId: request.subagentId,
            groupId: request.groupId,
            status: request.status,
            revision: nextRevision,
            updatedAt: now,
        };
    }

    const record = toPublicRecord(stored);
    if (!record) return { ok: false, error: 'internal' };
    await tx.sessionSubagentCustodyReceipt.create({
        data: {
            ...receiptKey,
            pluginId: request.scope.pluginId,
            contributionId: request.scope.contributionId,
            sourceCustodyKind: sourceIdentity.kind,
            sourceCustodyId: sourceIdentity.id,
            requestDigest: digest,
            resultSubagentId: record.subagentId,
            resultGroupId: record.groupId,
            resultStatus: record.status,
            resultRevision: record.revision,
            resultUpdatedAt: new Date(record.updatedAt),
            expiresAt: new Date(now.getTime() + SESSION_SUBAGENT_CUSTODY_RECEIPT_RETENTION_MS),
        },
    });
    return { ok: true, replayed: false, record };
}

export async function mutateSessionSubagentCustody(params: MutateSessionSubagentCustodyParams): Promise<MutateSessionSubagentCustodyResult> {
    const parsed = SessionSubagentCustodyMutationRequestV1Schema.safeParse(params.request);
    if (!params.actorUserId || !params.sessionId || !parsed.success) return { ok: false, error: 'invalid-params' };
    const request = parsed.data;
    const digest = requestDigest(request);
    try {
        return await inTx((tx) => mutateInTx({ tx, actorUserId: params.actorUserId, sessionId: params.sessionId, request, digest, now: new Date(), authentication: params.authentication }), { isolationLevel: "Serializable" /* Subagent source retirement and capacity admission must serialize with custody mutation. */ });
    } catch (error) {
        if (isPrismaErrorCode(error, 'P2002')) {
            try {
                const receipt = await inReadSnapshot(async (tx) => {
                    if (!(await assertSessionCapabilityInTx({ tx, accountId: params.actorUserId, sessionId: params.sessionId, capability: 'readTranscript', authentication: params.authentication })).ok) return undefined;
                    return tx.sessionSubagentCustodyReceipt.findUnique({
                        where: {
                            accountId_sessionId_custodyKey_operationId: {
                                accountId: params.actorUserId,
                                sessionId: params.sessionId,
                                custodyKey: request.custodyKey,
                                operationId: request.operationId,
                            },
                        },
                        select: RECEIPT_SELECT,
                    }) as Promise<ReceiptRow | null>;
                });
                if (receipt === undefined) return { ok: false, error: 'session-not-found' };
                if (!receipt || receipt.expiresAt <= new Date()) return { ok: false, error: 'cas-conflict' };
                if (receipt.requestDigest !== digest) return { ok: false, error: 'idempotency-conflict' };
                const record = receiptRecord(receipt);
                return record ? { ok: true, replayed: true, record } : { ok: false, error: 'internal' };
            } catch {
                return { ok: false, error: 'internal' };
            }
        }
        return { ok: false, error: 'internal' };
    }
}

export async function listSessionSubagentCustody(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    query: SessionSubagentCustodyListQueryV1;
    authentication: SessionAccessAuthentication;
}>): Promise<ListSessionSubagentCustodyResult> {
    const parsed = SessionSubagentCustodyListQueryV1Schema.safeParse(params.query);
    if (!params.actorUserId || !params.sessionId || !parsed.success) return { ok: false, error: 'invalid-params' };
    if (!hasValidCustodyKey({ sessionId: params.sessionId, request: parsed.data })) return { ok: false, error: 'invalid-params' };
    const { contentFor, after } = parsed.data;
    try {
        const snapshot = await captureReadSnapshot(async (tx) => {
            if (!(await assertSessionCapabilityInTx({ tx, accountId: params.actorUserId, sessionId: params.sessionId, capability: 'readTranscript', authentication: params.authentication })).ok) return null;
            const sourceIdentity = createSessionSubagentSourceCustodyStorageIdentityV1(parsed.data.sourceCustody);
            const retiredSource = await tx.sessionSubagentCustodyRetiredSource.findUnique({
                where: {
                    accountId_pluginId_sourceCustodyKind_sourceCustodyId: {
                        accountId: params.actorUserId,
                        pluginId: parsed.data.pluginId,
                        sourceCustodyKind: sourceIdentity.kind,
                        sourceCustodyId: sourceIdentity.id,
                    },
                },
                select: { id: true },
            });
            if (retiredSource) return 'retired' as const;
            const where = {
                accountId: params.actorUserId,
                sessionId: params.sessionId,
                custodyKey: parsed.data.custodyKey,
                pluginId: parsed.data.pluginId,
                contributionId: parsed.data.contributionId,
                sourceCustodyKind: sourceIdentity.kind,
                sourceCustodyId: sourceIdentity.id,
            };
            if (contentFor !== undefined) {
                const rows = await tx.sessionSubagentCustody.findMany({
                    where: { ...where, subagentKey: identityDigest(contentFor), subagentId: contentFor },
                    select: { ...CUSTODY_PUBLIC_SELECT, content: true },
                    take: 1,
                });
                return { kind: 'content', rows } as const;
            }
            const rows = await tx.sessionSubagentCustody.findMany({
                where: { ...where, ...(after === undefined ? {} : { subagentKey: { gt: after } }) },
                select: { ...CUSTODY_PUBLIC_SELECT, subagentKey: true },
                orderBy: { subagentKey: 'asc' },
                take: SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE + 1,
            });
            return { kind: 'summary', rows } as const;
        });
        if (!snapshot) return { ok: false, error: 'session-not-found' };
        if (snapshot === 'retired') return { ok: false, error: 'source-retired' };
        if (snapshot.kind === 'content') {
            const row = snapshot.rows[0];
            if (!row) return { ok: true, records: [] };
            const record = SessionSubagentCustodyContentRecordV1Schema.safeParse({
                ...row,
                updatedAt: row.updatedAt.getTime(),
            });
            return record.success ? { ok: true, records: [record.data] } : { ok: false, error: 'internal' };
        }
        const { rows } = snapshot;
        // The scope + key index supplies a bounded summary page. The cursor
        // selects a position inside that scope after normal Session admission.
        const hasMore = rows.length > SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE;
        const page = hasMore ? rows.slice(0, SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE) : rows;
        const records = page.map(toPublicRecord);
        if (records.some((record) => record === null)) return { ok: false, error: 'internal' };
        return {
            ok: true,
            records: records as SessionSubagentCustodyRecordV1[],
            ...(hasMore ? { nextCursor: page.at(-1)!.subagentKey } : {}),
        };
    } catch {
        return { ok: false, error: 'internal' };
    }
}

async function retireInTx(params: Readonly<{
    tx: Tx;
    actorUserId: string;
    request: SessionSubagentCustodyRetirementRequestV1;
}>): Promise<RetireSessionSubagentCustodySourceResult> {
    const { tx, actorUserId, request } = params;
    const sourceIdentity = createSessionSubagentSourceCustodyStorageIdentityV1(request.sourceCustody);
    const sourceKey = {
        accountId: actorUserId,
        pluginId: request.pluginId,
        sourceCustodyKind: sourceIdentity.kind,
        sourceCustodyId: sourceIdentity.id,
    };
    const existing = await tx.sessionSubagentCustodyRetiredSource.findUnique({
        where: { accountId_pluginId_sourceCustodyKind_sourceCustodyId: sourceKey },
        select: { id: true },
    });
    if (!existing) {
        const retiredSourceCount = await tx.sessionSubagentCustodyRetiredSource.count({
            where: { accountId: actorUserId },
        });
        if (retiredSourceCount >= MAX_SESSION_SUBAGENT_CUSTODY_RETIRED_GENERATIONS) {
            return { ok: false, error: 'retirement-capacity-exceeded' };
        }
        await tx.sessionSubagentCustodyRetiredSource.create({
            data: { ...sourceKey, capacitySlot: retiredSourceCount },
        });
    }
    await tx.sessionSubagentCustodyReceipt.deleteMany({ where: sourceKey });
    await tx.sessionSubagentCustody.deleteMany({ where: sourceKey });
    return { ok: true };
}

/**
 * Durably fences one host-declared plugin source custody for exactly
 * the authenticated actor. No server-side source ordering is inferred;
 * retries join the retained tombstone and stale writes fail closed.
 */
export async function retireSessionSubagentCustodySource(params: Readonly<{
    actorUserId: string;
    request: SessionSubagentCustodyRetirementRequestV1;
}>): Promise<RetireSessionSubagentCustodySourceResult> {
    const parsed = SessionSubagentCustodyRetirementRequestV1Schema.safeParse(params.request);
    if (!params.actorUserId || !parsed.success) return { ok: false, error: 'invalid-params' };
    for (let attempt = 0; attempt <= MAX_SESSION_SUBAGENT_CUSTODY_RETIRED_GENERATIONS; attempt += 1) {
        try {
            return await inTx((tx) => retireInTx({
                tx,
                actorUserId: params.actorUserId,
                request: parsed.data,
            }), { isolationLevel: "Serializable" /* Subagent source retirement and capacity admission must serialize with custody mutation. */ });
        } catch (error) {
            // A concurrent different source can claim the same next capacity
            // slot. Recount under a new transaction until this exact source
            // joins its tombstone or the durable cap becomes visible.
            if (isPrismaErrorCode(error, 'P2002')) continue;
            return { ok: false, error: 'internal' };
        }
    }
    return { ok: false, error: 'internal' };
}
