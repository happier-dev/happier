import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';

import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import {
    LEGACY_SESSION_STATE_KV_KEY as stateKey,
    LEGACY_SESSION_STATE_PAGE_KV_PREFIX as pagePrefix,
} from '@happier-dev/protocol/account/accountJsonKv';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { createCliAccountKvJsonCollectionTransport, withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import type { StoredCredentials } from '@/persistence';
import { openSessionForRead, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { backfillOwnedSessionLegacyState, fetchOwnedSessionLegacyStateIds } from '@/session/transport/http/sessionLegacyStateHttp';
import { fetchSessionRecordsBatch, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { projectUsageLimitWait } from '@/session/usageLimitRecoveryControls/projectUsageLimitWait';

const checkpoint = z.object({ v: z.literal(1), after: z.string().nullable(), complete: z.boolean() });
const candidate = z.object({ sessionId: z.string(), machineId: z.string(), identity: z.boolean(), follow: z.boolean() });
const candidatePage = z.array(candidate);
type Candidate = z.infer<typeof candidate>;

type OwnerContext = Readonly<{ credentials: StoredCredentials; signal?: AbortSignal }>;
type ReadContext = OwnerContext & Readonly<{
    mode: AccountEncryptionCurrentnessResponse['mode'];
    history: NonNullable<Parameters<typeof openSessionForRead>[0]['history']>;
}>;

function store(input: OwnerContext) {
    return createCliAccountKvJsonCollectionTransport({
        credentials: input.credentials, signal: input.signal,
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${input.credentials.token}` }),
    });
}

type LegacyOwnedSessionRow = Readonly<{
    raw: RawSessionRecord;
    metadata: Readonly<Record<string, unknown>>;
}>;

async function readLegacyRow(
    raw: RawSessionRecord, input: ReadContext,
): Promise<LegacyOwnedSessionRow | null> {
    await setImmediate(undefined, { signal: input.signal });
    input.signal?.throwIfAborted();
    if (readSessionAccessProjectionRoleV1(raw) !== 'owner') return null;
    const { credentials, history } = input;
    const session = { credentials, rawSession: raw, accountEncryptionMode: input.mode };
    const metadata = tryDecryptSessionOwnerMetadataView(session)
        ?? (await openSessionForRead({ ...session, history })).ownerMetadata;
    if (!metadata) throw new Error('Legacy Session owner metadata is unavailable');
    return { raw, metadata };
}

async function applyMissingLegacyState(
    initial: RawSessionRecord, input: ReadContext,
): Promise<LegacyOwnedSessionRow | null> {
    let raw: RawSessionRecord | null = initial;
    while (raw) {
        const row = await readLegacyRow(raw, input);
        if (!row) return null;
        const managerChanged = (row.metadata.lastNotifiedManagerSessionId ?? null) !== (raw.manager?.sessionId ?? null);
        const wait = projectUsageLimitWait(row.metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]);
        const usageLimitWait = raw.archivedAt == null && wait?.status === 'armed' ? wait : undefined;
        if (!managerChanged && !usageLimitWait) return row;
        const { credentials, signal } = input;
        const settled = await backfillOwnedSessionLegacyState({
            token: credentials.token, sessionId: raw.id, signal,
            observation: { observedMetadataVersion: raw.metadataVersion,
                ...(managerChanged ? { managerChanged: true } : {}),
                ...(usageLimitWait ? { usageLimitWait } : {}) },
        });
        if (settled === 'settled') return row;
        const latest = await fetchSessionRecordsBatch({ token: credentials.token, sessionIds: [raw.id], signal });
        const current: RawSessionRecord | null = latest.get(raw.id) ?? null;
        if (current?.metadataVersion === raw.metadataVersion) {
            throw new Error('Legacy Session metadata is unavailable at its current revision');
        }
        raw = current;
    }
    return null;
}

/** One durable Account inventory. Per-Machine completion uses only the protected candidate IDs. */
export async function discoverLegacyOwnedSessions(
    input: OwnerContext & Readonly<{ machineId: string }>,
    classify: (row: LegacyOwnedSessionRow) => Omit<Candidate, 'sessionId'> | null,
): Promise<Readonly<{ discoveredRows: number; candidates: readonly Candidate[] }> | null> {
    const kv = store(input);
    let discoveredRows = 0;
    let currentness: AccountEncryptionCurrentnessResponse | undefined;
    let version = await kv.read(stateKey);
    // A fresh pass already has the candidate IDs it commits. A resumed pass
    // needs the protected pages for work committed by a previous process.
    let ownCandidates: Candidate[] | undefined = version.version === -1 ? [] : undefined;
    while (!input.signal?.aborted) {
        const progress = version.value === null
            ? { v: 1 as const, after: null, complete: false }
            : checkpoint.parse(version.value);
        if (progress.complete) {
            if (ownCandidates) return { discoveredRows, candidates: ownCandidates };
            const pages = await kv.list(pagePrefix);
            return { discoveredRows, candidates: pages.flatMap(row => candidatePage.parse(row.value)).filter(row => row.machineId === input.machineId) };
        }

        const { credentials, signal } = input;
        const page = await fetchOwnedSessionLegacyStateIds({ token: credentials.token, cursor: progress.after, signal });
        if (!page) return null;
        if (progress.after !== null && page.nextCursor === progress.after) throw new Error('Legacy Session cursor did not advance');
        const rows = await fetchSessionRecordsBatch({ token: credentials.token, sessionIds: page.sessionIds, signal });
        const admittedCurrentness = currentness ??= await fetchAccountEncryptionCurrentness({ credentials, token: credentials.token, signal });
        const candidates: Candidate[] = [];
        await withCliReadRecoveryHistory({ credentials, admittedCurrentness, signal }, async history => {
            for (const [sessionId, raw] of rows) {
                if (!raw) continue;
                const row = await applyMissingLegacyState(raw, { credentials, signal, mode: admittedCurrentness.mode, history });
                if (!row) continue;
                const result = classify(row);
                if (result) candidates.push({ sessionId, ...result });
            }
        });
        signal?.throwIfAborted();
        const next = { v: 1, after: page.nextCursor, complete: page.nextCursor === null };
        const writes = [
            { key: stateKey, value: next, version: version.version },
            ...(page.sessionIds.length ? [{
                key: `${pagePrefix}${version.version + 1}`,
                value: candidates, version: -1,
            }] : []),
        ];
        // Only the Account CAS winner advances, in the same mutation that
        // preserves any exact IDs discovered for sleeping Machines.
        const committed = await kv.mutate(writes);
        if (committed.success) {
            const saved = committed.results.find(row => row.key === stateKey);
            if (!saved) throw new Error('Legacy Session checkpoint write omitted its version');
            version = { value: next, version: saved.version };
            discoveredRows += rows.size;
            ownCandidates?.push(...candidates.filter(row => row.machineId === input.machineId));
        } else {
            ownCandidates = undefined;
            version = committed.errors.find(row => row.key === stateKey) ?? await kv.read(stateKey);
        }
    }
    input.signal?.throwIfAborted();
    return null;
}
