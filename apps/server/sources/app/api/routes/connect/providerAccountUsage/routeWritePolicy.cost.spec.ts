import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransactionClient } from '@/storage/prisma';
import { buildProviderAccountUsagePageProjectionV1, packProviderAccountUsagePageProjectionV1,
    PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';

const database = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock('@/storage/db', async importOriginal => ({
    ...await importOriginal<typeof import('@/storage/db')>(),
    db: { $transaction: database.transaction },
}));

import { createUsageSnapshot } from '../providerAccountUsageTestkit';
import { writeProviderAccountUsageRecordWithPolicy } from './routeWritePolicy';
import { ProviderAccountUsagePayloadInvariantError } from './types';

function databaseBoundary(meterCount: number, projectionEntryCount = 0) {
    const first = createUsageSnapshot({ fetchedAt: Date.now() - 10_000 });
    const snapshot = { ...first, meters: Array.from({ length: meterCount }, (_, index) => ({
        ...first.meters[0]!, meterId: `meter-${index}`,
    })) };
    const range = { startAtMs: snapshot.fetchedAtMs - projectionEntryCount, endAtMs: snapshot.fetchedAtMs };
    const entries = Array.from({ length: projectionEntryCount }, (_, index) => {
        const observedAtMs = range.startAtMs + index;
        return { id: `accepted-observation-${index}`, observedAtMs,
            snapshot: { ...snapshot, fetchedAtMs: observedAtMs, observedAtMs } };
    });
    const last = entries.at(-1);
    const projection = last ? {
        recordId: snapshot.recordId, encoding: PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING,
        demand: { range, resolution: 'accepted_observations' as const },
        frontier: { id: last.id, observedAtMs: last.observedAtMs }, observationCount: entries.length,
        content: { t: 'plain' as const, v: packProviderAccountUsagePageProjectionV1(
            buildProviderAccountUsagePageProjectionV1({ recordId: snapshot.recordId, range, history: { entries, nextCursor: null } })) },
    } : undefined;
    const operations: string[] = [];
    let mode = 'plain';
    const stored = { accountId: 'owner', recordId: snapshot.recordId, recordKeyJson: snapshot.recordKey,
        payloadMode: 'plain_json_v1', status: 'ok', snapshot: JSON.stringify(snapshot),
        sealedPayload: null, fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs, refreshRequestedAt: null,
        metadata: JSON.stringify({ materialFingerprint: 'fixture', daySummaryPendingDays: [] }),
        pageProjection: null, hasLegacyPageProjection: 0 };
    const retained: unknown[] = [];
    const parentWrites: Array<{ sql: string; args: unknown }> = [];
    let projectionTransferred = false;
    const insertHistory = vi.fn(async (args: { data: unknown }) => {
        operations.push('history.insert'); retained.push(args.data); return { id: 'history' };
    });
    // Prisma is the external boundary. Admission, merge/CAS, history projection,
    // inTx and terminal Account publication all execute their production logic.
    const tx = {
        $queryRaw: vi.fn(async (query: unknown) => {
            const sql = query && typeof query === 'object' && 'sql' in query ? String(query.sql) : '';
            if (sql.includes('AS "pendingDays"')) { operations.push('pending.read'); return [{ pendingDays: [] }]; }
            if (sql.includes('FROM "ProviderAccountUsageRecord"')) {
                const selectsProjection = sql.includes('"pageProjection" AS "pageProjection"')
                    || sql.includes('CAST("pageProjection" AS TEXT)');
                projectionTransferred ||= selectsProjection && projection !== undefined;
                return [{ ...stored, pageProjection: selectsProjection ? JSON.stringify(projection) : null }];
            }
            return [{ statement_timeout: '0' }];
        }),
        $executeRaw: vi.fn(async (query: unknown) => {
            const sql = query && typeof query === 'object' && 'sql' in query ? String(query.sql) : '';
            if (sql.startsWith('UPDATE "ProviderAccountUsageRecord"') && !sql.includes("'{daySummaryPendingDays}'")) {
                operations.push('record.update');
                parentWrites.push({ sql, args: query });
            } else {
                operations.push(sql.includes('ProviderAccountUsageDaySummary') ? 'summary.invalidate' : 'pending.update');
            }
            return 1;
        }),
        $executeRawUnsafe: vi.fn(async () => 1),
        $queryRawUnsafe: vi.fn(async (sql: string, ...args: unknown[]) => {
            if (sql.includes('FOR KEY SHARE')) operations.push('admission');
            else if (sql.includes('FOR NO KEY UPDATE')) operations.push('publication.lock');
            else if (sql.includes('INSERT INTO "AccountChange"')) {
                operations.push('publication.write');
                const requests: Array<{ accountId: string; entityId: string; hint: unknown }> = JSON.parse(String(args[0]));
                return requests.map((request, index) => ({ ...request, cursor: index + 1 }));
            } else throw new Error('Unexpected database statement');
            return [{ id: 'owner' }];
        }),
        account: { findUnique: vi.fn(async () => {
            operations.push('mode.read');
            return { encryptionMode: mode, publicKey: null, contentPublicKey: null, contentPublicKeySig: null };
        }) },
        accountChange: { findMany: vi.fn(async () => {
            operations.push('publication.read');
            return [];
        }) },
        providerAccountUsageHistory: { findFirst: vi.fn(async () => null), create: insertHistory },
    };
    database.transaction.mockImplementation(async (callback: (client: TransactionClient) => Promise<unknown>) =>
        callback(tx as unknown as TransactionClient));
    const write = (kind: 'material' | 'freshness' | 'noop' = 'material') => writeProviderAccountUsageRecordWithPolicy({ accountId: 'owner',
        recordId: snapshot.recordId, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1', status: 'ok',
        materialFingerprint: 'fixture',
        fetchedAt: snapshot.fetchedAtMs + (kind === 'noop' ? 0 : 1000), staleAfterMs: snapshot.staleAfterMs,
        snapshot: { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + (kind === 'noop' ? 0 : 1000),
            observedAtMs: snapshot.observedAtMs + (kind === 'noop' ? 0 : 1000),
            ...(kind === 'material' ? { planLabel: 'changed plan' } : {}) } });
    return { operations, retained, write, parentWrites, insertHistory,
        get projectionTransferred() { return projectionTransferred; },
        changeMode: () => { mode = 'e2ee'; }, tx };
}

describe('provider usage write cost and Account admission', () => {
    beforeEach(() => vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres'));
    afterEach(() => vi.unstubAllEnvs());

    it.each([1, 8])('updates one record once for %i meters and locks Account exclusively only for publication', async meterCount => {
        const boundary = databaseBoundary(meterCount);
        await expect(boundary.write()).resolves.toBe('written');
        expect(boundary.operations.filter(operation => operation === 'record.update')).toHaveLength(1);
        expect(boundary.retained).toHaveLength(1);
        expect(boundary.operations.filter(operation => operation === 'summary.invalidate')).toHaveLength(1);
        expect(boundary.operations.filter(operation => operation === 'pending.update')).toHaveLength(1);
        expect(boundary.operations.filter(operation => operation === 'pending.read')).toHaveLength(0);
        expect(boundary.retained[0]).toMatchObject({ accountId: 'owner', payload: { snapshot: { planLabel: 'changed plan' } } });
        expect(boundary.operations.indexOf('admission')).toBeLessThan(boundary.operations.indexOf('mode.read'));
        const terminal = boundary.operations.slice(boundary.operations.indexOf('publication.lock'));
        expect(terminal).toEqual(['publication.lock', 'publication.read', 'publication.write']);
        expect(database.transaction.mock.lastCall?.[1]).toMatchObject({ isolationLevel: 'ReadCommitted' });
    });

    it.each([
        { kind: 'freshness', outcome: 'written', observations: 1 },
        { kind: 'noop', outcome: 'noop', observations: 0 },
    ] as const)('retains $observations exact observations for a $kind update', async ({ kind, outcome, observations }) => {
        const boundary = databaseBoundary(8);
        await expect(boundary.write(kind)).resolves.toBe(outcome);
        expect(boundary.retained).toHaveLength(observations);
        expect(boundary.operations.filter(operation => operation === 'summary.invalidate')).toHaveLength(observations);
        expect(boundary.operations.filter(operation => operation === 'pending.update')).toHaveLength(observations);
    });

    it('advances the observation clock without rewriting an unchanged stored projection', async () => {
        const boundary = databaseBoundary(8, 8_000);
        await expect(boundary.write('freshness')).resolves.toBe('written');
        expect(boundary.retained).toHaveLength(1);
        expect(boundary.projectionTransferred).toBe(false);
        expect(boundary.parentWrites).toHaveLength(1);
        expect(boundary.parentWrites[0]!.sql).not.toContain('"pageProjection" =');
        expect(JSON.stringify(boundary.parentWrites[0]!.args)).not.toContain('observationCount');
    });

    it('refuses old-mode content after Account admission without writing a record, history or publication', async () => {
        const boundary = databaseBoundary(1);
        boundary.tx.$queryRawUnsafe.mockImplementationOnce(async () => {
            boundary.operations.push('admission'); boundary.changeMode(); return [{ id: 'owner' }];
        });
        await expect(boundary.write()).rejects.toBeInstanceOf(ProviderAccountUsagePayloadInvariantError);
        expect(boundary.operations).toEqual(['admission', 'mode.read']);
        expect(boundary.parentWrites).toEqual([]);
        expect(boundary.insertHistory).not.toHaveBeenCalled();
    });
});
